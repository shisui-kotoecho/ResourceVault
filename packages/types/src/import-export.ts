import type { ResourceView } from "./domain";

export const IMPORT_EXPORT_FORMATS = ["json", "html", "csv"] as const;
export type ImportExportFormat = (typeof IMPORT_EXPORT_FORMATS)[number];

export const IMPORT_ONLY_FORMATS = ["markdown", "obsidian"] as const;
export type ImportOnlyFormat = (typeof IMPORT_ONLY_FORMATS)[number];

export const ALL_IMPORT_FORMATS = [...IMPORT_EXPORT_FORMATS, ...IMPORT_ONLY_FORMATS] as const;
export type ImportFormat = (typeof ALL_IMPORT_FORMATS)[number];

export const DUPLICATE_POLICIES = ["skip", "update", "create_duplicate"] as const;
export type DuplicatePolicy = (typeof DUPLICATE_POLICIES)[number];

export const IMPORT_MODES = ["preview", "execute"] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

export interface ObsidianVaultFileInputDto {
  readonly path: string;
  readonly content: string;
  readonly lastModified?: number;
}

export interface ObsidianImportOptionsDto {
  readonly preserveFoldersAsCollections?: boolean;
  readonly extractInlineTags?: boolean;
  readonly convertWikilinks?: boolean;
}

export interface ImportPayloadDto {
  readonly format: ImportFormat;
  readonly content?: string;
  readonly filename?: string;
  readonly files?: readonly ObsidianVaultFileInputDto[];
  readonly options?: ObsidianImportOptionsDto;
  readonly duplicatePolicy: DuplicatePolicy;
}

export interface ImportRequestDto extends ImportPayloadDto {
  readonly mode: ImportMode;
}

export interface ImportPreviewItemDto {
  readonly index: number;
  readonly title: string;
  readonly url: string | null;
  readonly resourceTypeSlug: string;
  readonly collections: readonly string[];
  readonly tags: readonly string[];
  readonly isDuplicate: boolean;
  readonly action: "create" | "update" | "skip" | "create_duplicate";
  readonly sourcePath?: string | null;
  readonly wikilinksCount?: number;
  readonly attachmentsCount?: number;
}

export interface ImportErrorItemDto {
  readonly index: number;
  readonly message: string;
  readonly rawTitle?: string;
  readonly rawUrl?: string;
}

export interface ImportPreviewResultDto {
  readonly format: ImportFormat;
  readonly duplicatePolicy: DuplicatePolicy;
  readonly total: number;
  readonly valid: number;
  readonly invalid: number;
  readonly duplicates: number;
  readonly newCollections: readonly string[];
  readonly newTags: readonly string[];
  readonly sampleItems: readonly ImportPreviewItemDto[];
  readonly errors: readonly ImportErrorItemDto[];
  readonly selectedFilesCount?: number;
  readonly detectedMarkdownCount?: number;
  readonly detectedAttachmentCount?: number;
  readonly folderStructure?: readonly string[];
  readonly resolvedLinksCount?: number;
  readonly unresolvedLinksCount?: number;
  readonly warnings?: readonly string[];
}

export interface ImportExecuteResultDto {
  readonly format: ImportFormat;
  readonly duplicatePolicy: DuplicatePolicy;
  readonly total: number;
  readonly created: number;
  readonly updated: number;
  readonly skipped: number;
  readonly failed: number;
  readonly collectionsCreated: number;
  readonly tagsCreated: number;
  readonly errors: readonly ImportErrorItemDto[];
  readonly attachmentsImported?: number;
  readonly attachmentsDeduplicated?: number;
  readonly linksResolved?: number;
  readonly unresolvedLinks?: number;
  readonly warnings?: readonly string[];
}

export interface ExportWorkspaceOptionsDto {
  readonly format: ImportExportFormat;
  readonly view?: ResourceView;
  readonly collectionId?: string;
  readonly tagIds?: readonly string[];
  readonly q?: string;
}

export interface ExportWorkspaceResultDto {
  readonly filename: string;
  readonly contentType: string;
  readonly content: string;
  readonly resourceCount: number;
}
