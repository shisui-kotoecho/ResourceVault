import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertKeyOutsideDirectory,
  decryptFile,
  encryptFile,
  generateBackupKeyString,
  parseBackupKeyString,
  readBackupKeyFile,
  writeBackupKeyFile,
} from "../../infrastructure/scripts/backup-crypto.mjs";

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

describe("Encrypted Backups at Rest (AES-256-GCM + HKDF-SHA256)", () => {
  let workDir: string;
  let secretsDir: string;
  let backupsDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(path.join(tmpdir(), "rv-backup-crypto-test-"));
    secretsDir = path.join(workDir, "secrets");
    backupsDir = path.join(workDir, "backups");
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("generates 256-bit keys, refuses overwriting existing key files, and forbids keys inside backup directory", () => {
    const keyPath = path.join(secretsDir, "backup.key");
    const created = writeBackupKeyFile(keyPath);
    const keyBytes = readBackupKeyFile(created);
    expect(keyBytes.byteLength).toBe(32);

    // Must never silently overwrite an existing key file
    expect(() => writeBackupKeyFile(keyPath)).toThrow(/Refusing to overwrite/i);

    // Must forbid storing the encryption key inside the backup output directory
    expect(() =>
      assertKeyOutsideDirectory(path.join(backupsDir, "resourcevault-1", "backup.key"), backupsDir),
    ).toThrow(/Security violation/i);

    // Valid external key path passes
    expect(() => assertKeyOutsideDirectory(keyPath, backupsDir)).not.toThrow();

    // Invalid key formats rejected cleanly
    expect(() => parseBackupKeyString("not-a-valid-key")).toThrow(/Invalid backup encryption key/i);
  });

  it("encrypts and decrypts multi-chunk binary files cleanly without leaking key material", () => {
    const keyStr = generateBackupKeyString();
    const keyBytes = parseBackupKeyString(keyStr);

    // >200 KiB payload crosses 4 x 64 KiB authenticated chunks
    const original = randomBytes(210_000);
    const inputPath = path.join(workDir, "postgres.dump");
    const encPath = path.join(workDir, "postgres.dump.enc");
    const decPath = path.join(workDir, "postgres.restored.dump");
    writeFileSync(inputPath, original);

    const encStats = encryptFile({
      inputPath,
      outputPath: encPath,
      keyBytes,
      label: "postgres.dump",
    });
    expect(encStats.chunks).toBe(4);
    expect(encStats.plaintextBytes).toBe(original.byteLength);

    // Encrypted output must NOT contain the plaintext or the key string
    const ciphertext = readFileSync(encPath);
    expect(ciphertext.includes(Buffer.from(keyStr, "utf8"))).toBe(false);
    expect(ciphertext.includes(keyBytes)).toBe(false);
    expect(ciphertext.includes(original.subarray(0, 64))).toBe(false);

    // Refuses overwriting existing encrypted/decrypted target
    expect(() =>
      encryptFile({ inputPath, outputPath: encPath, keyBytes, label: "postgres.dump" }),
    ).toThrow(/Refusing to overwrite/i);

    // Verify-only mode succeeds with zero output file
    const verifyStats = decryptFile({
      inputPath: encPath,
      outputPath: null,
      keyBytes,
      label: "postgres.dump",
    });
    expect(verifyStats.plaintextBytes).toBe(original.byteLength);

    // Full decrypt matches original byte-for-byte
    const decStats = decryptFile({
      inputPath: encPath,
      outputPath: decPath,
      keyBytes,
      label: "postgres.dump",
    });
    expect(decStats.plaintextBytes).toBe(original.byteLength);
    expect(sha256(readFileSync(decPath))).toBe(sha256(original));
  });

  it("detects wrong keys, bit-flips, truncation, and cross-file label substitution", () => {
    const keyA = parseBackupKeyString(generateBackupKeyString());
    const keyB = parseBackupKeyString(generateBackupKeyString());

    const inputPath = path.join(workDir, "storage.tar.gz");
    const encPath = path.join(workDir, "storage.tar.gz.enc");
    writeFileSync(inputPath, randomBytes(140_000));

    encryptFile({
      inputPath,
      outputPath: encPath,
      keyBytes: keyA,
      label: "storage.tar.gz",
    });

    // 1. Wrong key rejected
    expect(() =>
      decryptFile({
        inputPath: encPath,
        outputPath: null,
        keyBytes: keyB,
        label: "storage.tar.gz",
      }),
    ).toThrow(/Authentication failed/i);

    // 2. Cross-file label substitution rejected (HKDF context mismatch)
    expect(() =>
      decryptFile({ inputPath: encPath, outputPath: null, keyBytes: keyA, label: "postgres.dump" }),
    ).toThrow(/Authentication failed/i);

    // 3. Single-bit tamper detected
    const tamperedPath = path.join(workDir, "storage.tampered.enc");
    const raw = Buffer.from(readFileSync(encPath));
    raw[100] = raw[100]! ^ 0x01;
    writeFileSync(tamperedPath, raw);
    expect(() =>
      decryptFile({
        inputPath: tamperedPath,
        outputPath: null,
        keyBytes: keyA,
        label: "storage.tar.gz",
      }),
    ).toThrow(/Authentication failed/i);

    // 4. Truncated archive (missing final chunk) rejected
    const truncatedPath = path.join(workDir, "storage.truncated.enc");
    writeFileSync(truncatedPath, readFileSync(encPath).subarray(0, 70_000));
    expect(() =>
      decryptFile({
        inputPath: truncatedPath,
        outputPath: null,
        keyBytes: keyA,
        label: "storage.tar.gz",
      }),
    ).toThrow(/Truncated|prematurely/i);
  });

  it("handles 0-byte edge-case archives cleanly", () => {
    const key = parseBackupKeyString(generateBackupKeyString());
    const emptyIn = path.join(workDir, "empty.bin");
    const emptyEnc = path.join(workDir, "empty.bin.enc");
    const emptyOut = path.join(workDir, "empty.out.bin");
    writeFileSync(emptyIn, Buffer.alloc(0));

    encryptFile({ inputPath: emptyIn, outputPath: emptyEnc, keyBytes: key, label: "empty.bin" });
    const res = decryptFile({
      inputPath: emptyEnc,
      outputPath: emptyOut,
      keyBytes: key,
      label: "empty.bin",
    });
    expect(res.plaintextBytes).toBe(0);
    expect(readFileSync(emptyOut).byteLength).toBe(0);
  });
});
