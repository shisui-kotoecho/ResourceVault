import { z } from "zod";
import { builtInAvatarIdSchema } from "./common";

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export const USERNAME_REGEX = /^[a-z0-9](?:[a-z0-9._-]{1,28}[a-z0-9])$/;

export const RESERVED_USERNAMES = new Set<string>([
  "admin",
  "administrator",
  "api",
  "auth",
  "login",
  "logout",
  "me",
  "null",
  "profile",
  "register",
  "root",
  "security",
  "settings",
  "signin",
  "signout",
  "signup",
  "support",
  "system",
  "undefined",
  "workspace",
  "workspaces",
]);

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function isEmailIdentifier(identifier: string): boolean {
  return identifier.includes("@");
}

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Username must be at least 3 characters")
  .max(30, "Username must be at most 30 characters")
  .refine(
    (value) => USERNAME_REGEX.test(value),
    "Username must start and end with a letter or number and contain only letters, numbers, '.', '_', or '-'",
  )
  .refine((value) => !value.includes(".."), "Username cannot contain consecutive dots")
  .refine((value) => !RESERVED_USERNAMES.has(value), "This username is reserved");

export const optionalUsernameSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const trimmed = value.trim().toLowerCase();
    return trimmed.length === 0 ? null : trimmed;
  })
  .pipe(z.union([usernameSchema, z.null()]).optional());

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Display name is required")
  .max(100, "Display name must be at most 100 characters")
  .refine((value) => !hasControlChars(value), "Display name must not contain control characters");

export const updateProfileSchema = z
  .object({
    name: displayNameSchema.optional(),
    username: optionalUsernameSchema,
    avatarPresetId: builtInAvatarIdSchema.nullable().optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.username !== undefined ||
      value.avatarPresetId !== undefined,
    "At least one profile field must be provided",
  );

export const signInIdentifierSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(1, "Please enter your email or username")
    .max(254, "Email or username is too long")
    .refine(
      (value) => !hasControlChars(value),
      "Email or username must not contain control characters",
    ),
  password: z
    .string()
    .min(1, "Please enter your password")
    .max(128, "Password must be at most 128 characters"),
  rememberMe: z.boolean().optional(),
});

export const changeEmailRequestSchema = z.object({
  newEmail: z
    .email("Please enter a valid email address")
    .trim()
    .toLowerCase()
    .max(254, "Email address is too long"),
});

export type UpdateProfileInput = z.input<typeof updateProfileSchema>;
export type ParsedUpdateProfileInput = z.output<typeof updateProfileSchema>;
export type SignInIdentifierInput = z.input<typeof signInIdentifierSchema>;
export type ParsedSignInIdentifierInput = z.output<typeof signInIdentifierSchema>;
export type ChangeEmailRequestInput = z.input<typeof changeEmailRequestSchema>;
export type ParsedChangeEmailRequestInput = z.output<typeof changeEmailRequestSchema>;
