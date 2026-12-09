import { z } from "zod";

const booleanQueryParam = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((value) => value === true || value === "true" || value === "1");

export const syncChangesQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  includeEntities: booleanQueryParam.default(true),
});

export type SyncChangesQueryInput = z.input<typeof syncChangesQuerySchema>;
export type SyncChangesQuery = z.output<typeof syncChangesQuerySchema>;
