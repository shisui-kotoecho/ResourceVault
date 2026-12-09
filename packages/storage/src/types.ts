import type { Readable } from "node:stream";

export interface StoragePutInput {
  readonly key: string;
  readonly body: Readable | Buffer;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface StorageObject {
  readonly stream: Readable;
  readonly sizeBytes?: number;
}

/**
 * Storage abstraction implemented by LocalStorageProvider (default)
 * and optional future self-hosted S3-compatible adapters.
 */
export interface StorageProvider {
  readonly name: string;
  put(input: StoragePutInput): Promise<void>;
  get(key: string): Promise<StorageObject>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}
