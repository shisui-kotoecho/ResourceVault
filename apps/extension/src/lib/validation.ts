import { TAG_TONES, type TagTone } from "@rv/types";
import type { CreateTagInput } from "@rv/validation";

const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 300;
const MAX_TAG_NAME_LENGTH = 60;

const VALID_TAG_TONES = new Set<string>(TAG_TONES);

export type ValidationOutcome<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly message: string };

/**
 * Lightweight pure-TS URL pre-validator matching `@rv/validation`'s `safeHttpUrlSchema`
 * without pulling runtime Zod locales or dynamic `new Function` evaluators into MV3 bundles.
 * Server `/api/v1/*` remains the canonical `@rv/validation` Zod gate.
 */
export function validateSafeHttpUrl(raw: unknown): ValidationOutcome<string> {
  if (typeof raw !== "string") {
    return { ok: false, message: "URL is required" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "URL is required" };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, message: `URL must be at most ${MAX_URL_LENGTH} characters` };
  }
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.hostname.trim().length === 0
    ) {
      return { ok: false, message: "URL must be a valid http:// or https:// address" };
    }
    return { ok: true, data: trimmed };
  } catch {
    return { ok: false, message: "URL must be a valid http:// or https:// address" };
  }
}

/**
 * Lightweight pure-TS resource title pre-validator matching `@rv/validation`'s `titleSchema`.
 */
export function validateResourceTitle(raw: unknown): ValidationOutcome<string> {
  if (typeof raw !== "string") {
    return { ok: false, message: "Title is required" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Title is required" };
  }
  if (trimmed.length > MAX_TITLE_LENGTH) {
    return { ok: false, message: `Title must be at most ${MAX_TITLE_LENGTH} characters` };
  }
  return { ok: true, data: trimmed };
}

/**
 * Lightweight pure-TS tag creation pre-validator matching `@rv/validation`'s `createTagSchema`.
 */
export function validateCreateTagInput(
  input: CreateTagInput,
): ValidationOutcome<{ readonly name: string; readonly color: TagTone }> {
  if (!input || typeof input !== "object") {
    return { ok: false, message: "Tag name is required" };
  }
  if (typeof input.name !== "string") {
    return { ok: false, message: "Tag name is required" };
  }
  const name = input.name.trim();
  if (name.length === 0) {
    return { ok: false, message: "Tag name is required" };
  }
  if (name.length > MAX_TAG_NAME_LENGTH) {
    return { ok: false, message: `Tag name must be at most ${MAX_TAG_NAME_LENGTH} characters` };
  }

  const rawColor = input.color ?? "neutral";
  if (typeof rawColor !== "string" || !VALID_TAG_TONES.has(rawColor)) {
    return { ok: false, message: "Invalid tag tone." };
  }

  return {
    ok: true,
    data: {
      name,
      color: rawColor as TagTone,
    },
  };
}
