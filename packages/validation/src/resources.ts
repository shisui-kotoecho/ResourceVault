import { z } from "zod";
import {
  contentSchema,
  createStringListQuerySchema,
  descriptionSchema,
  metadataRecordSchema,
  optionalSafeHttpUrlSchema,
  optionalTrimmedQueryString,
  optionalUuidQuerySchema,
  resourceSortSchema,
  resourceTypeSlugSchema,
  resourceViewSchema,
  titleSchema,
  uuidSchema,
} from "./common";

const nullableDescriptionSchema = descriptionSchema
  .nullable()
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined;
    if (value === null || value.length === 0) return null;
    return value;
  });

const nullableContentSchema = contentSchema
  .nullable()
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined;
    if (value === null || value.trim().length === 0) return null;
    return value;
  });

export const createResourceSchema = z.object({
  title: titleSchema,
  url: optionalSafeHttpUrlSchema,
  description: nullableDescriptionSchema,
  content: nullableContentSchema,
  notes: nullableContentSchema,
  faviconUrl: optionalSafeHttpUrlSchema,
  resourceTypeId: uuidSchema.optional(),
  resourceTypeSlug: resourceTypeSlugSchema.optional(),
  collectionIds: z.array(uuidSchema).max(50).default([]),
  tagIds: z.array(uuidSchema).max(50).default([]),
  isFavorite: z.boolean().default(false),
  isArchived: z.boolean().default(false),
  metadata: metadataRecordSchema.default({}),
});

export const updateResourceSchema = z.object({
  expectedVersion: z.number().int().min(1, "expectedVersion must be a positive integer"),
  title: titleSchema.optional(),
  url: optionalSafeHttpUrlSchema,
  description: nullableDescriptionSchema,
  content: nullableContentSchema,
  notes: nullableContentSchema,
  faviconUrl: optionalSafeHttpUrlSchema,
  resourceTypeId: uuidSchema.optional(),
  resourceTypeSlug: resourceTypeSlugSchema.optional(),
  collectionIds: z.array(uuidSchema).max(50).optional(),
  tagIds: z.array(uuidSchema).max(50).optional(),
  isFavorite: z.boolean().optional(),
  metadata: metadataRecordSchema.optional(),
});

export const toggleFavoriteSchema = z
  .object({
    isFavorite: z.boolean().optional(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .default({});

export const toggleArchiveSchema = z
  .object({
    isArchived: z.boolean().optional(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .default({});

const resourceTypeFilterItemSchema = z.string().trim().min(1).max(80);

export const MAX_BULK_DELETE_IDS = 200;
export const MAX_BULK_DELETE_MATCHING = 500;

export const bulkDeleteModeSchema = z.enum(["trash", "permanent"]).default("trash");

export const bulkDeleteFilterSchema = z.object({
  q: optionalTrimmedQueryString(300),
  view: resourceViewSchema.default("all"),
  collectionId: optionalUuidQuerySchema,
  tagIds: createStringListQuerySchema(uuidSchema, 30),
  resourceTypes: createStringListQuerySchema(resourceTypeFilterItemSchema, 30),
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
});

export const bulkDeleteResourcesSchema = z.union([
  z.object({
    mode: bulkDeleteModeSchema,
    selectAllMatching: z.literal(false).optional(),
    ids: z
      .array(uuidSchema)
      .min(1, "Select at least one resource to delete.")
      .max(
        MAX_BULK_DELETE_IDS,
        `You can delete at most ${MAX_BULK_DELETE_IDS} resources per request.`,
      ),
  }),
  z.object({
    mode: bulkDeleteModeSchema,
    selectAllMatching: z.literal(true),
    filter: bulkDeleteFilterSchema
      .optional()
      .transform((value) => value ?? bulkDeleteFilterSchema.parse({})),
    excludedIds: z.array(uuidSchema).max(MAX_BULK_DELETE_IDS).default([]),
  }),
]);

export const resourceListQuerySchema = z.object({
  q: optionalTrimmedQueryString(300),
  view: resourceViewSchema.default("all"),
  collectionId: optionalUuidQuerySchema,
  tagIds: createStringListQuerySchema(uuidSchema, 30),
  resourceTypes: createStringListQuerySchema(resourceTypeFilterItemSchema, 30),
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
  sort: resourceSortSchema.default("date_desc"),
  cursor: optionalTrimmedQueryString(256),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});

export type CreateResourceInput = z.input<typeof createResourceSchema>;
export type ParsedCreateResourceInput = z.output<typeof createResourceSchema>;
export type UpdateResourceInput = z.input<typeof updateResourceSchema>;
export type ParsedUpdateResourceInput = z.output<typeof updateResourceSchema>;
export type ToggleFavoriteInput = z.input<typeof toggleFavoriteSchema>;
export type ToggleArchiveInput = z.input<typeof toggleArchiveSchema>;
export type ResourceListQueryInput = z.input<typeof resourceListQuerySchema>;
export type ResourceListQuery = z.output<typeof resourceListQuerySchema>;
export type BulkDeleteFilter = z.output<typeof bulkDeleteFilterSchema>;
export type BulkDeleteResourcesInput = z.input<typeof bulkDeleteResourcesSchema>;
export type ParsedBulkDeleteResourcesInput = z.output<typeof bulkDeleteResourcesSchema>;
