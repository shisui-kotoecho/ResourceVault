import { z } from "zod";
import { slugSchema, uuidSchema } from "./common";

const collectionNameSchema = z
  .string()
  .trim()
  .min(1, "Collection name is required")
  .max(120, "Collection name must be at most 120 characters");

const collectionDescriptionSchema = z
  .string()
  .trim()
  .max(1000, "Description must be at most 1000 characters")
  .nullable()
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined;
    if (value === null || value.length === 0) return null;
    return value;
  });

const collectionIconSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[A-Za-z0-9_-]+$/, "Icon must be a valid icon identifier");

const collectionColorSchema = z.string().trim().min(1).max(40);

export const createCollectionSchema = z.object({
  name: collectionNameSchema,
  slug: slugSchema.optional(),
  description: collectionDescriptionSchema,
  parentId: uuidSchema.nullable().optional(),
  icon: collectionIconSchema.default("Folder"),
  color: collectionColorSchema.default("neutral"),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});

export const updateCollectionSchema = z.object({
  name: collectionNameSchema.optional(),
  slug: slugSchema.optional(),
  description: collectionDescriptionSchema,
  parentId: uuidSchema.nullable().optional(),
  icon: collectionIconSchema.optional(),
  color: collectionColorSchema.optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

export type CreateCollectionInput = z.input<typeof createCollectionSchema>;
export type ParsedCreateCollectionInput = z.output<typeof createCollectionSchema>;
export type UpdateCollectionInput = z.input<typeof updateCollectionSchema>;
export type ParsedUpdateCollectionInput = z.output<typeof updateCollectionSchema>;
