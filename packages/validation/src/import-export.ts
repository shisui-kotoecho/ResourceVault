import { z } from "zod";
import {
  createStringListQuerySchema,
  duplicatePolicySchema,
  importExportFormatSchema,
  importFormatSchema,
  importModeSchema,
  optionalTrimmedQueryString,
  optionalUuidQuerySchema,
  resourceViewSchema,
  uuidSchema,
} from "./common";

const MAX_IMPORT_CONTENT_CHARS = 10_000_000;
const MAX_OBSIDIAN_FILES = 2_000;
const MAX_OBSIDIAN_SINGLE_FILE_CHARS = 512_000;

export const obsidianVaultFileSchema = z.object({
  path: z
    .string()
    .trim()
    .min(1, "File path is required")
    .max(500, "File path is too long")
    .refine(
      (value) =>
        !value.includes("\0") &&
        !value.startsWith("/") &&
        !value.startsWith("\\") &&
        !/^[a-zA-Z]:/.test(value) &&
        !value.split(/[\\/]/).includes(".."),
      "File path must be a safe relative path without traversal segments",
    ),
  content: z
    .string()
    .max(MAX_OBSIDIAN_SINGLE_FILE_CHARS, "Markdown file exceeds maximum allowed size"),
  lastModified: z.number().int().nonnegative().optional(),
});

export const obsidianImportOptionsSchema = z.object({
  preserveFoldersAsCollections: z.boolean().optional(),
  extractInlineTags: z.boolean().optional(),
  convertWikilinks: z.boolean().optional(),
});

const importPayloadBaseSchema = z.object({
  format: importFormatSchema,
  content: z
    .string()
    .max(MAX_IMPORT_CONTENT_CHARS, "Import content exceeds maximum allowed size")
    .optional(),
  filename: z.string().trim().max(255).optional(),
  files: z.array(obsidianVaultFileSchema).max(MAX_OBSIDIAN_FILES).optional(),
  options: obsidianImportOptionsSchema.optional(),
  duplicatePolicy: duplicatePolicySchema.default("skip"),
});

function validateImportPayloadContent(
  data: {
    readonly format: string;
    readonly content?: string;
    readonly files?: readonly unknown[];
  },
  ctx: z.RefinementCtx,
) {
  if (data.format === "obsidian") {
    const hasFiles = Array.isArray(data.files) && data.files.length > 0;
    const hasContent = typeof data.content === "string" && data.content.trim().length > 0;
    if (!hasFiles && !hasContent) {
      ctx.addIssue({
        code: "custom",
        path: ["files"],
        message: "Select at least one Markdown file or Obsidian vault folder to import",
      });
    }
    return;
  }

  if (data.format === "markdown") {
    const hasFiles = Array.isArray(data.files) && data.files.length > 0;
    const hasContent = typeof data.content === "string" && data.content.trim().length > 0;
    if (!hasFiles && !hasContent) {
      ctx.addIssue({
        code: "custom",
        path: ["content"],
        message: "Import content or Markdown file is required",
      });
    }
    return;
  }

  if (typeof data.content !== "string" || data.content.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["content"],
      message: "Import content is required",
    });
  }
}

export const importPayloadSchema = importPayloadBaseSchema.superRefine(
  validateImportPayloadContent,
);

export const importPreviewSchema = importPayloadSchema;
export const importExecuteSchema = importPayloadSchema;

export const importRequestSchema = importPayloadBaseSchema
  .extend({
    mode: importModeSchema.default("preview"),
  })
  .superRefine(validateImportPayloadContent);

export const exportQuerySchema = z.object({
  format: importExportFormatSchema.default("json"),
  view: resourceViewSchema.optional(),
  collectionId: optionalUuidQuerySchema,
  tagIds: createStringListQuerySchema(uuidSchema, 30),
  q: optionalTrimmedQueryString(300),
});

export type ImportPayloadInput = z.input<typeof importPayloadSchema>;
export type ParsedImportPayload = z.output<typeof importPayloadSchema>;
export type ImportPreviewInput = z.input<typeof importPreviewSchema>;
export type ImportExecuteInput = z.input<typeof importExecuteSchema>;
export type ImportRequestInput = z.input<typeof importRequestSchema>;
export type ParsedImportRequest = z.output<typeof importRequestSchema>;
export type ExportQueryInput = z.input<typeof exportQuerySchema>;
export type ParsedExportQuery = z.output<typeof exportQuerySchema>;
