export {
  checkStorageHealth,
  LocalStorageProvider,
  resolveSafeStoragePath,
  StorageError,
  type LocalStorageOptions,
} from "./local";
export {
  buildAttachmentDownloadHeaders,
  buildAvatarResponseHeaders,
  inspectAvatarImageMagicBytes,
  inspectFileMagicBytes,
  sanitizeAttachmentFilename,
  type AvatarImageInspectionResult,
  type MagicByteInspectionResult,
} from "./magic-bytes";
export type { StorageObject, StorageProvider, StoragePutInput } from "./types";
