import { Buffer } from "node:buffer";
import console from "node:console";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { build as esbuild } from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const extensionRoot = path.resolve(__dirname, "..");
const srcDir = path.join(extensionRoot, "src");
const distDir = path.join(extensionRoot, "dist");

const pkgJson = JSON.parse(readFileSync(path.join(extensionRoot, "package.json"), "utf8"));
const EXTENSION_VERSION =
  typeof pkgJson.version === "string" && /^\d+\.\d+\.\d+/.test(pkgJson.version)
    ? pkgJson.version
    : "0.1.0";

const ICON_SIZES = [16, 32, 48, 128];

/**
 * Standard IEEE 802.3 CRC-32 table for deterministic PNG chunk framing.
 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createPngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lengthBuf, typeBytes, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA color type
  ihdr[10] = 0; // Deflate compression
  ihdr[11] = 0; // Adaptive filtering
  ihdr[12] = 0; // No interlace

  const stride = width * 4;
  const rawScanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    rawScanlines[rowStart] = 0; // Filter type 0 (None)
    rgba.copy(rawScanlines, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = deflateSync(rawScanlines, { level: 9 });

  return Buffer.concat([
    signature,
    createPngChunk("IHDR", ihdr),
    createPngChunk("IDAT", compressed),
    createPngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function isInsideRoundedRect(nx, ny, margin, radius) {
  const min = margin;
  const max = 1 - margin;
  if (nx < min || nx > max || ny < min || ny > max) {
    return false;
  }
  const cx = nx < min + radius ? min + radius : nx > max - radius ? max - radius : nx;
  const cy = ny < min + radius ? min + radius : ny > max - radius ? max - radius : ny;
  const dx = nx - cx;
  const dy = ny - cy;
  return dx * dx + dy * dy <= radius * radius;
}

/**
 * Generates a crisp deterministic ResourceVault dark-shell icon (RGBA PNG)
 * using zero external image libraries.
 */
function generateResourceVaultIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const borderWidth = Math.max(0.05, 1.25 / size);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      const offset = (y * size + x) * 4;

      const inOuter = isInsideRoundedRect(nx, ny, 0.03, 0.22);
      if (!inOuter) {
        rgba[offset] = 0;
        rgba[offset + 1] = 0;
        rgba[offset + 2] = 0;
        rgba[offset + 3] = 0;
        continue;
      }

      const inInner = isInsideRoundedRect(nx, ny, 0.03 + borderWidth, 0.19);
      // Base dark surface (#0B0B0B -> #171717 subtle vertical sheen) with #2E2E2E border
      let r = inInner ? Math.round(14 + (1 - ny) * 10) : 48;
      let g = inInner ? Math.round(14 + (1 - ny) * 10) : 48;
      let b = inInner ? Math.round(14 + (1 - ny) * 10) : 48;
      const a = 255;

      // Centered crisp off-white bookmark emblem (#FAFAFA)
      const inBookmarkX = nx >= 0.3 && nx <= 0.7;
      const inBookmarkTop = ny >= 0.22 && ny <= 0.78;
      let inBookmark = false;
      if (inBookmarkX && inBookmarkTop) {
        if (ny <= 0.63) {
          inBookmark = true;
        } else {
          // Bottom inverted-V notch
          const distFromCenter = Math.abs(nx - 0.5);
          const notchY = 0.63 + distFromCenter * 0.75;
          inBookmark = ny <= notchY;
        }
      }

      // Inner bookmark hollow accent so mark reads cleanly at small & large sizes
      const inBookmarkCutout = nx >= 0.39 && nx <= 0.61 && ny >= 0.32 && ny <= 0.44;

      if (inBookmark && !inBookmarkCutout) {
        r = 250;
        g = 250;
        b = 250;
      }

      // Signature ResourceVault crimson accent dot (#F42C37) in the bookmark cutout
      const dotDx = nx - 0.5;
      const dotDy = ny - 0.38;
      if (dotDx * dotDx + dotDy * dotDy <= 0.045 * 0.045) {
        r = 244;
        g = 44;
        b = 55;
      }

      rgba[offset] = r;
      rgba[offset + 1] = g;
      rgba[offset + 2] = b;
      rgba[offset + 3] = a;
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

function buildManifest(target) {
  const icons = {
    16: "icons/icon-16.png",
    32: "icons/icon-32.png",
    48: "icons/icon-48.png",
    128: "icons/icon-128.png",
  };

  const baseManifest = {
    manifest_version: 3,
    name: "ResourceVault",
    short_name: "ResourceVault",
    version: EXTENSION_VERSION,
    description:
      "Save web pages, links, and selected text to your self-hosted or cloud ResourceVault workspace.",
    icons,
    action: {
      default_title: "Save to ResourceVault",
      default_popup: "popup.html",
      default_icon: icons,
    },
    options_ui: {
      page: "options.html",
      open_in_tab: true,
    },
    permissions: ["activeTab", "contextMenus", "storage", "scripting"],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'none'",
    },
    commands: {
      _execute_action: {
        suggested_key: {
          default: "Alt+Shift+S",
        },
        description: "Open ResourceVault quick-save popup",
      },
      "save-selection": {
        suggested_key: {
          default: "Alt+Shift+N",
        },
        description: "Save selected text to ResourceVault",
      },
    },
  };

  if (target === "firefox") {
    return {
      ...baseManifest,
      background: {
        scripts: ["background.js"],
        type: "module",
      },
      browser_specific_settings: {
        gecko: {
          id: "extension@resourcevault.app",
          strict_min_version: "112.0",
        },
      },
    };
  }

  return {
    ...baseManifest,
    minimum_chrome_version: "114",
    background: {
      service_worker: "background.js",
      type: "module",
    },
  };
}

function parseTargets(argv) {
  let requested = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) {
      requested = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--target=")) {
      requested = arg.slice("--target=".length);
    }
  }

  if (!requested || requested === "all") {
    return ["chrome", "firefox"];
  }
  if (requested === "chrome" || requested === "firefox") {
    return [requested];
  }
  throw new Error(`Unsupported --target "${requested}". Expected "chrome", "firefox", or "all".`);
}

async function buildTarget(target) {
  const outDir = path.join(distDir, target);
  const iconsDir = path.join(outDir, "icons");

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(iconsDir, { recursive: true });

  for (const size of ICON_SIZES) {
    const png = generateResourceVaultIconPng(size);
    writeFileSync(path.join(iconsDir, `icon-${size}.png`), png);
  }

  await esbuild({
    entryPoints: {
      background: path.join(srcDir, "background", "index.ts"),
      popup: path.join(srcDir, "popup", "popup.ts"),
      options: path.join(srcDir, "options", "options.ts"),
    },
    outdir: outDir,
    bundle: true,
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    format: "esm",
    platform: "browser",
    target: ["chrome114", "firefox112"],
    minify: true,
    treeShaking: true,
    sourcemap: false,
    legalComments: "none",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
  });

  const staticAssets = [
    [path.join(srcDir, "popup", "popup.html"), path.join(outDir, "popup.html")],
    [path.join(srcDir, "popup", "popup.css"), path.join(outDir, "popup.css")],
    [path.join(srcDir, "options", "options.html"), path.join(outDir, "options.html")],
    [path.join(srcDir, "options", "options.css"), path.join(outDir, "options.css")],
  ];

  for (const [from, to] of staticAssets) {
    copyFileSync(from, to);
  }

  const manifest = buildManifest(target);
  writeFileSync(
    path.join(outDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  console.log(`[extension] Built ${target} bundle -> ${path.relative(extensionRoot, outDir)}`);
}

async function main() {
  const targets = parseTargets(process.argv.slice(2));
  for (const target of targets) {
    await buildTarget(target);
  }
}

main().catch((error) => {
  console.error("[extension] Build failed:", error);
  process.exitCode = 1;
});
