import { defaultSchema } from "rehype-sanitize";

/**
 * Strictly matched pattern for authenticated, same-origin ResourceVault
 * workspace attachment download URLs (optionally `?inline=1` for images).
 */
const SAFE_WORKSPACE_ATTACHMENT_URL_RE =
  /^\/api\/v1\/workspaces\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/download(?:\?inline=1)?$/i;

/**
 * Strict rehype-sanitize schema permitting safe prose/GFM formatting only,
 * stripping raw HTML/scripts/iframes/SVG/event handlers and restricting links
 * strictly to http://, https://, mailto:, and same-origin workspace attachments.
 */
export const SAFE_MARKDOWN_SCHEMA = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "mailto"],
    src: ["https"],
  },
  tagNames: (defaultSchema.tagNames ?? []).filter(
    (tag) =>
      tag !== "script" &&
      tag !== "iframe" &&
      tag !== "object" &&
      tag !== "embed" &&
      tag !== "form" &&
      tag !== "input" &&
      tag !== "style" &&
      tag !== "svg",
  ),
};

export function isSafeWorkspaceAttachmentUrl(url: string): boolean {
  return SAFE_WORKSPACE_ATTACHMENT_URL_RE.test(url.trim());
}

export function transformSafeMarkdownUrl(url: string): string {
  const trimmed = url.trim();
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("mailto:") ||
    isSafeWorkspaceAttachmentUrl(trimmed)
  ) {
    return trimmed;
  }
  return "";
}
