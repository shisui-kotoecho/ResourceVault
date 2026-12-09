import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkStorageHealth,
  LocalStorageProvider,
  resolveSafeStoragePath,
  StorageError,
} from "./local";

async function readStreamToString(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString("utf8");
}

describe("@rv/storage LocalStorageProvider", () => {
  let tempDir: string;
  let storage: LocalStorageProvider;

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "rv-storage-test-"));
    storage = new LocalStorageProvider({ rootDir: tempDir, maxFileBytes: 1024 });
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("writes, reads, checks existence, and deletes stored files atomically", async () => {
    const key = "ws-1/2026/12/sample.txt";
    const payload = Buffer.from("Hello persistent volume!", "utf8");

    await storage.put({
      key,
      body: payload,
      contentType: "text/plain",
      sizeBytes: payload.byteLength,
    });

    expect(await storage.exists(key)).toBe(true);
    const obj = await storage.get(key);
    expect(obj.sizeBytes).toBe(payload.byteLength);
    expect(await readStreamToString(obj.stream)).toBe("Hello persistent volume!");

    await storage.delete(key);
    expect(await storage.exists(key)).toBe(false);
    await expect(storage.get(key)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("supports streamed puts and enforces maximum byte limits", async () => {
    const oversized = Readable.from([Buffer.alloc(700, 65), Buffer.alloc(700, 66)]);
    await expect(
      storage.put({
        key: "ws-1/2026/12/too-large.bin",
        body: oversized,
        contentType: "application/octet-stream",
        sizeBytes: 512,
      }),
    ).rejects.toMatchObject({ code: "SIZE_LIMIT_EXCEEDED" });
    expect(await storage.exists("ws-1/2026/12/too-large.bin")).toBe(false);
  });

  it("blocks path traversal, null bytes, and absolute paths", () => {
    const maliciousKeys = [
      "../escape.txt",
      "ws-1/../../etc/passwd",
      "/etc/passwd",
      "\\windows\\system32\\cmd.exe",
      "C:\\secret.txt",
      "ws-1/bad\0key.txt",
      "",
    ];

    for (const key of maliciousKeys) {
      expect(() => resolveSafeStoragePath(tempDir, key)).toThrow(StorageError);
    }
  });

  it("verifies writable persistent storage health", async () => {
    const health = await storage.checkHealth();
    expect(health).toEqual({ status: "ok", provider: "local" });
  });

  it("checks storage health safely in production even when unrelated env vars are missing", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDbUrl = process.env.DATABASE_URL;
    const prevAuthSecret = process.env.AUTH_SECRET;
    const prevStoragePath = process.env.STORAGE_LOCAL_PATH;

    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.DATABASE_URL;
      delete process.env.AUTH_SECRET;
      process.env.STORAGE_LOCAL_PATH = tempDir;

      await expect(checkStorageHealth()).resolves.toEqual({ status: "ok", provider: "local" });

      // Pointing to a regular file instead of a directory must return unreachable, never throw
      const blockingFile = path.join(tempDir, "not-a-directory");
      await writeFile(blockingFile, "x", "utf8");
      await expect(checkStorageHealth(blockingFile)).resolves.toEqual({
        status: "unreachable",
        provider: "local",
      });
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
      if (prevAuthSecret === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = prevAuthSecret;
      if (prevStoragePath === undefined) delete process.env.STORAGE_LOCAL_PATH;
      else process.env.STORAGE_LOCAL_PATH = prevStoragePath;
    }
  });
});
