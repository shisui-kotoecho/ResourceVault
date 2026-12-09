#!/usr/bin/env node
/* global console */
/**
 * ResourceVault Backup Authenticated Encryption Utility (Zero-Cost, Open-Source)
 *
 * Uses Node.js built-in OpenSSL `node:crypto`:
 *   - 256-bit CSPRNG master backup key (`RVBK1:<base64url>`)
 *   - HKDF-SHA256 per-file subkey derivation (random 16-byte salt + file label context)
 *   - Chunked AES-256-GCM (64 KiB chunks) with per-chunk 96-bit CSPRNG IV and
 *     authenticated associated data (AAD) binding file header, chunk index, and finality flag
 *     to prevent tampering, truncation, reordering, or cross-file substitution.
 *
 * CLI commands:
 *   node infrastructure/scripts/backup-crypto.mjs generate-key <output-key-file>
 *   node infrastructure/scripts/backup-crypto.mjs encrypt --key-file <path> --input <path> --output <path> [--label <name>]
 *   node infrastructure/scripts/backup-crypto.mjs decrypt --key-file <path> --input <path> --output <path> [--label <name>]
 *   node infrastructure/scripts/backup-crypto.mjs verify  --key-file <path> --input <path> [--label <name>]
 */

import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const KEY_PREFIX = "RVBK1:";
export const FORMAT_MAGIC = Buffer.from("RVENC1\0\0", "ascii"); // 8 bytes
export const SALT_BYTES = 16;
export const HEADER_BYTES = 36; // 8 magic + 16 salt + 4 chunkSize + 8 reserved
export const DEFAULT_CHUNK_BYTES = 64 * 1024;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
export const CHUNK_META_BYTES = 4 + 1 + IV_BYTES + TAG_BYTES; // 33 bytes

export function generateBackupKeyString() {
  return `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function parseBackupKeyString(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed.startsWith(KEY_PREFIX)) {
    throw new Error(
      `Invalid backup encryption key format. Expected key starting with '${KEY_PREFIX}'.`,
    );
  }
  const encoded = trimmed.slice(KEY_PREFIX.length);
  const keyBytes = Buffer.from(encoded, "base64url");
  if (keyBytes.byteLength !== 32) {
    throw new Error(
      `Invalid backup encryption key length (${keyBytes.byteLength} bytes). Expected 32 bytes (256-bit).`,
    );
  }
  return keyBytes;
}

export function readBackupKeyFile(keyFilePath) {
  if (!keyFilePath || !existsSync(keyFilePath)) {
    throw new Error(`Backup encryption key file not found: '${keyFilePath}'`);
  }
  const content = readFileSync(keyFilePath, "utf8");
  return parseBackupKeyString(content);
}

export function writeBackupKeyFile(keyFilePath, { overwrite = false } = {}) {
  const resolved = path.resolve(keyFilePath);
  if (!overwrite && existsSync(resolved)) {
    throw new Error(
      `Refusing to overwrite existing backup key file '${resolved}'. Remove it manually or choose a new path.`,
    );
  }
  mkdirSync(path.dirname(resolved), { recursive: true });
  const keyStr = generateBackupKeyString();
  writeFileSync(resolved, `${keyStr}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(resolved, 0o600);
  } catch {
    // Windows ACLs do not support POSIX chmod bits; best-effort only.
  }
  return resolved;
}

export function assertKeyOutsideDirectory(keyFilePath, backupDirPath) {
  const resolvedKey = path.resolve(keyFilePath);
  const resolvedDir = path.resolve(backupDirPath);
  const rel = path.relative(resolvedDir, resolvedKey);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
    throw new Error(
      `Security violation: backup encryption key '${resolvedKey}' must NEVER be stored inside backup directory '${resolvedDir}'.`,
    );
  }
}

function deriveFileSubkey(masterKey, salt, label) {
  const info = Buffer.from(`resourcevault-backup-v1:${label}`, "utf8");
  return Buffer.from(hkdfSync("sha256", masterKey, salt, info, 32));
}

function buildChunkAad(headerBuf, chunkIndex, isFinal) {
  const meta = Buffer.alloc(5);
  meta.writeUInt32BE(chunkIndex, 0);
  meta.writeUInt8(isFinal ? 1 : 0, 4);
  return Buffer.concat([headerBuf, meta]);
}

function readExact(fd, buffer, expectedBytes) {
  let offset = 0;
  while (offset < expectedBytes) {
    const n = readSync(fd, buffer, offset, expectedBytes - offset, null);
    if (n === 0) {
      return offset;
    }
    offset += n;
  }
  return offset;
}

export function encryptFile({
  inputPath,
  outputPath,
  keyBytes,
  label = path.basename(inputPath),
  chunkBytes = DEFAULT_CHUNK_BYTES,
  overwrite = false,
}) {
  const resolvedOut = path.resolve(outputPath);
  if (!overwrite && existsSync(resolvedOut)) {
    throw new Error(`Refusing to overwrite existing encrypted file '${resolvedOut}'.`);
  }

  const salt = randomBytes(SALT_BYTES);
  const fileKey = deriveFileSubkey(keyBytes, salt, label);

  const header = Buffer.alloc(HEADER_BYTES);
  FORMAT_MAGIC.copy(header, 0);
  salt.copy(header, 8);
  header.writeUInt32BE(chunkBytes, 24);
  // bytes 28..35 remain zero (reserved)

  const totalSize = statSync(inputPath).size;
  const inFd = openSync(inputPath, "r");
  const outFd = openSync(resolvedOut, "w", 0o600);
  const readBuf = Buffer.allocUnsafe(chunkBytes);
  let bytesReadTotal = 0;
  let chunkIndex = 0;

  try {
    writeSync(outFd, header);

    // Handle 0-byte files cleanly by emitting a single authenticated final empty chunk
    if (totalSize === 0) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", fileKey, iv);
      cipher.setAAD(buildChunkAad(header, 0, true));
      const ciphertext = Buffer.concat([cipher.update(Buffer.alloc(0)), cipher.final()]);
      const tag = cipher.getAuthTag();

      const frameHeader = Buffer.alloc(CHUNK_META_BYTES);
      frameHeader.writeUInt32BE(ciphertext.byteLength, 0);
      frameHeader.writeUInt8(1, 4);
      iv.copy(frameHeader, 5);
      tag.copy(frameHeader, 5 + IV_BYTES);
      writeSync(outFd, frameHeader);
      return { chunks: 1, plaintextBytes: 0 };
    }

    while (bytesReadTotal < totalSize) {
      const toRead = Math.min(chunkBytes, totalSize - bytesReadTotal);
      const got = readExact(inFd, readBuf, toRead);
      if (got !== toRead) {
        throw new Error(`Unexpected EOF while reading '${inputPath}'.`);
      }
      bytesReadTotal += got;
      const isFinal = bytesReadTotal >= totalSize;

      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", fileKey, iv);
      cipher.setAAD(buildChunkAad(header, chunkIndex, isFinal));

      const plainSlice = readBuf.subarray(0, got);
      const ciphertext = Buffer.concat([cipher.update(plainSlice), cipher.final()]);
      const tag = cipher.getAuthTag();

      const frameHeader = Buffer.alloc(CHUNK_META_BYTES);
      frameHeader.writeUInt32BE(ciphertext.byteLength, 0);
      frameHeader.writeUInt8(isFinal ? 1 : 0, 4);
      iv.copy(frameHeader, 5);
      tag.copy(frameHeader, 5 + IV_BYTES);

      writeSync(outFd, frameHeader);
      writeSync(outFd, ciphertext);
      chunkIndex += 1;
    }

    return { chunks: chunkIndex, plaintextBytes: bytesReadTotal };
  } catch (error) {
    try {
      closeSync(outFd);
    } catch {
      // Ignore close error during failure cleanup
    }
    try {
      unlinkSync(resolvedOut);
    } catch {
      // Ignore unlink error during failure cleanup
    }
    throw error;
  } finally {
    try {
      closeSync(inFd);
    } catch {
      // Ignore close error during cleanup
    }
    try {
      closeSync(outFd);
    } catch {
      // Ignore close error during cleanup
    }
    fileKey.fill(0);
  }
}

export function decryptFile({
  inputPath,
  outputPath = null,
  keyBytes,
  label = path.basename(inputPath).replace(/\.enc$/i, ""),
  overwrite = false,
}) {
  const resolvedOut = outputPath ? path.resolve(outputPath) : null;
  if (resolvedOut && !overwrite && existsSync(resolvedOut)) {
    throw new Error(`Refusing to overwrite existing decrypted file '${resolvedOut}'.`);
  }

  const inFd = openSync(inputPath, "r");
  let outFd = null;
  let fileKey = null;

  try {
    const header = Buffer.alloc(HEADER_BYTES);
    const headerRead = readExact(inFd, header, HEADER_BYTES);
    if (headerRead !== HEADER_BYTES || !header.subarray(0, 8).equals(FORMAT_MAGIC)) {
      throw new Error(`Invalid or corrupted encrypted backup header in '${inputPath}'.`);
    }

    const salt = header.subarray(8, 24);
    const maxChunkSize = header.readUInt32BE(24);
    if (maxChunkSize < 1024 || maxChunkSize > 16 * 1024 * 1024) {
      throw new Error(`Unsupported backup chunk size (${maxChunkSize}) in '${inputPath}'.`);
    }

    fileKey = deriveFileSubkey(keyBytes, salt, label);
    if (resolvedOut) {
      outFd = openSync(resolvedOut, "w", 0o600);
    }

    const frameHeader = Buffer.alloc(CHUNK_META_BYTES);
    let chunkIndex = 0;
    let totalPlainBytes = 0;
    let sawFinal = false;

    while (true) {
      const metaRead = readExact(inFd, frameHeader, CHUNK_META_BYTES);
      if (metaRead === 0) {
        break;
      }
      if (metaRead !== CHUNK_META_BYTES) {
        throw new Error(
          `Truncated encrypted chunk header at chunk ${chunkIndex} in '${inputPath}'.`,
        );
      }
      if (sawFinal) {
        throw new Error(
          `Unexpected trailing data after final authenticated chunk in '${inputPath}'.`,
        );
      }

      const cipherLen = frameHeader.readUInt32BE(0);
      const finalFlag = frameHeader.readUInt8(4);
      if (finalFlag !== 0 && finalFlag !== 1) {
        throw new Error(`Invalid chunk finality flag (${finalFlag}) in '${inputPath}'.`);
      }
      if (cipherLen > maxChunkSize) {
        throw new Error(`Chunk ${chunkIndex} exceeds declared max chunk size in '${inputPath}'.`);
      }

      const iv = frameHeader.subarray(5, 5 + IV_BYTES);
      const tag = frameHeader.subarray(5 + IV_BYTES, CHUNK_META_BYTES);

      const cipherBuf = Buffer.allocUnsafe(cipherLen);
      const gotCipher = readExact(inFd, cipherBuf, cipherLen);
      if (gotCipher !== cipherLen) {
        throw new Error(`Truncated encrypted payload at chunk ${chunkIndex} in '${inputPath}'.`);
      }

      const isFinal = finalFlag === 1;
      const decipher = createDecipheriv("aes-256-gcm", fileKey, iv);
      decipher.setAAD(buildChunkAad(header, chunkIndex, isFinal));
      decipher.setAuthTag(tag);

      let plaintext;
      try {
        plaintext = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
      } catch {
        throw new Error(
          `Authentication failed while decrypting '${inputPath}' (chunk ${chunkIndex}): wrong encryption key or tampered/corrupted archive.`,
        );
      }

      if (outFd !== null && plaintext.byteLength > 0) {
        writeSync(outFd, plaintext);
      }
      totalPlainBytes += plaintext.byteLength;
      chunkIndex += 1;
      sawFinal = isFinal;
    }

    if (!sawFinal) {
      throw new Error(
        `Encrypted archive '${inputPath}' ended prematurely without a verified final chunk.`,
      );
    }

    return { chunks: chunkIndex, plaintextBytes: totalPlainBytes };
  } catch (error) {
    if (outFd !== null) {
      try {
        closeSync(outFd);
      } catch {
        // Ignore close error during failure cleanup
      }
      outFd = null;
    }
    if (resolvedOut) {
      try {
        unlinkSync(resolvedOut);
      } catch {
        // Ignore unlink error during failure cleanup
      }
    }
    throw error;
  } finally {
    try {
      closeSync(inFd);
    } catch {
      // Ignore close error during cleanup
    }
    if (outFd !== null) {
      try {
        closeSync(outFd);
      } catch {
        // Ignore close error during cleanup
      }
    }
    fileKey?.fill(0);
  }
}

function parseCliFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        flags[name] = true;
      } else {
        flags[name] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function runCli() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseCliFlags(rest);

  if (command === "generate-key") {
    const targetPath = flags.output ?? positional[0];
    if (!targetPath || typeof targetPath !== "string") {
      throw new Error("Usage: backup-crypto.mjs generate-key <output-key-file>");
    }
    const created = writeBackupKeyFile(targetPath, { overwrite: Boolean(flags.force) });
    console.log(`[backup-crypto] Generated 256-bit backup encryption key at: ${created}`);
    console.log(
      "[backup-crypto] IMPORTANT: Store a copy of this key in a secure password manager or offline vault OUTSIDE the backups directory. Lost keys cannot be recovered.",
    );
    return;
  }

  if (command === "encrypt") {
    const keyFile = flags["key-file"];
    const inputPath = flags.input;
    const outputPath = flags.output;
    if (
      typeof keyFile !== "string" ||
      typeof inputPath !== "string" ||
      typeof outputPath !== "string"
    ) {
      throw new Error(
        "Usage: backup-crypto.mjs encrypt --key-file <path> --input <path> --output <path> [--label <name>]",
      );
    }
    assertKeyOutsideDirectory(keyFile, path.dirname(outputPath));
    const keyBytes = readBackupKeyFile(keyFile);
    try {
      const label = typeof flags.label === "string" ? flags.label : path.basename(inputPath);
      const res = encryptFile({ inputPath, outputPath, keyBytes, label });
      console.log(
        `[backup-crypto] Encrypted '${label}' (${res.plaintextBytes} bytes across ${res.chunks} authenticated AES-256-GCM chunks).`,
      );
    } finally {
      keyBytes.fill(0);
    }
    return;
  }

  if (command === "decrypt" || command === "verify") {
    const keyFile = flags["key-file"];
    const inputPath = flags.input;
    const outputPath = command === "decrypt" ? flags.output : null;
    if (typeof keyFile !== "string" || typeof inputPath !== "string") {
      throw new Error(
        `Usage: backup-crypto.mjs ${command} --key-file <path> --input <path>${command === "decrypt" ? " --output <path>" : ""} [--label <name>]`,
      );
    }
    if (command === "decrypt" && typeof outputPath !== "string") {
      throw new Error("Missing required --output <path> for decrypt command.");
    }
    const keyBytes = readBackupKeyFile(keyFile);
    try {
      const label =
        typeof flags.label === "string"
          ? flags.label
          : path.basename(inputPath).replace(/\.enc$/i, "");
      const res = decryptFile({
        inputPath,
        outputPath: command === "decrypt" ? outputPath : null,
        keyBytes,
        label,
      });
      console.log(
        `[backup-crypto] ${command === "verify" ? "Verified" : "Decrypted"} '${label}' (${res.plaintextBytes} bytes across ${res.chunks} chunks).`,
      );
    } finally {
      keyBytes.fill(0);
    }
    return;
  }

  throw new Error("Unknown command. Supported commands: generate-key, encrypt, decrypt, verify.");
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  try {
    runCli();
  } catch (error) {
    console.error(
      `[backup-crypto] ERROR: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
