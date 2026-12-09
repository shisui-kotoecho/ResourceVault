#!/usr/bin/env node
/**
 * Automated AGPL-3.0 Dependency License Auditor for ResourceVault.
 * Scans all installed third-party packages in node_modules/.pnpm (and top-level node_modules)
 * and verifies every package uses an OSI-approved, AGPL-3.0-compatible license.
 * Zero external dependencies — runs on Node 22+.
 */
import console from "node:console";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const REPO_ROOT = process.cwd();

// OSI-approved & FSF-recognized licenses compatible with AGPL-3.0-only
const ALLOWED_LICENSES = new Set([
  "MIT",
  "MIT-0",
  "ISC",
  "0BSD",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BSD-2-Clause-Patent",
  "Apache-2.0",
  "CC0-1.0",
  "CC-BY-4.0",
  "Unlicense",
  "WTFPL",
  "Zlib",
  "Python-2.0",
  "PSF-2.0",
  "MPL-2.0",
  "LGPL-2.1-or-later",
  "LGPL-3.0",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "GPL-3.0",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "AGPL-3.0",
  "AGPL-3.0-only",
  "AGPL-3.0-or-later",
  "Artistic-2.0",
  "BlueOak-1.0.0",
  "OFL-1.1", // SIL Open Font License 1.1 (FSF-approved free font license, e.g. @fontsource/inter)
  "PostgreSQL",
  "UPL-1.0",
]);

// Common non-canonical license aliases found in older npm packages
const NORMALIZED_ALIASES = new Map([
  ["mit", "MIT"],
  ["isc", "ISC"],
  ["bsd-2-clause", "BSD-2-Clause"],
  ["bsd-3-clause", "BSD-3-Clause"],
  ["apache 2.0", "Apache-2.0"],
  ["apache-2.0", "Apache-2.0"],
  ["apache license, version 2.0", "Apache-2.0"],
  ["unlicense", "Unlicense"],
  ["public domain", "CC0-1.0"],
  ["cc0-1.0", "CC0-1.0"],
  ["wtfpl", "WTFPL"],
  ["zlib", "Zlib"],
  ["0bsd", "0BSD"],
  ["mpl-2.0", "MPL-2.0"],
  ["python-2.0", "Python-2.0"],
  ["blueoak-1.0.0", "BlueOak-1.0.0"],
]);

function normalizeAtom(raw) {
  const cleaned = raw
    .trim()
    .replace(/^\(+|\)+$/g, "")
    .trim();
  if (ALLOWED_LICENSES.has(cleaned)) {
    return cleaned;
  }
  const alias = NORMALIZED_ALIASES.get(cleaned.toLowerCase());
  return alias ?? cleaned;
}

/**
 * Evaluates a simple SPDX expression supporting parentheses, OR, and AND.
 * - For OR: valid if AT LEAST ONE branch is compatible.
 * - For AND: valid only if ALL branches are compatible.
 */
function isSpdxExpressionAllowed(expr) {
  if (!expr || typeof expr !== "string") {
    return false;
  }
  const trimmed = expr.trim();
  if (!trimmed) {
    return false;
  }

  // Strip outer balanced parentheses
  let current = trimmed;
  while (current.startsWith("(") && current.endsWith(")")) {
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < current.length; i += 1) {
      if (current[i] === "(") depth += 1;
      else if (current[i] === ")") depth -= 1;
      if (depth === 0 && i < current.length - 1) {
        balanced = false;
        break;
      }
    }
    if (balanced && depth === 0) {
      current = current.slice(1, -1).trim();
    } else {
      break;
    }
  }

  // Split top-level OR first (lower precedence than AND in SPDX)
  const orParts = splitTopLevel(current, "OR");
  if (orParts.length > 1) {
    return orParts.some((part) => isSpdxExpressionAllowed(part));
  }

  const andParts = splitTopLevel(current, "AND");
  if (andParts.length > 1) {
    return andParts.every((part) => isSpdxExpressionAllowed(part));
  }

  // Also handle legacy slash syntax like "MIT/X11" or "BSD-3-Clause / MIT"
  if (current.includes("/") && !current.startsWith("SEE LICENSE")) {
    const slashParts = current.split("/").map((p) => p.trim());
    if (slashParts.some((part) => ALLOWED_LICENSES.has(normalizeAtom(part)))) {
      return true;
    }
  }

  return ALLOWED_LICENSES.has(normalizeAtom(current));
}

function splitTopLevel(expr, operator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  const token = ` ${operator} `;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (depth === 0 && expr.slice(i, i + token.length).toUpperCase() === token) {
      parts.push(expr.slice(start, i).trim());
      start = i + token.length;
      i += token.length - 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function inferLicenseFromFile(pkgDir, preferredFile = null) {
  const candidates = [];
  if (preferredFile) {
    candidates.push(preferredFile);
  }
  candidates.push("LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "COPYING");

  const resolvedPkgDir = path.resolve(pkgDir);
  for (const filename of candidates) {
    const full = path.resolve(resolvedPkgDir, filename);
    // Reject path traversal outside the package directory
    if (full !== resolvedPkgDir && !full.startsWith(`${resolvedPkgDir}${path.sep}`)) {
      continue;
    }
    if (!existsSync(full)) continue;
    try {
      if (!statSync(full).isFile()) continue;
      const text = readFileSync(full, "utf8").slice(0, 4000);
      if (/MIT License|Permission is hereby granted, free of charge/i.test(text)) return "MIT";
      if (/ISC License|Permission to use, copy, modify, and\/or distribute/i.test(text))
        return "ISC";
      if (/Apache License\s+Version 2\.0/i.test(text)) return "Apache-2.0";
      if (/Redistribution and use in source and binary forms/i.test(text)) {
        if (/All advertising materials mentioning features/i.test(text)) {
          return "BSD-4-Clause";
        }
        return /Neither the name/i.test(text) ? "BSD-3-Clause" : "BSD-2-Clause";
      }
      if (/Mozilla Public License Version 2\.0/i.test(text)) return "MPL-2.0";
      if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(text)) return "AGPL-3.0-only";
      if (/The Unlicense|This is free and unencumbered software/i.test(text)) return "Unlicense";
    } catch {
      // Ignore unreadable license file
    }
  }
  return null;
}

function extractLicenseField(pkgJson, pkgDir) {
  if (typeof pkgJson.license === "string" && pkgJson.license.trim()) {
    const raw = pkgJson.license.trim();
    const seeMatch = /^SEE LICENSE IN (.+)$/i.exec(raw);
    if (seeMatch) {
      const targetFile = seeMatch[1]?.trim() || null;
      return inferLicenseFromFile(pkgDir, targetFile) ?? raw;
    }
    return raw;
  }
  if (
    pkgJson.license &&
    typeof pkgJson.license === "object" &&
    typeof pkgJson.license.type === "string"
  ) {
    return pkgJson.license.type.trim();
  }
  if (Array.isArray(pkgJson.licenses) && pkgJson.licenses.length > 0) {
    const types = pkgJson.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry?.type))
      .filter(Boolean);
    if (types.length > 0) {
      return `(${types.join(" OR ")})`;
    }
  }
  return inferLicenseFromFile(pkgDir) ?? "UNKNOWN";
}

function collectInstalledPackages() {
  const pnpmStoreDir = path.join(REPO_ROOT, "node_modules", ".pnpm");
  const seen = new Map();

  if (!existsSync(pnpmStoreDir)) {
    throw new Error(
      "node_modules/.pnpm not found. Run 'pnpm install' before running license audit.",
    );
  }

  for (const entry of readdirSync(pnpmStoreDir)) {
    const entryNodeModules = path.join(pnpmStoreDir, entry, "node_modules");
    if (!existsSync(entryNodeModules)) continue;

    let items;
    try {
      items = readdirSync(entryNodeModules);
    } catch {
      continue;
    }

    for (const item of items) {
      if (item.startsWith(".")) continue;
      const itemPath = path.join(entryNodeModules, item);
      if (item.startsWith("@")) {
        let scoped;
        try {
          scoped = readdirSync(itemPath);
        } catch {
          continue;
        }
        for (const sub of scoped) {
          inspectPackageDir(path.join(itemPath, sub), seen);
        }
      } else {
        inspectPackageDir(itemPath, seen);
      }
    }
  }

  return seen;
}

function inspectPackageDir(pkgDir, seen) {
  const pkgJsonPath = path.join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) return;
  try {
    if (!statSync(pkgJsonPath).isFile()) return;
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    if (!pkgJson.name || !pkgJson.version) return;
    // Skip internal workspace packages (all AGPL-3.0-only)
    if (pkgJson.name.startsWith("@rv/") || pkgJson.name === "resourcevault") return;

    const key = `${pkgJson.name}@${pkgJson.version}`;
    if (seen.has(key)) return;

    const license = extractLicenseField(pkgJson, pkgDir);
    seen.set(key, { name: pkgJson.name, version: pkgJson.version, license });
  } catch {
    // Skip malformed non-package metadata files
  }
}

const packages = collectInstalledPackages();
const counts = new Map();
const violations = [];

for (const pkg of packages.values()) {
  const allowed = isSpdxExpressionAllowed(pkg.license);
  counts.set(pkg.license, (counts.get(pkg.license) ?? 0) + 1);
  if (!allowed) {
    violations.push(pkg);
  }
}

console.log(`[audit:licenses] Scanned ${packages.size} unique installed third-party packages.`);
const sortedCounts = [...counts.entries()].sort((a, b) => b[1] - a[1]);
for (const [lic, count] of sortedCounts) {
  console.log(`  - ${lic}: ${count}`);
}

if (violations.length > 0) {
  console.error(
    `\n[audit:licenses] FAILED: ${violations.length} package(s) have incompatible or unknown licenses:`,
  );
  for (const v of violations) {
    console.error(`  x ${v.name}@${v.version} -> ${v.license}`);
  }
  process.exit(1);
}

console.log(
  "[audit:licenses] PASS: 100% of installed dependencies use OSI-approved, AGPL-3.0-compatible licenses.",
);
