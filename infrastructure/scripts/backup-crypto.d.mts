export declare const KEY_PREFIX: "RVBK1:";
export declare const FORMAT_MAGIC: Buffer;
export declare const SALT_BYTES: number;
export declare const HEADER_BYTES: number;
export declare const DEFAULT_CHUNK_BYTES: number;
export declare const IV_BYTES: number;
export declare const TAG_BYTES: number;
export declare const CHUNK_META_BYTES: number;

export declare function generateBackupKeyString(): string;
export declare function parseBackupKeyString(raw: unknown): Buffer;
export declare function readBackupKeyFile(keyFilePath: string): Buffer;
export declare function writeBackupKeyFile(
  keyFilePath: string,
  options?: { overwrite?: boolean },
): string;
export declare function assertKeyOutsideDirectory(keyFilePath: string, backupDirPath: string): void;

export interface EncryptFileOptions {
  inputPath: string;
  outputPath: string;
  keyBytes: Buffer;
  label?: string;
  chunkBytes?: number;
  overwrite?: boolean;
}

export interface DecryptFileOptions {
  inputPath: string;
  outputPath?: string | null;
  keyBytes: Buffer;
  label?: string;
  overwrite?: boolean;
}

export interface BackupCryptoResult {
  chunks: number;
  plaintextBytes: number;
}

export declare function encryptFile(options: EncryptFileOptions): BackupCryptoResult;
export declare function decryptFile(options: DecryptFileOptions): BackupCryptoResult;
