import type {
  DuplicatePolicy,
  ImportErrorItemDto,
  ImportExportFormat,
  ImportFormat,
} from "@rv/types";

export const RESOURCEVAULT_EXPORT_SCHEMA_VERSION = 1 as const;

export type { DuplicatePolicy, ImportErrorItemDto, ImportExportFormat };

export const MAX_URL_LENGTH = 2048;
export const MAX_TITLE_LENGTH = 300;
export const MAX_DESCRIPTION_LENGTH = 4000;
export const MAX_CONTENT_LENGTH = 200_000;

export interface SanitizedUrlSuccess {
  readonly ok: true;
  readonly url: string;
  readonly normalizedUrl: string;
  readonly domain: string;
}

export interface SanitizedUrlFailure {
  readonly ok: false;
  readonly reason: string;
}

export type SanitizedUrlResult = SanitizedUrlSuccess | SanitizedUrlFailure;

export interface ParsedImportCollection {
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  readonly icon: string | null;
  readonly color: string | null;
  readonly parentSlug: string | null;
  readonly sortOrder: number | null;
}

export interface ParsedImportTag {
  readonly name: string;
  readonly slug: string;
  readonly color: string | null;
}

export interface ParsedImportItem {
  readonly index: number;
  readonly title: string;
  readonly url: string | null;
  readonly normalizedUrl: string | null;
  readonly domain: string | null;
  readonly description: string | null;
  readonly content: string | null;
  readonly resourceType: string;
  readonly hasExplicitResourceType: boolean;
  readonly faviconUrl: string | null;
  readonly collections: readonly string[];
  readonly tags: readonly string[];
  readonly isFavorite: boolean;
  readonly hasExplicitFavorite: boolean;
  readonly isArchived: boolean;
  readonly hasExplicitArchived: boolean;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export type ImportParseError = ImportErrorItemDto;

export interface ParsedImportResult {
  readonly format: ImportFormat;
  readonly total: number;
  readonly items: readonly ParsedImportItem[];
  readonly collections: readonly ParsedImportCollection[];
  readonly tags: readonly ParsedImportTag[];
  readonly errors: readonly ImportParseError[];
}

export interface ResourceVaultExportCollection {
  readonly id?: string;
  readonly name: string;
  readonly slug?: string;
  readonly description?: string | null;
  readonly icon?: string;
  readonly color?: string;
  readonly parentSlug?: string | null;
  readonly sortOrder?: number;
}

export interface ResourceVaultExportTag {
  readonly id?: string;
  readonly name: string;
  readonly slug?: string;
  readonly color?: string;
}

export interface ResourceVaultExportResource {
  readonly id?: string;
  readonly title: string;
  readonly url?: string | null;
  readonly description?: string | null;
  readonly content?: string | null;
  readonly resourceType?: string;
  readonly faviconUrl?: string | null;
  readonly isFavorite?: boolean;
  readonly isArchived?: boolean;
  readonly isTrashed?: boolean;
  readonly collections?: readonly string[];
  readonly tags?: readonly string[];
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface ResourceVaultExportDocument {
  readonly schemaVersion: typeof RESOURCEVAULT_EXPORT_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly source: "resourcevault";
  readonly workspace?: {
    readonly id?: string;
    readonly name?: string;
    readonly slug?: string;
  };
  readonly collections: readonly ResourceVaultExportCollection[];
  readonly tags: readonly ResourceVaultExportTag[];
  readonly resources: readonly ResourceVaultExportResource[];
}

export interface ExportableResourceItem {
  readonly id?: string;
  readonly title: string;
  readonly url: string | null;
  readonly description: string | null;
  readonly content: string | null;
  readonly resourceType: string;
  readonly faviconUrl: string | null;
  readonly isFavorite: boolean;
  readonly isArchived: boolean;
  readonly isTrashed?: boolean;
  readonly collections: readonly string[];
  readonly htmlCollectionPaths?: readonly string[];
  readonly tags: readonly string[];
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

const TRACKING_QUERY_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
]);

const FORBIDDEN_METADATA_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const CSV_FORMULA_TRIGGER_REGEX = /^[\s\t\r]*[=+\-@]|^[\t\r]/;

export const CSV_EXPORT_HEADERS = [
  "title",
  "url",
  "description",
  "resourceType",
  "collections",
  "tags",
  "isFavorite",
  "isArchived",
] as const;

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Deterministically converts a display name into a lowercase URL-safe slug.
 * Falls back to a stable hash-based slug for non-Latin names so DB unique/slug rules always pass.
 */
export function slugifyName(name: string): string {
  const normalized = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);

  if (normalized.length > 0) {
    return normalized;
  }

  return `item-${fnv1aHex(name.trim().toLowerCase())}`;
}

export function normalizeResourceTypeSlug(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  return normalized.length > 0 ? normalized : null;
}

/**
 * Extracts a clean display domain from a validated http/https URL.
 */
export function extractDomainFromUrl(parsed: URL): string {
  const host = parsed.hostname.toLowerCase();
  if (host.startsWith("www.") && host.split(".").length > 2) {
    return host.slice(4);
  }
  return host;
}

/**
 * Strictly validates and sanitizes a URL, rejecting non-http/https schemes
 * (e.g. javascript:, data:, file:, vbscript:, blob:, ftp:, mailto:),
 * control characters, oversized URLs, and malformed addresses.
 */
export function sanitizeHttpUrl(rawUrl: string): SanitizedUrlResult {
  if (typeof rawUrl !== "string") {
    return { ok: false, reason: "URL must be a string." };
  }

  if (hasControlCharacters(rawUrl)) {
    return { ok: false, reason: "URL contains illegal control characters." };
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "URL is empty." };
  }

  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, reason: `URL exceeds maximum length of ${MAX_URL_LENGTH} characters.` };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "URL is malformed." };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return {
      ok: false,
      reason: `Rejected unsafe URL scheme '${protocol}'. Only http:// and https:// URLs are allowed.`,
    };
  }

  if (!parsed.hostname || parsed.hostname.trim().length === 0) {
    return { ok: false, reason: "URL is missing a valid hostname." };
  }

  const normalizedUrl = buildNormalizedUrl(parsed);
  const domain = extractDomainFromUrl(parsed);

  return {
    ok: true,
    url: trimmed,
    normalizedUrl,
    domain,
  };
}

function buildNormalizedUrl(source: URL): string {
  const normalized = new URL(source.toString());
  normalized.protocol = normalized.protocol.toLowerCase();
  normalized.hostname = normalized.hostname.toLowerCase();
  normalized.hash = "";

  if (
    (normalized.protocol === "http:" && normalized.port === "80") ||
    (normalized.protocol === "https:" && normalized.port === "443")
  ) {
    normalized.port = "";
  }

  // Remove common tracking parameters and sort remaining query parameters deterministically
  const keptEntries: [string, string][] = [];
  for (const [key, value] of normalized.searchParams.entries()) {
    if (!TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
      keptEntries.push([key, value]);
    }
  }
  keptEntries.sort(([aKey, aVal], [bKey, bVal]) => {
    if (aKey < bKey) return -1;
    if (aKey > bKey) return 1;
    if (aVal < bVal) return -1;
    if (aVal > bVal) return 1;
    return 0;
  });

  normalized.search = "";
  for (const [key, value] of keptEntries) {
    normalized.searchParams.append(key, value);
  }

  let pathname = normalized.pathname;
  if (pathname.length > 1) {
    pathname = pathname.replace(/\/+$/, "");
    if (pathname.length === 0) {
      pathname = "/";
    }
  }

  const domain = extractDomainFromUrl(normalized);
  const portPart = normalized.port ? `:${normalized.port}` : "";
  const searchPart = normalized.search;
  const pathPart = pathname === "/" ? "" : pathname;

  return `${normalized.protocol}//${domain}${portPart}${pathPart}${searchPart}`;
}

/**
 * Normalizes a valid http/https URL for duplicate detection, returning null if the URL is invalid/unsafe.
 */
export function normalizeUrlForDeduplication(rawUrl: string): string | null {
  const result = sanitizeHttpUrl(rawUrl);
  return result.ok ? result.normalizedUrl : null;
}

function sanitizePlainObject(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 8 || typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_METADATA_KEYS.has(key)) {
      continue;
    }
    output[key] = sanitizeJsonValue(entry, depth + 1);
  }
  return output;
}

function sanitizeJsonValue(value: unknown, depth: number): unknown {
  if (depth > 8) {
    return null;
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 200).map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === "object") {
    return sanitizePlainObject(value, depth);
  }
  return null;
}

function parseOptionalIsoDate(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }
  const timestamp = Date.parse(raw);
  if (Number.isNaN(timestamp)) {
    return null;
  }
  return new Date(timestamp).toISOString();
}

function parseUnixTimestampToIso(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d{1,16}$/.test(trimmed)) {
    return null;
  }
  const numeric = Number(trimmed);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    return null;
  }
  // Netscape Bookmark HTML uses Unix seconds, though some tools emit milliseconds
  const ms = numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function dedupeTrimmedStrings(values: readonly string[], maxItemLength = 120): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const cleaned = raw.trim().replace(/\s+/g, " ").slice(0, maxItemLength);
    if (cleaned.length === 0) {
      continue;
    }
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(cleaned);
    }
  }
  return result;
}

function truncateText(value: string | null | undefined, maxLength: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

// ============================================================================
// HTML Entity Utilities & Netscape Bookmark HTML Parser / Serializer
// ============================================================================

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    const named = NAMED_HTML_ENTITIES[entity.toLowerCase()];
    return named ?? match;
  });
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface HtmlToken {
  readonly type: "start" | "end" | "text";
  readonly tagName?: string;
  readonly attrs?: ReadonlyMap<string, string>;
  readonly text?: string;
}

function parseTagAttributes(attrSource: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let i = 0;
  const len = attrSource.length;

  while (i < len) {
    while (i < len && /[\s/]/.test(attrSource[i] ?? "")) {
      i += 1;
    }
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrSource[i] ?? "")) {
      i += 1;
    }
    const name = attrSource.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }

    while (i < len && /\s/.test(attrSource[i] ?? "")) {
      i += 1;
    }

    let value = "";
    if (i < len && attrSource[i] === "=") {
      i += 1;
      while (i < len && /\s/.test(attrSource[i] ?? "")) {
        i += 1;
      }
      if (i < len && (attrSource[i] === '"' || attrSource[i] === "'")) {
        const quote = attrSource[i];
        i += 1;
        const valStart = i;
        while (i < len && attrSource[i] !== quote) {
          i += 1;
        }
        value = decodeHtmlEntities(attrSource.slice(valStart, i));
        if (i < len && attrSource[i] === quote) {
          i += 1;
        }
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(attrSource[i] ?? "")) {
          i += 1;
        }
        value = decodeHtmlEntities(attrSource.slice(valStart, i));
      }
    }

    attrs.set(name, value);
  }

  return attrs;
}

function tokenizeHtml(html: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      const trailing = html.slice(i);
      if (trailing.length > 0) {
        tokens.push({ type: "text", text: trailing });
      }
      break;
    }

    if (lt > i) {
      tokens.push({ type: "text", text: html.slice(i, lt) });
    }

    // HTML comment: <!-- ... -->
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // DOCTYPE or processing instruction: <! ... > or <? ... >
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const gt = html.indexOf(">", lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Scan tag respecting quoted attribute values
    let pos = lt + 1;
    let quote: string | null = null;
    while (pos < len) {
      const ch = html[pos] ?? "";
      if (quote) {
        if (ch === quote) {
          quote = null;
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      pos += 1;
    }

    if (pos >= len) {
      // Unterminated tag — treat remaining text literally
      tokens.push({ type: "text", text: html.slice(lt) });
      break;
    }

    const rawTag = html.slice(lt + 1, pos).trim();
    i = pos + 1;

    if (rawTag.length === 0) {
      continue;
    }

    if (rawTag.startsWith("/")) {
      const nameMatch = /^\/\s*([a-zA-Z0-9:-]+)/.exec(rawTag);
      const tagName = nameMatch?.[1]?.toLowerCase();
      if (tagName) {
        tokens.push({ type: "end", tagName });
      }
      continue;
    }

    const nameMatch = /^([a-zA-Z0-9:-]+)([\s\S]*)$/.exec(rawTag);
    if (!nameMatch) {
      continue;
    }

    const tagName = (nameMatch[1] ?? "").toLowerCase();
    const attrSource = nameMatch[2] ?? "";

    // Skip raw <script> and <style> blocks entirely
    if (tagName === "script" || tagName === "style") {
      const closePattern = new RegExp(`</${tagName}\\s*>`, "i");
      const rest = html.slice(i);
      const closeMatch = closePattern.exec(rest);
      i = closeMatch ? i + closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    tokens.push({
      type: "start",
      tagName,
      attrs: parseTagAttributes(attrSource),
    });
  }

  return tokens;
}

/**
 * Parses a Netscape Bookmark HTML document (Chrome, Firefox, Safari, Edge, Raindrop).
 * Preserves nested folder hierarchy as collection names ("Parent / Child"),
 * titles, hrefs, add_date timestamps, tags, and <DD> descriptions.
 * Rejects non-http/https URLs (javascript:, data:, file:, vbscript:, etc.) per item.
 */
export function parseNetscapeHtml(htmlContent: string): ParsedImportResult {
  const tokens = tokenizeHtml(htmlContent);
  const items: ParsedImportItem[] = [];
  const errors: ImportParseError[] = [];
  const discoveredCollections = new Map<string, ParsedImportCollection>();
  const discoveredTags = new Map<string, ParsedImportTag>();

  const folderStack: string[] = [];
  const dlPushedFolderStack: boolean[] = [];

  let pendingFolderName: string | null = null;
  let lastTargetKind: "bookmark" | "folder" | null = null;
  let lastBookmarkIndex: number | null = null;
  let entryCounter = 0;

  let t = 0;
  while (t < tokens.length) {
    const token = tokens[t];
    if (!token) {
      t += 1;
      continue;
    }

    if (token.type === "start" && token.tagName === "dl") {
      if (pendingFolderName) {
        folderStack.push(pendingFolderName);
        dlPushedFolderStack.push(true);
        pendingFolderName = null;
      } else {
        dlPushedFolderStack.push(false);
      }
      lastTargetKind = null;
      lastBookmarkIndex = null;
      t += 1;
      continue;
    }

    if (token.type === "end" && token.tagName === "dl") {
      const didPush = dlPushedFolderStack.pop();
      if (didPush) {
        folderStack.pop();
      }
      pendingFolderName = null;
      lastTargetKind = null;
      lastBookmarkIndex = null;
      t += 1;
      continue;
    }

    if (token.type === "start" && token.tagName === "h3") {
      const textParts: string[] = [];
      t += 1;
      while (t < tokens.length) {
        const inner = tokens[t];
        if (!inner) {
          t += 1;
          continue;
        }
        if (inner.type === "end" && inner.tagName === "h3") {
          t += 1;
          break;
        }
        if (
          inner.type === "start" &&
          (inner.tagName === "dl" ||
            inner.tagName === "dt" ||
            inner.tagName === "a" ||
            inner.tagName === "h3")
        ) {
          break;
        }
        if (inner.type === "text" && inner.text) {
          textParts.push(inner.text);
        }
        t += 1;
      }
      const folderName = decodeHtmlEntities(textParts.join(""))
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 120);
      pendingFolderName = folderName.length > 0 ? folderName : null;
      lastTargetKind = "folder";
      lastBookmarkIndex = null;
      continue;
    }

    if (token.type === "start" && token.tagName === "a") {
      // A bookmark before any <DL> clears an orphaned pending folder name
      pendingFolderName = null;
      const attrs = token.attrs ?? new Map<string, string>();
      const rawHref = attrs.get("href") ?? "";
      const rawAddDate = attrs.get("add_date");
      const rawLastModified = attrs.get("last_modified");
      const rawTags = attrs.get("tags") ?? "";
      const rawIconUri = attrs.get("icon_uri");

      const textParts: string[] = [];
      t += 1;
      while (t < tokens.length) {
        const inner = tokens[t];
        if (!inner) {
          t += 1;
          continue;
        }
        if (inner.type === "end" && inner.tagName === "a") {
          t += 1;
          break;
        }
        if (
          inner.type === "start" &&
          (inner.tagName === "dt" ||
            inner.tagName === "dl" ||
            inner.tagName === "dd" ||
            inner.tagName === "a")
        ) {
          break;
        }
        if (inner.type === "text" && inner.text) {
          textParts.push(inner.text);
        }
        t += 1;
      }

      const currentIndex = entryCounter;
      entryCounter += 1;

      const decodedTitle = decodeHtmlEntities(textParts.join(""))
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, MAX_TITLE_LENGTH);

      const urlCheck = sanitizeHttpUrl(rawHref);
      if (!urlCheck.ok) {
        errors.push({
          index: currentIndex,
          ...(decodedTitle ? { rawTitle: decodedTitle } : {}),
          ...(rawHref ? { rawUrl: rawHref.slice(0, 200) } : {}),
          message: urlCheck.reason,
        });
        lastTargetKind = null;
        lastBookmarkIndex = null;
        continue;
      }

      const title = decodedTitle.length > 0 ? decodedTitle : urlCheck.domain;
      const folderPath = folderStack.length > 0 ? folderStack.join(" / ") : null;
      const itemCollections = folderPath ? [folderPath] : [];
      if (folderPath) {
        const colSlug = slugifyName(folderPath);
        if (!discoveredCollections.has(colSlug)) {
          discoveredCollections.set(colSlug, {
            name: folderPath,
            slug: colSlug,
            description: null,
            icon: null,
            color: null,
            parentSlug: null,
            sortOrder: null,
          });
        }
      }
      const itemTags = dedupeTrimmedStrings(rawTags.split(","), 80);

      for (const tagName of itemTags) {
        const tagSlug = slugifyName(tagName);
        if (!discoveredTags.has(tagSlug)) {
          discoveredTags.set(tagSlug, { name: tagName, slug: tagSlug, color: null });
        }
      }

      let faviconUrl: string | null = null;
      if (rawIconUri) {
        const iconCheck = sanitizeHttpUrl(rawIconUri);
        if (iconCheck.ok) {
          faviconUrl = iconCheck.url;
        }
      }

      const createdAt = parseUnixTimestampToIso(rawAddDate);
      const updatedAt = parseUnixTimestampToIso(rawLastModified);

      items.push({
        index: currentIndex,
        title,
        url: urlCheck.url,
        normalizedUrl: urlCheck.normalizedUrl,
        domain: urlCheck.domain,
        description: null,
        content: null,
        resourceType: "bookmark",
        hasExplicitResourceType: false,
        faviconUrl,
        collections: itemCollections,
        tags: itemTags,
        isFavorite: false,
        hasExplicitFavorite: false,
        isArchived: false,
        hasExplicitArchived: false,
        metadata: {},
        createdAt,
        updatedAt,
      });

      lastTargetKind = "bookmark";
      lastBookmarkIndex = items.length - 1;
      continue;
    }

    if (token.type === "start" && token.tagName === "dd") {
      const descParts: string[] = [];
      t += 1;
      while (t < tokens.length) {
        const inner = tokens[t];
        if (!inner) {
          t += 1;
          continue;
        }
        if (inner.type === "end" && inner.tagName === "dd") {
          t += 1;
          break;
        }
        if (
          (inner.type === "start" &&
            (inner.tagName === "dt" ||
              inner.tagName === "dl" ||
              inner.tagName === "dd" ||
              inner.tagName === "h3" ||
              inner.tagName === "a")) ||
          (inner.type === "end" && inner.tagName === "dl")
        ) {
          break;
        }
        if (inner.type === "text" && inner.text) {
          descParts.push(inner.text);
        }
        t += 1;
      }

      if (lastTargetKind === "bookmark" && lastBookmarkIndex !== null) {
        const existing = items[lastBookmarkIndex];
        const decodedDesc = truncateText(
          decodeHtmlEntities(descParts.join("")),
          MAX_DESCRIPTION_LENGTH,
        );
        if (existing && decodedDesc) {
          items[lastBookmarkIndex] = {
            ...existing,
            description: decodedDesc,
          };
        }
      }
      lastTargetKind = null;
      lastBookmarkIndex = null;
      continue;
    }

    t += 1;
  }

  return {
    format: "html",
    total: entryCounter,
    items,
    collections: Array.from(discoveredCollections.values()),
    tags: Array.from(discoveredTags.values()),
    errors,
  };
}

interface HtmlFolderTreeNode {
  readonly name: string;
  readonly children: Map<string, HtmlFolderTreeNode>;
  readonly items: ExportableResourceItem[];
}

function createFolderNode(name: string): HtmlFolderTreeNode {
  return {
    name,
    children: new Map<string, HtmlFolderTreeNode>(),
    items: [],
  };
}

/**
 * Serializes resources to standard Netscape Bookmark HTML format,
 * reconstructing nested <H3>/<DL> folder hierarchy from collection names/paths.
 */
export function serializeNetscapeHtml(
  resources: readonly ExportableResourceItem[],
  options?: { readonly title?: string },
): string {
  const docTitle = escapeHtml(options?.title ?? "ResourceVault Bookmarks");
  const root = createFolderNode("__root__");

  for (const resource of resources) {
    if (!resource.url) {
      continue;
    }
    const check = sanitizeHttpUrl(resource.url);
    if (!check.ok) {
      continue;
    }

    const folderSource = resource.htmlCollectionPaths?.[0] ?? resource.collections[0];
    if (!folderSource) {
      root.items.push(resource);
      continue;
    }

    const segments = folderSource
      .split(/\s*\/\s*/)
      .map((seg) => seg.trim())
      .filter((seg) => seg.length > 0);

    if (segments.length === 0) {
      root.items.push(resource);
      continue;
    }

    let current = root;
    for (const seg of segments) {
      let child = current.children.get(seg);
      if (!child) {
        child = createFolderNode(seg);
        current.children.set(seg, child);
      }
      current = child;
    }
    current.items.push(resource);
  }

  const lines: string[] = [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<!-- This is an automatically generated file.",
    "     It will be read and overwritten.",
    "     DO NOT EDIT! -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    `<TITLE>${docTitle}</TITLE>`,
    `<H1>${docTitle}</H1>`,
    "<DL><p>",
  ];

  const renderBookmark = (item: ExportableResourceItem, indent: string): void => {
    const attrs: string[] = [`HREF="${escapeHtml(item.url ?? "")}"`];
    const parsedTime = Date.parse(item.createdAt);
    if (!Number.isNaN(parsedTime) && parsedTime > 0) {
      attrs.push(`ADD_DATE="${Math.floor(parsedTime / 1000)}"`);
    }
    if (item.tags.length > 0) {
      attrs.push(`TAGS="${escapeHtml(item.tags.join(","))}"`);
    }
    if (item.faviconUrl) {
      const iconCheck = sanitizeHttpUrl(item.faviconUrl);
      if (iconCheck.ok) {
        attrs.push(`ICON_URI="${escapeHtml(iconCheck.url)}"`);
      }
    }

    lines.push(`${indent}<DT><A ${attrs.join(" ")}>${escapeHtml(item.title)}</A>`);
    if (item.description && item.description.trim().length > 0) {
      const flatDesc = item.description.trim().replace(/\r?\n+/g, " ");
      lines.push(`${indent}<DD>${escapeHtml(flatDesc)}`);
    }
  };

  const renderFolder = (node: HtmlFolderTreeNode, depth: number): void => {
    const indent = "    ".repeat(depth);
    for (const item of node.items) {
      renderBookmark(item, indent);
    }
    for (const child of node.children.values()) {
      lines.push(`${indent}<DT><H3>${escapeHtml(child.name)}</H3>`);
      lines.push(`${indent}<DL><p>`);
      renderFolder(child, depth + 1);
      lines.push(`${indent}</DL><p>`);
    }
  };

  renderFolder(root, 1);
  lines.push("</DL><p>");
  return `${lines.join("\n")}\n`;
}

// ============================================================================
// ResourceVault JSON Lossless Parser & Serializer (Schema Version 1)
// ============================================================================

export function parseResourceVaultJson(jsonContent: string): ParsedImportResult {
  const trimmed = jsonContent.trim();
  if (trimmed.length === 0) {
    return {
      format: "json",
      total: 0,
      items: [],
      collections: [],
      tags: [],
      errors: [{ index: 0, message: "JSON content is empty." }],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Syntax error";
    return {
      format: "json",
      total: 0,
      items: [],
      collections: [],
      tags: [],
      errors: [{ index: 0, message: `Invalid JSON syntax: ${detail}` }],
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      format: "json",
      total: 0,
      items: [],
      collections: [],
      tags: [],
      errors: [{ index: 0, message: "JSON root must be a ResourceVault export object." }],
    };
  }

  const root = parsed as Record<string, unknown>;
  if (root.schemaVersion !== RESOURCEVAULT_EXPORT_SCHEMA_VERSION) {
    return {
      format: "json",
      total: 0,
      items: [],
      collections: [],
      tags: [],
      errors: [
        {
          index: 0,
          message: `Unsupported or missing schemaVersion. Expected schemaVersion: ${RESOURCEVAULT_EXPORT_SCHEMA_VERSION}.`,
        },
      ],
    };
  }

  if (!Array.isArray(root.resources)) {
    return {
      format: "json",
      total: 0,
      items: [],
      collections: [],
      tags: [],
      errors: [{ index: 0, message: "JSON export must include a 'resources' array." }],
    };
  }

  const collectionMap = new Map<string, ParsedImportCollection>();
  if (Array.isArray(root.collections)) {
    for (const rawCol of root.collections) {
      if (typeof rawCol !== "object" || rawCol === null || Array.isArray(rawCol)) {
        continue;
      }
      const colObj = rawCol as Record<string, unknown>;
      if (typeof colObj.name !== "string" || colObj.name.trim().length === 0) {
        continue;
      }
      const name = colObj.name.trim().slice(0, 120);
      const slug =
        typeof colObj.slug === "string" && colObj.slug.trim().length > 0
          ? slugifyName(colObj.slug)
          : slugifyName(name);
      const parentSlug =
        typeof colObj.parentSlug === "string" && colObj.parentSlug.trim().length > 0
          ? slugifyName(colObj.parentSlug)
          : null;
      const key = `${parentSlug ?? ""}::${slug}`;
      if (!collectionMap.has(key)) {
        collectionMap.set(key, {
          name,
          slug,
          description: truncateText(
            typeof colObj.description === "string" ? colObj.description : null,
            1000,
          ),
          icon:
            typeof colObj.icon === "string" && colObj.icon.trim().length > 0
              ? colObj.icon.trim().slice(0, 64)
              : null,
          color:
            typeof colObj.color === "string" && colObj.color.trim().length > 0
              ? colObj.color.trim().slice(0, 32)
              : null,
          parentSlug,
          sortOrder:
            typeof colObj.sortOrder === "number" && Number.isInteger(colObj.sortOrder)
              ? colObj.sortOrder
              : null,
        });
      }
    }
  }

  const tagMap = new Map<string, ParsedImportTag>();
  if (Array.isArray(root.tags)) {
    for (const rawTag of root.tags) {
      if (typeof rawTag !== "object" || rawTag === null || Array.isArray(rawTag)) {
        continue;
      }
      const tagObj = rawTag as Record<string, unknown>;
      if (typeof tagObj.name !== "string" || tagObj.name.trim().length === 0) {
        continue;
      }
      const name = tagObj.name.trim().slice(0, 80);
      const slug =
        typeof tagObj.slug === "string" && tagObj.slug.trim().length > 0
          ? slugifyName(tagObj.slug)
          : slugifyName(name);
      if (!tagMap.has(slug)) {
        tagMap.set(slug, {
          name,
          slug,
          color:
            typeof tagObj.color === "string" && tagObj.color.trim().length > 0
              ? tagObj.color.trim().slice(0, 32)
              : null,
        });
      }
    }
  }

  const items: ParsedImportItem[] = [];
  const errors: ImportParseError[] = [];

  for (let i = 0; i < root.resources.length; i += 1) {
    const rawEntry = root.resources[i];
    if (typeof rawEntry !== "object" || rawEntry === null || Array.isArray(rawEntry)) {
      errors.push({ index: i, message: "Resource entry must be a JSON object." });
      continue;
    }

    const entry = rawEntry as Record<string, unknown>;
    const rawTitle = typeof entry.title === "string" ? entry.title.trim() : "";
    if (rawTitle.length === 0) {
      errors.push({ index: i, message: "Resource is missing a non-empty 'title'." });
      continue;
    }
    const title = rawTitle.slice(0, MAX_TITLE_LENGTH);

    let url: string | null = null;
    let normalizedUrl: string | null = null;
    let domain: string | null = null;

    if (entry.url !== undefined && entry.url !== null && entry.url !== "") {
      if (typeof entry.url !== "string") {
        errors.push({ index: i, rawTitle: title, message: "Resource 'url' must be a string." });
        continue;
      }
      const urlCheck = sanitizeHttpUrl(entry.url);
      if (!urlCheck.ok) {
        errors.push({
          index: i,
          rawTitle: title,
          rawUrl: entry.url.slice(0, 200),
          message: urlCheck.reason,
        });
        continue;
      }
      url = urlCheck.url;
      normalizedUrl = urlCheck.normalizedUrl;
      domain = urlCheck.domain;
    }

    let faviconUrl: string | null = null;
    if (typeof entry.faviconUrl === "string" && entry.faviconUrl.trim().length > 0) {
      const iconCheck = sanitizeHttpUrl(entry.faviconUrl);
      if (iconCheck.ok) {
        faviconUrl = iconCheck.url;
      }
    }

    const rawResourceType =
      typeof entry.resourceType === "string"
        ? entry.resourceType
        : typeof entry.type === "string"
          ? entry.type
          : null;
    const normalizedType = normalizeResourceTypeSlug(rawResourceType);
    const hasExplicitResourceType = normalizedType !== null;
    const resourceType = normalizedType ?? (url ? "bookmark" : "note");

    const rawCollections = Array.isArray(entry.collections)
      ? entry.collections.filter((c): c is string => typeof c === "string")
      : [];
    const itemCollections = dedupeTrimmedStrings(rawCollections, 120);
    for (const colName of itemCollections) {
      const colSlug = slugifyName(colName);
      const hasMatchingCol = Array.from(collectionMap.values()).some(
        (c) => c.slug === colSlug || c.name.toLowerCase() === colName.toLowerCase(),
      );
      if (!hasMatchingCol) {
        collectionMap.set(`::${colSlug}`, {
          name: colName,
          slug: colSlug,
          description: null,
          icon: null,
          color: null,
          parentSlug: null,
          sortOrder: null,
        });
      }
    }

    const rawTags = Array.isArray(entry.tags)
      ? entry.tags.filter((t): t is string => typeof t === "string")
      : [];
    const itemTags = dedupeTrimmedStrings(rawTags, 80);
    for (const tagName of itemTags) {
      const tagSlug = slugifyName(tagName);
      if (!tagMap.has(tagSlug)) {
        tagMap.set(tagSlug, { name: tagName, slug: tagSlug, color: null });
      }
    }

    const hasExplicitFavorite = typeof entry.isFavorite === "boolean";
    const hasExplicitArchived = typeof entry.isArchived === "boolean";

    items.push({
      index: i,
      title,
      url,
      normalizedUrl,
      domain,
      description: truncateText(
        typeof entry.description === "string" ? entry.description : null,
        MAX_DESCRIPTION_LENGTH,
      ),
      content: truncateText(
        typeof entry.content === "string" ? entry.content : null,
        MAX_CONTENT_LENGTH,
      ),
      resourceType,
      hasExplicitResourceType,
      faviconUrl,
      collections: itemCollections,
      tags: itemTags,
      isFavorite: hasExplicitFavorite ? Boolean(entry.isFavorite) : false,
      hasExplicitFavorite,
      isArchived: hasExplicitArchived ? Boolean(entry.isArchived) : false,
      hasExplicitArchived,
      metadata: sanitizePlainObject(entry.metadata),
      createdAt: parseOptionalIsoDate(entry.createdAt),
      updatedAt: parseOptionalIsoDate(entry.updatedAt),
    });
  }

  return {
    format: "json",
    total: root.resources.length,
    items,
    collections: Array.from(collectionMap.values()),
    tags: Array.from(tagMap.values()),
    errors,
  };
}

export function serializeResourceVaultJson(params: {
  readonly workspace?: { readonly id?: string; readonly name?: string; readonly slug?: string };
  readonly collections: readonly ResourceVaultExportCollection[];
  readonly tags: readonly ResourceVaultExportTag[];
  readonly resources: readonly ExportableResourceItem[];
  readonly exportedAt?: string;
}): string {
  const doc: ResourceVaultExportDocument = {
    schemaVersion: RESOURCEVAULT_EXPORT_SCHEMA_VERSION,
    exportedAt: params.exportedAt ?? new Date().toISOString(),
    source: "resourcevault",
    ...(params.workspace ? { workspace: params.workspace } : {}),
    collections: params.collections,
    tags: params.tags,
    resources: params.resources.map((item) => ({
      ...(item.id ? { id: item.id } : {}),
      title: item.title,
      url: item.url,
      description: item.description,
      content: item.content,
      resourceType: item.resourceType,
      faviconUrl: item.faviconUrl,
      isFavorite: item.isFavorite,
      isArchived: item.isArchived,
      ...(item.isTrashed !== undefined ? { isTrashed: item.isTrashed } : {}),
      collections: item.collections,
      tags: item.tags,
      metadata: item.metadata,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    })),
  };

  return `${JSON.stringify(doc, null, 2)}\n`;
}

// ============================================================================
// RFC-4180 CSV Parser & Serializer (with CSV Formula-Injection Neutralization)
// ============================================================================

/**
 * Neutralizes spreadsheet formula injection (OWASP CSV Injection) on export
 * by prefixing cells beginning with =, +, -, @, tab, or CR with a single quote (').
 */
export function neutralizeCsvFormula(value: string): string {
  if (value.length === 0) {
    return value;
  }
  if (CSV_FORMULA_TRIGGER_REGEX.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Escapes and formula-neutralizes a single CSV cell per RFC-4180.
 */
export function formatCsvCell(value: string): string {
  const safe = neutralizeCsvFormula(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

interface CsvTableParseResult {
  readonly rows: readonly (readonly string[])[];
  readonly error?: string;
}

/**
 * Strict RFC-4180 CSV parser supporting quoted fields, escaped double-quotes (""),
 * embedded CRLF/LF newlines inside quotes, UTF-8 BOM stripping, and trailing empty fields.
 */
export function parseCsvRows(rawInput: string): CsvTableParseResult {
  const input = rawInput.startsWith("\uFEFF") ? rawInput.slice(1) : rawInput;
  if (input.trim().length === 0) {
    return { rows: [] };
  }

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let fieldStarted = false;

  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i] ?? "";

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && input[i + 1] === '"') {
          currentField += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        currentField += ch;
        i += 1;
      }
      continue;
    }

    if (!fieldStarted && ch === '"') {
      inQuotes = true;
      fieldStarted = true;
      i += 1;
      continue;
    }

    if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
      fieldStarted = false;
      i += 1;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      currentRow.push(currentField);
      currentField = "";
      fieldStarted = false;

      if (currentRow.some((cell) => cell.trim().length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];

      if (ch === "\r" && i + 1 < len && input[i + 1] === "\n") {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }

    currentField += ch;
    fieldStarted = true;
    i += 1;
  }

  if (inQuotes) {
    return { rows, error: "CSV contains an unclosed quoted field." };
  }

  if (fieldStarted || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((cell) => cell.trim().length > 0)) {
      rows.push(currentRow);
    }
  }

  return { rows };
}

function parseCsvBoolean(raw: string | undefined): {
  readonly value: boolean;
  readonly explicit: boolean;
} {
  if (raw === undefined) {
    return { value: false, explicit: false };
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) {
    return { value: false, explicit: false };
  }
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return { value: true, explicit: true };
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return { value: false, explicit: true };
  }
  return { value: false, explicit: false };
}

const CSV_HEADER_ALIASES: Record<string, string> = {
  title: "title",
  name: "title",
  url: "url",
  href: "url",
  link: "url",
  description: "description",
  desc: "description",
  excerpt: "description",
  content: "content",
  notes: "content",
  note: "content",
  resourcetype: "resourceType",
  resource_type: "resourceType",
  type: "resourceType",
  collections: "collections",
  collection: "collections",
  folder: "collections",
  folders: "collections",
  tags: "tags",
  tag: "tags",
  isfavorite: "isFavorite",
  is_favorite: "isFavorite",
  favorite: "isFavorite",
  starred: "isFavorite",
  isarchived: "isArchived",
  is_archived: "isArchived",
  archived: "isArchived",
};

export function parseCsvImport(csvContent: string): ParsedImportResult {
  const table = parseCsvRows(csvContent);
  if (table.error) {
    return {
      format: "csv",
      total: 0,
      items: [],
      collections: [],
      tags: [],
      errors: [{ index: 0, message: table.error }],
    };
  }

  if (table.rows.length === 0) {
    return {
      format: "csv",
      total: 0,
      items: [],
      collections: [],
      tags: [],
      errors: [{ index: 0, message: "CSV content is empty." }],
    };
  }

  const headerRow = table.rows[0] ?? [];
  const columnIndex = new Map<string, number>();

  for (let col = 0; col < headerRow.length; col += 1) {
    const rawHeader = (headerRow[col] ?? "").trim().toLowerCase().replace(/\s+/g, "_");
    const canonical = CSV_HEADER_ALIASES[rawHeader];
    if (canonical && !columnIndex.has(canonical)) {
      columnIndex.set(canonical, col);
    }
  }

  if (!columnIndex.has("title") && !columnIndex.has("url")) {
    return {
      format: "csv",
      total: 0,
      items: [],
      collections: [],
      tags: [],
      errors: [
        {
          index: 0,
          message: "CSV header must include at least a 'title' or 'url' column.",
        },
      ],
    };
  }

  const items: ParsedImportItem[] = [];
  const errors: ImportParseError[] = [];
  const collectionMap = new Map<string, ParsedImportCollection>();
  const tagMap = new Map<string, ParsedImportTag>();

  const dataRows = table.rows.slice(1);
  for (let i = 0; i < dataRows.length; i += 1) {
    const row = dataRows[i] ?? [];
    const getCell = (name: string): string => {
      const idx = columnIndex.get(name);
      return idx !== undefined ? (row[idx] ?? "") : "";
    };

    const rawUrl = getCell("url").trim();
    const rawTitle = getCell("title").trim();

    let url: string | null = null;
    let normalizedUrl: string | null = null;
    let domain: string | null = null;

    if (rawUrl.length > 0) {
      const urlCheck = sanitizeHttpUrl(rawUrl);
      if (!urlCheck.ok) {
        errors.push({
          index: i,
          ...(rawTitle ? { rawTitle: rawTitle.slice(0, MAX_TITLE_LENGTH) } : {}),
          rawUrl: rawUrl.slice(0, 200),
          message: urlCheck.reason,
        });
        continue;
      }
      url = urlCheck.url;
      normalizedUrl = urlCheck.normalizedUrl;
      domain = urlCheck.domain;
    }

    const title = (rawTitle.length > 0 ? rawTitle : (domain ?? "")).slice(0, MAX_TITLE_LENGTH);
    if (title.length === 0) {
      errors.push({
        index: i,
        message: "CSV row is missing both a non-empty 'title' and a valid 'url'.",
      });
      continue;
    }

    const rawType = getCell("resourceType");
    const normalizedType = normalizeResourceTypeSlug(rawType);
    const hasExplicitResourceType = normalizedType !== null;
    const resourceType = normalizedType ?? (url ? "bookmark" : "note");

    const rawCollections = getCell("collections");
    const itemCollections = dedupeTrimmedStrings(
      rawCollections.length > 0 ? rawCollections.split(/[;|]/) : [],
      120,
    );
    for (const colName of itemCollections) {
      const slug = slugifyName(colName);
      if (!collectionMap.has(slug)) {
        collectionMap.set(slug, {
          name: colName,
          slug,
          description: null,
          icon: null,
          color: null,
          parentSlug: null,
          sortOrder: null,
        });
      }
    }

    const rawTags = getCell("tags");
    const itemTags = dedupeTrimmedStrings(rawTags.length > 0 ? rawTags.split(/[;|,]/) : [], 80);
    for (const tagName of itemTags) {
      const slug = slugifyName(tagName);
      if (!tagMap.has(slug)) {
        tagMap.set(slug, { name: tagName, slug, color: null });
      }
    }

    const fav = parseCsvBoolean(columnIndex.has("isFavorite") ? getCell("isFavorite") : undefined);
    const arch = parseCsvBoolean(columnIndex.has("isArchived") ? getCell("isArchived") : undefined);

    items.push({
      index: i,
      title,
      url,
      normalizedUrl,
      domain,
      description: truncateText(getCell("description"), MAX_DESCRIPTION_LENGTH),
      content: truncateText(getCell("content"), MAX_CONTENT_LENGTH),
      resourceType,
      hasExplicitResourceType,
      faviconUrl: null,
      collections: itemCollections,
      tags: itemTags,
      isFavorite: fav.value,
      hasExplicitFavorite: fav.explicit,
      isArchived: arch.value,
      hasExplicitArchived: arch.explicit,
      metadata: {},
      createdAt: null,
      updatedAt: null,
    });
  }

  return {
    format: "csv",
    total: dataRows.length,
    items,
    collections: Array.from(collectionMap.values()),
    tags: Array.from(tagMap.values()),
    errors,
  };
}

/**
 * Serializes resources to RFC-4180 CSV with strict formula-injection neutralization
 * (=, +, -, @, tab, CR cells are safely prefixed with a single quote).
 */
export function serializeCsv(resources: readonly ExportableResourceItem[]): string {
  const lines: string[] = [CSV_EXPORT_HEADERS.join(",")];

  for (const item of resources) {
    const cells = [
      formatCsvCell(item.title),
      formatCsvCell(item.url ?? ""),
      formatCsvCell(item.description ?? ""),
      formatCsvCell(item.resourceType),
      formatCsvCell(item.collections.join("; ")),
      formatCsvCell(item.tags.join("; ")),
      formatCsvCell(item.isFavorite ? "true" : "false"),
      formatCsvCell(item.isArchived ? "true" : "false"),
    ];
    lines.push(cells.join(","));
  }

  return `${lines.join("\r\n")}\r\n`;
}

/**
 * Dispatches content parsing to the appropriate zero-dependency format parser.
 */
export function parseImportContent(
  format: ImportExportFormat,
  content: string,
): ParsedImportResult {
  switch (format) {
    case "json":
      return parseResourceVaultJson(content);
    case "html":
      return parseNetscapeHtml(content);
    case "csv":
      return parseCsvImport(content);
  }
}
