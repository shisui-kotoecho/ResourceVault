import { z } from "zod";
import { slugSchema } from "./common";

export const createWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Workspace name is required")
    .max(100, "Workspace name must be at most 100 characters"),
  slug: slugSchema.optional(),
});

export type CreateWorkspaceInput = z.input<typeof createWorkspaceSchema>;
export type ParsedCreateWorkspaceInput = z.output<typeof createWorkspaceSchema>;
