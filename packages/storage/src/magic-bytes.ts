import { StorageError } from "./local";

export interface MagicByteInspectionResult {
  readonly mimeType: string;
  readonly extension: string;
  readonly isSafeInlineImage: boolean;
}

const MAX_SNIFF_BYTES = 4096;

const ALLOWED_TEXT_EXTENSIONS = new Map<string, string>([
  [".txt", "text/plain; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".markdown", "text/markdown; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".csv", "text/csv; charset=utf-8"],
]);

function startsWithBytes(buf: Buffer, sig: readonly number[], offset = 0): boolean {
  if (buf.byteLength < offset + sig.length) {
    return false;
  }
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[offset + i] !== sig[i]) {
      return false;
    }
  }
  return true;
}

function getLowerExtension(filename: string): string {
  const trimmed = filename.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return "";
  }
  return trimmed.slice(lastDot);
}

function isDangerousActiveText(sample: string): boolean {
  const head = sample.trimStart().slice(0, 1024).toLowerCase();
  return (
    head.startsWith("<!doctype") ||
    head.startsWith("<html") ||
    head.startsWith("<svg") ||
    head.startsWith("<script") ||
    head.startsWith("<?xml") ||
    /<(?:script|iframe|object|embed|svg)\b/i.test(head)
  );
}

function isValidUtf8Text(buf: Buffer): boolean {
  if (buf.includes(0x00)) {
    return false;
  }
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    decoder.decode(buf);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates uploaded file content strictly from its raw magic bytes (never trusting client Content-Type).
 * Rejects executables (PE/ELF/Mach-O/shebang), HTML, SVG, and spoofed extensions.
 */
export function inspectFileMagicBytes(
  payload: Buffer,
  originalFilename: string,
): MagicByteInspectionResult {
  if (payload.byteLength === 0) {
    throw new StorageError("INVALID_KEY", "Uploaded file must not be empty.");
  }

  const head = payload.subarray(0, Math.min(payload.byteLength, MAX_SNIFF_BYTES));

  // Explicitly block executable headers regardless of filename
  if (
    startsWithBytes(head, [0x4d, 0x5a]) || // PE / MZ (.exe, .dll)
    startsWithBytes(head, [0x7f, 0x45, 0x4c, 0x46]) || // ELF
    startsWithBytes(head, [0xfe, 0xed, 0xfa, 0xce]) || // Mach-O 32
    startsWithBytes(head, [0xfe, 0xed, 0xfa, 0xcf]) || // Mach-O 64
    startsWithBytes(head, [0xce, 0xfa, 0xed, 0xfe]) || // Mach-O 32 LE
    startsWithBytes(head, [0xcf, 0xfa, 0xed, 0xfe]) || // Mach-O 64 LE
    startsWithBytes(head, [0xca, 0xfe, 0xba, 0xbe]) || // Mach-O universal / Java class
    startsWithBytes(head, [0x23, 0x21]) // #! script
  ) {
    throw new StorageError("INVALID_KEY", "Executable or script files are not permitted.");
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (startsWithBytes(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mimeType: "image/png", extension: ".png", isSafeInlineImage: true };
  }

  // JPEG: FF D8 FF
  if (startsWithBytes(head, [0xff, 0xd8, 0xff])) {
    return { mimeType: "image/jpeg", extension: ".jpg", isSafeInlineImage: true };
  }

  // GIF87a / GIF89a
  if (
    startsWithBytes(head, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWithBytes(head, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return { mimeType: "image/gif", extension: ".gif", isSafeInlineImage: true };
  }

  // WebP: RIFF....WEBP
  if (
    startsWithBytes(head, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithBytes(head, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return { mimeType: "image/webp", extension: ".webp", isSafeInlineImage: true };
  }

  // PDF: %PDF-
  if (startsWithBytes(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return { mimeType: "application/pdf", extension: ".pdf", isSafeInlineImage: false };
  }

  // ZIP / OOXML archive: PK\x03\x04 or empty PK\x05\x06
  if (
    startsWithBytes(head, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(head, [0x50, 0x4b, 0x05, 0x06])
  ) {
    return { mimeType: "application/zip", extension: ".zip", isSafeInlineImage: false };
  }

  // GZIP: 1F 8B
  if (startsWithBytes(head, [0x1f, 0x8b])) {
    return { mimeType: "application/gzip", extension: ".gz", isSafeInlineImage: false };
  }

  // Safe plain-text formats (strictly allowlisted extensions + UTF-8 + zero HTML/SVG signatures)
  const ext = getLowerExtension(originalFilename);
  const textMime = ALLOWED_TEXT_EXTENSIONS.get(ext);
  if (textMime && isValidUtf8Text(head)) {
    const sampleText = head.toString("utf8");
    if (isDangerousActiveText(sampleText)) {
      throw new StorageError(
        "INVALID_KEY",
        "HTML, SVG, and active script documents are not permitted.",
      );
    }
    return { mimeType: textMime, extension: ext, isSafeInlineImage: false };
  }

  throw new StorageError(
    "INVALID_KEY",
    "Unsupported or spoofed file type. Allowed formats: PNG, JPEG, GIF, WebP, PDF, ZIP, GZIP, TXT, MD, JSON, CSV.",
  );
}

/**
 * Produces a safe display/download filename free of path separators, quotes, and control chars.
 */
export function sanitizeAttachmentFilename(raw: string): string {
  const leaf = raw.replaceAll("\\", "/").split("/").pop() ?? "";
  let cleaned = "";
  for (const ch of leaf) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || "\"';<>|:*?".includes(ch)) {
      cleaned += "_";
    } else {
      cleaned += ch;
    }
  }
  const base = cleaned.replace(/^\.+/, "").trim();

  if (!base || base.length === 0) {
    return "attachment";
  }
  return base.slice(0, 180);
}

/**
 * Builds hardened serving headers for attachment downloads.
 * Always includes `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`,
 * and `Content-Security-Policy: default-src 'none'; sandbox`.
 */
export function buildAttachmentDownloadHeaders(options: {
  readonly mimeType: string;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly inline?: boolean;
}): Record<string, string> {
  const safeName = sanitizeAttachmentFilename(options.filename);
  const asciiName = safeName.replace(/[^\x20-\x7e]/g, "_");
  const isSafeInline =
    Boolean(options.inline) &&
    (options.mimeType === "image/png" ||
      options.mimeType === "image/jpeg" ||
      options.mimeType === "image/gif" ||
      options.mimeType === "image/webp");

  const disposition = isSafeInline ? "inline" : "attachment";
  return {
    "Content-Type": options.mimeType,
    "Content-Length": String(options.sizeBytes),
    "Content-Disposition": `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  };
}

export interface AvatarImageInspectionResult {
  readonly mimeType: "image/jpeg" | "image/png" | "image/webp";
  readonly extension: ".jpg" | ".png" | ".webp";
}

const AVATAR_EXTENSION_TO_MIME = new Map<string, AvatarImageInspectionResult["mimeType"]>([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
]);

const AVATAR_MIME_TO_CANONICAL_EXT = new Map<string, AvatarImageInspectionResult["extension"]>([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
]);

/**
 * Strictly validates user avatar uploads across three independent layers:
 * 1. File extension allowlist (.jpg, .jpeg, .png, .webp)
 * 2. Declared MIME type allowlist (when provided by client)
 * 3. Actual binary magic-byte signature (JPEG, PNG, or WebP) matching both extension and MIME
 * Rejects SVG, HTML, GIF, executables, polyglot active headers, and spoofed extensions.
 */
export function inspectAvatarImageMagicBytes(
  payload: Buffer,
  originalFilename: string,
  declaredMimeType?: string | null,
): AvatarImageInspectionResult {
  if (payload.byteLength === 0) {
    throw new StorageError("INVALID_KEY", "Avatar image file must not be empty.");
  }

  const safeName = sanitizeAttachmentFilename(originalFilename);
  const ext = getLowerExtension(safeName);
  const expectedMimeFromExt = AVATAR_EXTENSION_TO_MIME.get(ext);
  if (!expectedMimeFromExt) {
    throw new StorageError(
      "INVALID_KEY",
      "Unsupported avatar file extension. Please upload a JPEG, PNG, or WebP image.",
    );
  }

  const normalizedDeclaredMime = declaredMimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalizedDeclaredMime.length > 0 && normalizedDeclaredMime !== "application/octet-stream") {
    const allowedExt = AVATAR_MIME_TO_CANONICAL_EXT.get(normalizedDeclaredMime);
    if (!allowedExt) {
      throw new StorageError(
        "INVALID_KEY",
        "Unsupported avatar MIME type. Allowed formats: JPEG, PNG, and WebP.",
      );
    }
    if (normalizedDeclaredMime !== expectedMimeFromExt) {
      throw new StorageError(
        "INVALID_KEY",
        "Avatar file extension does not match its declared image MIME type.",
      );
    }
  }

  const inspected = inspectFileMagicBytes(payload, safeName);
  const canonicalExt = AVATAR_MIME_TO_CANONICAL_EXT.get(inspected.mimeType);
  if (!canonicalExt) {
    throw new StorageError(
      "INVALID_KEY",
      "Avatar file content is not a valid JPEG, PNG, or WebP image.",
    );
  }

  if (inspected.mimeType !== expectedMimeFromExt) {
    throw new StorageError(
      "INVALID_KEY",
      "Avatar file signature does not match its file extension. Please upload an unmodified JPEG, PNG, or WebP image.",
    );
  }

  // Defense-in-depth: reject obvious active HTML/SVG/script polyglots embedded near the file header
  const headAscii = payload
    .subarray(0, Math.min(payload.byteLength, 1024))
    .toString("latin1")
    .toLowerCase();
  if (/<(?:script|svg|html|iframe|object|embed)\b/.test(headAscii)) {
    throw new StorageError(
      "INVALID_KEY",
      "Avatar image contains disallowed active markup signatures.",
    );
  }

  return {
    mimeType: inspected.mimeType as AvatarImageInspectionResult["mimeType"],
    extension: canonicalExt,
  };
}

/**
 * Builds hardened serving headers for owner-authenticated custom user avatars.
 */
export function buildAvatarResponseHeaders(options: {
  readonly mimeType: string;
  readonly extension: string;
  readonly sizeBytes?: number;
  readonly etag: string;
}): Record<string, string> {
  const safeExt = options.extension.replace(/[^a-z0-9.]/gi, "") || ".bin";
  return {
    "Content-Type": options.mimeType,
    ...(options.sizeBytes !== undefined ? { "Content-Length": String(options.sizeBytes) } : {}),
    "Content-Disposition": `inline; filename="avatar${safeExt}"`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": "private, max-age=300, must-revalidate",
    ETag: `"${options.etag}"`,
  };
}
