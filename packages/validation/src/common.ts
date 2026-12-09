import {
  ALL_IMPORT_FORMATS,
  BUILT_IN_AVATAR_IDS,
  BUILT_IN_RESOURCE_TYPE_SLUGS,
  DUPLICATE_POLICIES,
  IMPORT_EXPORT_FORMATS,
  IMPORT_MODES,
  PERMISSION_SCOPES,
  RESOURCE_SORT_OPTIONS,
  RESOURCE_VIEWS,
  TAG_TONES,
  WORKSPACE_ROLES,
} from "@rv/types";
import { z } from "zod";

export const uuidSchema = z.uuid();

export const safeHttpUrlSchema = z
  .string()
  .trim()
  .min(1, "URL is required")
  .max(2048, "URL must be at most 2048 characters")
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "URL must be a valid http:// or https:// address");

export const optionalSafeHttpUrlSchema = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined;
    if (value === null || value.length === 0) return null;
    return value;
  })
  .pipe(safeHttpUrlSchema.nullable().optional());

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must contain lowercase letters, numbers, and hyphens");

export const resourceTypeSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(80)
  .regex(
    /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/,
    "Resource type slug must contain lowercase letters, numbers, hyphens, or underscores",
  );

export const titleSchema = z.string().trim().min(1, "Title is required").max(300);
export const descriptionSchema = z.string().trim().max(4000);
export const contentSchema = z.string().max(100_000, "Content must be at most 100,000 characters");

export const metadataRecordSchema = z
  .record(z.string().min(1).max(128), z.unknown())
  .refine((record) => Object.keys(record).length <= 64, "Metadata may contain at most 64 keys");

export const workspaceRoleSchema = z.enum(WORKSPACE_ROLES);
export const permissionScopeSchema = z.enum(PERMISSION_SCOPES);
export const builtInResourceTypeSlugSchema = z.enum(BUILT_IN_RESOURCE_TYPE_SLUGS);
export const tagToneSchema = z.enum(TAG_TONES);
export const resourceViewSchema = z.enum(RESOURCE_VIEWS);
export const resourceSortSchema = z.enum(RESOURCE_SORT_OPTIONS);
export const importExportFormatSchema = z.enum(IMPORT_EXPORT_FORMATS);
export const importFormatSchema = z.enum(ALL_IMPORT_FORMATS);
export const builtInAvatarIdSchema = z.enum(BUILT_IN_AVATAR_IDS);
export const duplicatePolicySchema = z.enum(DUPLICATE_POLICIES);
export const importModeSchema = z.enum(IMPORT_MODES);

export const optionalTrimmedQueryString = (maxLength = 300) =>
  z
    .string()
    .trim()
    .max(maxLength)
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined));

export const optionalUuidQuerySchema = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined))
  .pipe(uuidSchema.optional());

export function createStringListQuerySchema(itemSchema: z.ZodType<string, string>, maxItems = 30) {
  return z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((raw) => {
      if (raw === undefined) return [] as string[];
      const parts = Array.isArray(raw) ? raw.flatMap((entry) => entry.split(",")) : raw.split(",");
      const deduped = new Set<string>();
      for (const part of parts) {
        const trimmed = part.trim();
        if (trimmed.length > 0) {
          deduped.add(trimmed);
        }
      }
      return Array.from(deduped);
    })
    .pipe(z.array(itemSchema).max(maxItems));
}

export const paginationQuerySchema = z.object({
  cursor: optionalTrimmedQueryString(256),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;
