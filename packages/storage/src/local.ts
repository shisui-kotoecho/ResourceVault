import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, constants, mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getServerEnv } from "@rv/config";
import type { StorageHealthState } from "@rv/types";
import type { StorageObject, StorageProvider, StoragePutInput } from "./types";

export class StorageError extends Error {
  readonly code: "INVALID_KEY" | "NOT_FOUND" | "SIZE_LIMIT_EXCEEDED" | "IO_ERROR";

  constructor(
    code: "INVALID_KEY" | "NOT_FOUND" | "SIZE_LIMIT_EXCEEDED" | "IO_ERROR",
    message: string,
  ) {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}

export interface LocalStorageOptions {
  readonly rootDir?: string;
  readonly maxFileBytes?: number;
}

/**
 * Resolves and validates a storage key against a canonical root directory.
 * Strictly blocks path traversal (`..`), null bytes, leading slashes, and drive letters.
 */
export function resolveSafeStoragePath(rootDir: string, rawKey: string): string {
  const key = rawKey.trim();
  if (!key || key.includes("\0") || key.startsWith("/") || key.startsWith("\\")) {
    throw new StorageError("INVALID_KEY", "Storage key is empty or contains illegal characters.");
  }
  if (/^[a-zA-Z]:/.test(key)) {
    throw new StorageError("INVALID_KEY", "Storage key must be a relative path.");
  }

  const segments = key.split(/[\\/]+/);
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new StorageError(
        "INVALID_KEY",
        "Storage key must not contain path traversal segments.",
      );
    }
  }

  const canonicalRoot = path.resolve(rootDir);
  const resolved = path.resolve(canonicalRoot, ...segments);
  const prefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : `${canonicalRoot}${path.sep}`;

  if (!resolved.startsWith(prefix)) {
    throw new StorageError("INVALID_KEY", "Resolved storage path escapes storage root.");
  }

  return resolved;
}

export class LocalStorageProvider implements StorageProvider {
  readonly name = "local" as const;
  readonly rootDir: string;
  private readonly maxFileBytes: number;

  constructor(options: LocalStorageOptions = {}) {
    const needsEnv = options.rootDir === undefined || options.maxFileBytes === undefined;
    const env = needsEnv ? getServerEnv() : null;
    this.rootDir = path.resolve(
      /*turbopackIgnore: true*/ options.rootDir ?? env?.STORAGE_LOCAL_PATH ?? "./.data/storage",
    );
    this.maxFileBytes = options.maxFileBytes ?? env?.UPLOAD_MAX_FILE_BYTES ?? 26_214_400;
  }

  async put(input: StoragePutInput): Promise<void> {
    if (input.sizeBytes < 0 || input.sizeBytes > this.maxFileBytes) {
      throw new StorageError(
        "SIZE_LIMIT_EXCEEDED",
        `File size ${input.sizeBytes} exceeds maximum allowed ${this.maxFileBytes} bytes.`,
      );
    }

    const targetPath = resolveSafeStoragePath(this.rootDir, input.key);
    const parentDir = path.dirname(targetPath);
    await mkdir(parentDir, { recursive: true });

    // Atomic write via temp sibling + rename so partial uploads never appear as committed files
    const tempPath = `${targetPath}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      if (Buffer.isBuffer(input.body)) {
        if (input.body.byteLength > this.maxFileBytes) {
          throw new StorageError("SIZE_LIMIT_EXCEEDED", "File payload exceeds byte limit.");
        }
        await writeFile(tempPath, input.body);
      } else {
        let writtenBytes = 0;
        const maxBytes = this.maxFileBytes;
        const source = input.body;
        const limitedStream = Readable.from(
          (async function* () {
            for await (const chunk of source) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
              writtenBytes += buf.byteLength;
              if (writtenBytes > maxBytes) {
                throw new StorageError("SIZE_LIMIT_EXCEEDED", "Stream exceeded maximum file size.");
              }
              yield buf;
            }
          })(),
        );
        await pipeline(limitedStream, createWriteStream(tempPath));
      }

      await rename(tempPath, targetPath);
    } catch (error) {
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }

  async get(key: string): Promise<StorageObject> {
    const targetPath = resolveSafeStoragePath(this.rootDir, key);
    try {
      const info = await stat(targetPath);
      if (!info.isFile()) {
        throw new StorageError("NOT_FOUND", "Stored object not found.");
      }
      return {
        stream: createReadStream(targetPath),
        sizeBytes: info.size,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new StorageError("NOT_FOUND", "Stored object not found.");
      }
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const targetPath = resolveSafeStoragePath(this.rootDir, key);
    try {
      await unlink(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return;
      }
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    const targetPath = resolveSafeStoragePath(this.rootDir, key);
    try {
      const info = await stat(targetPath);
      return info.isFile();
    } catch {
      return false;
    }
  }

  async checkHealth(): Promise<{ status: StorageHealthState; provider: string }> {
    try {
      await mkdir(this.rootDir, { recursive: true });
      await access(this.rootDir, constants.R_OK | constants.W_OK);
      const probePath = path.join(
        this.rootDir,
        `.rv-health-${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
      );
      await writeFile(probePath, "ok", "utf8");
      await unlink(probePath);
      return { status: "ok", provider: this.name };
    } catch {
      return { status: "unreachable", provider: this.name };
    }
  }
}

export async function checkStorageHealth(
  rootDir?: string,
): Promise<{ status: StorageHealthState; provider: string }> {
  try {
    const targetDir = rootDir ?? (process.env.STORAGE_LOCAL_PATH?.trim() || "./.data/storage");
    const provider = new LocalStorageProvider({
      rootDir: targetDir,
      maxFileBytes: 26_214_400,
    });
    return await provider.checkHealth();
  } catch {
    return { status: "unreachable", provider: "local" };
  }
}
