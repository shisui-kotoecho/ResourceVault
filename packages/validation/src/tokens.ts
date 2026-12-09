import { API_TOKEN_CHANNEL_HINTS } from "@rv/types";
import { z } from "zod";
import { permissionScopeSchema } from "./common";

export const apiTokenChannelHintSchema = z.enum(API_TOKEN_CHANNEL_HINTS);

export const createApiTokenSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Token name is required")
    .max(80, "Token name must be at most 80 characters"),
  scopes: z
    .array(permissionScopeSchema)
    .min(1, "At least one permission scope is required")
    .max(32, "Too many permission scopes")
    .transform((scopes) => Array.from(new Set(scopes))),
  channelHint: apiTokenChannelHintSchema.default("mcp"),
  expiresInDays: z
    .number()
    .int("expiresInDays must be an integer")
    .min(1, "expiresInDays must be at least 1 day")
    .max(365, "expiresInDays must be at most 365 days")
    .nullable()
    .optional(),
});

export type CreateApiTokenRequestInput = z.input<typeof createApiTokenSchema>;
export type CreateApiTokenRequest = z.output<typeof createApiTokenSchema>;
