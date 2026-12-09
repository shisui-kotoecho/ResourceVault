import { z } from "zod";
import { tagToneSchema } from "./common";

const tagNameSchema = z
  .string()
  .trim()
  .min(1, "Tag name is required")
  .max(60, "Tag name must be at most 60 characters");

export const createTagSchema = z.object({
  name: tagNameSchema,
  color: tagToneSchema.default("neutral"),
});

export const updateTagSchema = z.object({
  name: tagNameSchema.optional(),
  color: tagToneSchema.optional(),
});

export type CreateTagInput = z.input<typeof createTagSchema>;
export type ParsedCreateTagInput = z.output<typeof createTagSchema>;
export type UpdateTagInput = z.input<typeof updateTagSchema>;
export type ParsedUpdateTagInput = z.output<typeof updateTagSchema>;
