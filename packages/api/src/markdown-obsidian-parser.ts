import { inflateRawSync } from "node:zlib";
import type { ImportFormat, ObsidianImportOptionsDto, ObsidianVaultFileInputDto } from "@rv/types";
import { ApiServiceError } from "./errors";
import {
  MAX_CONTENT_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_TITLE_LENGTH,
  normalizeResourceTypeSlug,
  sanitizeHttpUrl,
  slugifyName,
  type ImportParseError,
  type ParsedImportCollection,
  type ParsedImportItem,
  type ParsedImportResult,
  type ParsedImportTag,
} from "./import-export-parsers";

const MAX_ZIP_BYTES = 25 * 1024 * 1024; // 25 MiB compressed
const MAX_ZIP_UNCOMPRESSED_BYTES = 40 * 1024 * 1024; // 40 MiB total extracted (notes + attachments)
const MAX_SINGLE_MARKDOWN_BYTES = 512 * 1024; // 512 KiB per note
const MAX_SINGLE_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB per vault attachment
const MAX_VAULT_FILES = 2_000;
const MAX_VAULT_ATTACHMENTS = 500;

const ALLOWED_ATTACHMENT_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".pdf",
  ".txt",
  ".json",
  ".csv",
]);

const IGNORED_VAULT_SEGMENTS = new Set([
  ".obsidian",
  ".trash",
  ".git",
  ".stfolder",
  "node_modules",
  "__macosx",
]);

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface ObsidianWikilinkRef {
  readonly target: string;
  readonly heading: string | null;
  readonly alias: string | null;
  readonly embed: boolean;
  readonly resolved?: boolean;
  readonly targetResourceId?: string | null;
  readonly targetVaultPath?: string | null;
}

export interface ObsidianAttachmentRef {
  readonly rawMatch: string;
  readonly target: string;
  readonly alt: string | null;
  readonly isEmbed: boolean;
  readonly isWikilinkSyntax: boolean;
}

export interface VaultAttachmentInput {
  readonly path: string;
  readonly payload: Buffer;
  readonly mimeType?: string | null;
}

export interface ParsedFrontmatterResult {
  readonly frontmatter: Record<string, unknown>;
  readonly body: string;
}

export interface ExtractZipResult {
  readonly files: readonly ObsidianVaultFileInputDto[];
  readonly attachments: readonly VaultAttachmentInput[];
  readonly selectedFilesCount: number;
  readonly skippedSystemOrBinaryCount: number;
  readonly warnings: readonly string[];
}

function stripBom(input: string): string {
  return input.startsWith("\uFEFF") ? input.slice(1) : input;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner
        .replace(/\\n/g, "\n")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    }
    return inner.replace(/''/g, "'");
  }
  return trimmed;
}

function parseYamlScalarValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") {
    return null;
  }
  if (trimmed === "true" || trimmed === "True" || trimmed === "TRUE") {
    return true;
  }
  if (trimmed === "false" || trimmed === "False" || trimmed === "FALSE") {
    return false;
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    const items: string[] = [];
    let current = "";
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i]!;
      if (quote) {
        if (ch === quote && inner[i - 1] !== "\\") {
          quote = null;
        }
        current += ch;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
      } else if (ch === ",") {
        const cleaned = unquoteYamlScalar(current);
        if (cleaned) items.push(cleaned);
        current = "";
      } else {
        current += ch;
      }
    }
    const last = unquoteYamlScalar(current);
    if (last) items.push(last);
    return items;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return unquoteYamlScalar(trimmed);
}

/**
 * Zero-dependency, ReDoS-safe YAML frontmatter parser covering standard Obsidian properties
 * (scalars, quoted strings, booleans, inline arrays `[a, b]`, and multi-line `- item` lists).
 */
export function parseYamlFrontmatter(rawMarkdown: string): ParsedFrontmatterResult {
  const normalized = stripBom(rawMarkdown).replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n") && normalized !== "---") {
    return { frontmatter: {}, body: normalized };
  }

  const lines = normalized.split("\n");
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (line === "---" || line === "...") {
      closingIndex = i;
      break;
    }
  }

  if (closingIndex === -1) {
    return { frontmatter: {}, body: normalized };
  }

  const frontmatter: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  let activeListKey: string | null = null;

  for (let i = 1; i < closingIndex; i += 1) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    // List item belonging to previous key (e.g. `  - tag-name`)
    if (activeListKey && /^\s*-\s+/.test(rawLine)) {
      const itemRaw = rawLine.replace(/^\s*-\s+/, "");
      const parsedItem = parseYamlScalarValue(itemRaw);
      const existing = frontmatter[activeListKey];
      if (Array.isArray(existing) && parsedItem !== null && parsedItem !== "") {
        existing.push(String(parsedItem));
      }
      continue;
    }

    const colonIdx = rawLine.indexOf(":");
    if (colonIdx <= 0) {
      activeListKey = null;
      continue;
    }

    const key = rawLine.slice(0, colonIdx).trim();
    if (!key || FORBIDDEN_KEYS.has(key.toLowerCase()) || key.length > 64) {
      activeListKey = null;
      continue;
    }

    const valuePart = rawLine.slice(colonIdx + 1).trim();
    if (valuePart === "") {
      frontmatter[key] = [];
      activeListKey = key;
    } else {
      frontmatter[key] = parseYamlScalarValue(valuePart);
      activeListKey = null;
    }
  }

  // Copy into a clean plain object so JSON serialization is standard
  const cleanFrontmatter: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(frontmatter)) {
    if (!FORBIDDEN_KEYS.has(k.toLowerCase())) {
      cleanFrontmatter[k] = v;
    }
  }

  const body = lines
    .slice(closingIndex + 1)
    .join("\n")
    .replace(/^\n+/, "");
  return { frontmatter: cleanFrontmatter, body };
}

function stripCodeBlocksAndInlineCode(markdown: string): string {
  const lines = markdown.split("\n");
  const kept: string[] = [];
  let inFence: "`" | "~" | null = null;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!inFence) {
      if (trimmed.startsWith("```")) {
        inFence = "`";
        continue;
      }
      if (trimmed.startsWith("~~~")) {
        inFence = "~";
        continue;
      }
      // Remove inline code spans on this line
      kept.push(line.replace(/`[^`]*`/g, " "));
    } else if (
      (inFence === "`" && trimmed.startsWith("```")) ||
      (inFence === "~" && trimmed.startsWith("~~~"))
    ) {
      inFence = null;
    }
  }
  return kept.join("\n");
}

function normalizeObsidianTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/[,;]+$/, "")
    .trim();
  if (!cleaned || cleaned.length > 64) return null;
  // Require at least one letter so pure numeric `#123` is skipped
  if (!/\p{L}/u.test(cleaned)) return null;
  // Convert nested Obsidian tag separators `dev/frontend` into readable tag label `dev/frontend`
  return cleaned;
}

/**
 * Extracts inline Obsidian `#tags` outside code blocks, inline code, and URLs.
 */
export function extractInlineObsidianTags(markdownBody: string): string[] {
  const sanitized = stripCodeBlocksAndInlineCode(markdownBody).replace(
    /https?:\/\/[^\s)>"']+/gi,
    " ",
  );
  const found = new Map<string, string>();
  const regex = /(?:^|[\s([{,:;])#([A-Za-z0-9_\-/]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(sanitized)) !== null) {
    const normalized = normalizeObsidianTag(match[1] ?? "");
    if (!normalized) continue;
    const slug = slugifyName(normalized);
    if (!found.has(slug)) {
      found.set(slug, normalized);
    }
  }
  return Array.from(found.values());
}

function getLowerFileExtension(target: string): string {
  const leaf = target.replaceAll("\\", "/").split("/").pop() ?? "";
  const dot = leaf.lastIndexOf(".");
  if (dot <= 0 || dot === leaf.length - 1) return "";
  return leaf.slice(dot).toLowerCase();
}

function isNonMarkdownFileTarget(target: string): boolean {
  const ext = getLowerFileExtension(target);
  return ext.length >= 2 && ext.length <= 10 && ext !== ".md" && ext !== ".markdown";
}

/**
 * Extracts Obsidian internal note `[[wikilinks]]` and `![[embedded notes]]` outside code blocks.
 * Non-Markdown file embeds like `![[image.png]]` or `![[spec.pdf]]` are extracted separately
 * via `extractMarkdownAttachmentReferences`.
 */
export function extractObsidianWikilinks(markdownBody: string): ObsidianWikilinkRef[] {
  const sanitized = stripCodeBlocksAndInlineCode(markdownBody);
  const refs: ObsidianWikilinkRef[] = [];
  const regex = /(!)?\[\[([^\]]{1,300})\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(sanitized)) !== null) {
    const embed = Boolean(match[1]);
    const inner = (match[2] ?? "").trim();
    if (!inner) continue;
    const pipeIdx = inner.indexOf("|");
    const targetAndHeading = pipeIdx >= 0 ? inner.slice(0, pipeIdx).trim() : inner;
    const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() || null : null;

    const hashIdx = targetAndHeading.indexOf("#");
    const target = (
      hashIdx >= 0 ? targetAndHeading.slice(0, hashIdx).trim() : targetAndHeading
    ).trim();
    const heading = hashIdx >= 0 ? targetAndHeading.slice(hashIdx + 1).trim() || null : null;

    // Attachment embeds/links (e.g. ![[diagram.png]], ![[report.pdf]]) are handled as attachments
    if (target && isNonMarkdownFileTarget(target)) {
      continue;
    }

    if (target || heading) {
      refs.push({
        target: target || heading || inner,
        heading,
        alias,
        embed,
      });
    }
  }
  return refs;
}

function isExternalOrSpecialHref(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("vbscript:") ||
    trimmed.startsWith("file:") ||
    trimmed.startsWith("/api/v1/")
  );
}

/**
 * Extracts relative attachment references from BOTH:
 * 1. Obsidian attachment embeds/links: `![[image.png]]`, `![[assets/pic.webp|400]]`, `[[docs/spec.pdf]]`
 * 2. Standard relative Markdown images/links: `![Alt](./assets/diagram.png)`, `[Spec](docs/spec.pdf)`
 */
export function extractMarkdownAttachmentReferences(markdownBody: string): ObsidianAttachmentRef[] {
  const sanitized = stripCodeBlocksAndInlineCode(markdownBody);
  const refs: ObsidianAttachmentRef[] = [];

  // 1. Obsidian ![[file.ext]] or [[file.ext|label]]
  const wikiRegex = /(!)?\[\[([^\]]{1,300})\]\]/g;
  let wikiMatch: RegExpExecArray | null;
  while ((wikiMatch = wikiRegex.exec(sanitized)) !== null) {
    const isEmbed = Boolean(wikiMatch[1]);
    const inner = (wikiMatch[2] ?? "").trim();
    if (!inner) continue;
    const pipeIdx = inner.indexOf("|");
    const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).split("#")[0]?.trim() ?? "";
    const alt = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() || null : null;
    if (!rawTarget || !isNonMarkdownFileTarget(rawTarget)) {
      continue;
    }
    refs.push({
      rawMatch: wikiMatch[0],
      target: rawTarget,
      alt,
      isEmbed,
      isWikilinkSyntax: true,
    });
  }

  // 2. Standard Markdown ![alt](relative/path.png) or [label](relative/file.pdf)
  const mdRegex = /(!)?\[([^\]]{0,200})\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let mdMatch: RegExpExecArray | null;
  while ((mdMatch = mdRegex.exec(sanitized)) !== null) {
    const isEmbed = Boolean(mdMatch[1]);
    const alt = (mdMatch[2] ?? "").trim() || null;
    let rawTarget = (mdMatch[3] ?? "").trim();
    if (rawTarget.startsWith("<") && rawTarget.endsWith(">")) {
      rawTarget = rawTarget.slice(1, -1).trim();
    }
    if (isExternalOrSpecialHref(rawTarget)) {
      continue;
    }
    let decodedTarget = rawTarget;
    try {
      decodedTarget = decodeURIComponent(rawTarget);
    } catch {
      // Keep raw target if percent-encoding is malformed
    }
    if (!isNonMarkdownFileTarget(decodedTarget)) {
      continue;
    }
    refs.push({
      rawMatch: mdMatch[0],
      target: decodedTarget,
      alt,
      isEmbed,
      isWikilinkSyntax: false,
    });
  }

  return refs;
}

/**
 * Resolves a relative path from a note's vault path safely without allowing escape above vault root.
 */
export function resolveRelativeVaultTarget(
  noteVaultPath: string,
  rawTarget: string,
): string | null {
  const cleanedTarget = rawTarget.replaceAll("\\", "/").replace(/^\/+/, "").trim();
  if (!cleanedTarget || cleanedTarget.includes("\0")) return null;

  const noteDir = noteVaultPath.includes("/")
    ? noteVaultPath.slice(0, noteVaultPath.lastIndexOf("/"))
    : "";
  const baseParts = noteDir ? noteDir.split("/").filter(Boolean) : [];
  const targetParts = cleanedTarget.split("/").filter(Boolean);

  // If rawTarget starts with ./ or ../, resolve strictly relative to noteDir
  const startParts =
    cleanedTarget.startsWith("./") || cleanedTarget.startsWith("../") ? [...baseParts] : [];
  const resolvedParts = startParts;

  for (const seg of targetParts) {
    if (seg === ".") continue;
    if (seg === "..") {
      if (resolvedParts.length === 0) return null;
      resolvedParts.pop();
    } else {
      resolvedParts.push(seg);
    }
  }

  return resolvedParts.length > 0 ? resolvedParts.join("/").toLowerCase() : null;
}

/**
 * Rewrites ONLY resolved attachment embeds/links in a note's Markdown body to their
 * workspace-scoped ResourceVault download URLs, leaving fenced code blocks and
 * unresolved links completely untouched.
 */
export function rewriteMarkdownAttachmentReferences(
  markdownBody: string,
  resolvedMap: ReadonlyMap<
    string,
    { readonly downloadUrl: string; readonly isInlineImage: boolean; readonly filename: string }
  >,
): string {
  if (resolvedMap.size === 0) return markdownBody;

  const lines = markdownBody.split("\n");
  let inFence: "`" | "~" | null = null;
  return lines
    .map((line) => {
      const trimmed = line.trimStart();
      if (!inFence && (trimmed.startsWith("```") || trimmed.startsWith("~~~"))) {
        inFence = trimmed.startsWith("```") ? "`" : "~";
        return line;
      }
      if (
        inFence &&
        ((inFence === "`" && trimmed.startsWith("```")) ||
          (inFence === "~" && trimmed.startsWith("~~~")))
      ) {
        inFence = null;
        return line;
      }
      if (inFence) return line;

      let updated = line.replace(
        /(!)?\[\[([^\]]{1,300})\]\]/g,
        (full, embedFlag: string, inner: string) => {
          const pipeIdx = inner.indexOf("|");
          const rawTarget =
            (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).split("#")[0]?.trim() ?? "";
          const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";
          const hit = resolvedMap.get(rawTarget.toLowerCase());
          if (!hit) return full;
          const label = alias && !/^\d+(?:x\d+)?$/.test(alias) ? alias : hit.filename;
          if (embedFlag && hit.isInlineImage) {
            return `![${label}](${hit.downloadUrl}?inline=1)`;
          }
          return `[${label}](${hit.downloadUrl})`;
        },
      );

      updated = updated.replace(
        /(!)?\[([^\]]{0,200})\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
        (full, embedFlag: string, alt: string, rawHref: string) => {
          let decoded = rawHref;
          try {
            decoded = decodeURIComponent(rawHref);
          } catch {
            // Keep rawHref
          }
          const hit =
            resolvedMap.get(decoded.toLowerCase()) ?? resolvedMap.get(rawHref.toLowerCase());
          if (!hit) return full;
          const label = alt.trim() || hit.filename;
          if (embedFlag && hit.isInlineImage) {
            return `![${label}](${hit.downloadUrl}?inline=1)`;
          }
          return `[${label}](${hit.downloadUrl})`;
        },
      );

      return updated;
    })
    .join("\n");
}

/**
 * Optionally converts Obsidian `[[Target|Alias]]` wikilinks outside fenced code blocks into
 * clean readable Markdown text (`**Alias**` / `> Embedded note: Target`).
 */
export function convertWikilinksToReadableMarkdown(markdownBody: string): string {
  const lines = markdownBody.split("\n");
  let inFence: "`" | "~" | null = null;
  return lines
    .map((line) => {
      const trimmed = line.trimStart();
      if (!inFence && (trimmed.startsWith("```") || trimmed.startsWith("~~~"))) {
        inFence = trimmed.startsWith("```") ? "`" : "~";
        return line;
      }
      if (
        inFence &&
        ((inFence === "`" && trimmed.startsWith("```")) ||
          (inFence === "~" && trimmed.startsWith("~~~")))
      ) {
        inFence = null;
        return line;
      }
      if (inFence) return line;
      return line.replace(
        /(!)?\[\[([^\]]{1,300})\]\]/g,
        (_full, embedFlag: string, raw: string) => {
          const pipeIdx = raw.indexOf("|");
          const left = (pipeIdx >= 0 ? raw.slice(0, pipeIdx) : raw).trim();
          const alias = pipeIdx >= 0 ? raw.slice(pipeIdx + 1).trim() : "";
          const label = alias || left.split("/").pop()?.replace(/#.*$/, "") || left;
          if (embedFlag) {
            return `_[Embedded: ${label}]_`;
          }
          return `**${label}**`;
        },
      );
    })
    .join("\n");
}

function extractFirstHeading(body: string): string | null {
  for (const line of body.split("\n")) {
    const match = /^#\s+(.+)$/.exec(line.trim());
    if (match?.[1]) {
      return match[1].replace(/\s+#+\s*$/, "").trim();
    }
  }
  return null;
}

function extractDescriptionExcerpt(body: string): string | null {
  const stripped = stripCodeBlocksAndInlineCode(body);
  const paragraphs = stripped.split(/\n{2,}/);
  for (const para of paragraphs) {
    const cleaned = para
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && !l.startsWith("---") && !l.startsWith("> [!"))
      .join(" ")
      .replace(/!\[\[[^\]]+\]\]/g, "")
      .replace(/\[\[([^|\]]+\|)?([^\]]+)\]\]/g, "$2")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
      .replace(/[*_~`>#]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 12) {
      return cleaned.slice(0, 280);
    }
  }
  return null;
}

function normalizeRelativeVaultPath(rawPath: string): string | null {
  const normalized = rawPath.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
  if (!normalized || normalized.includes("\0")) return null;
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === ".." || seg === ".") return null;
    if (IGNORED_VAULT_SEGMENTS.has(seg.toLowerCase())) return null;
    if (seg.startsWith(".")) return null;
  }
  return segments.join("/");
}

function isMarkdownFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

function stripCommonRootFolder(paths: readonly string[]): Map<string, string> {
  const result = new Map<string, string>();
  if (paths.length === 0) return result;

  const splitPaths = paths.map((p) => p.split("/"));
  const firstRoot = splitPaths[0]![0];
  const allShareWrapper =
    paths.length > 1 &&
    Boolean(firstRoot) &&
    splitPaths.every((parts) => parts.length >= 2 && parts[0] === firstRoot);

  for (const p of paths) {
    if (allShareWrapper && firstRoot) {
      result.set(p, p.slice(firstRoot.length + 1));
    } else {
      result.set(p, p);
    }
  }
  return result;
}

function readFrontmatterString(
  fm: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = fm[key] ?? fm[key.toLowerCase()];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function readFrontmatterBoolean(
  fm: Record<string, unknown>,
  keys: readonly string[],
): { readonly value: boolean; readonly explicit: boolean } {
  for (const key of keys) {
    const val = fm[key] ?? fm[key.toLowerCase()];
    if (typeof val === "boolean") {
      return { value: val, explicit: true };
    }
    if (typeof val === "string") {
      const lower = val.trim().toLowerCase();
      if (lower === "true" || lower === "yes" || lower === "1") {
        return { value: true, explicit: true };
      }
      if (lower === "false" || lower === "no" || lower === "0") {
        return { value: false, explicit: true };
      }
    }
  }
  return { value: false, explicit: false };
}

function readFrontmatterStringList(fm: Record<string, unknown>, keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const key of keys) {
    const val = fm[key] ?? fm[key.toLowerCase()];
    if (Array.isArray(val)) {
      for (const entry of val) {
        if (typeof entry === "string" && entry.trim()) {
          out.push(entry.trim());
        }
      }
    } else if (typeof val === "string" && val.trim()) {
      for (const part of val.split(/[,;]+/)) {
        const trimmed = part.trim();
        if (trimmed) out.push(trimmed);
      }
    }
  }
  return out;
}

function parseIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parsed = new Date(raw.trim());
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function titleFromFilename(filePath: string): string {
  const leaf = filePath.split("/").pop() ?? "Untitled Note";
  return leaf.replace(/\.(?:md|markdown)$/i, "").trim() || "Untitled Note";
}

/**
 * Parses standalone Markdown notes or a multi-file Obsidian vault into normalized
 * `ParsedImportResult` items, nested collections (from folder hierarchy), and tags.
 */
export function parseMarkdownOrObsidianImport(input: {
  readonly format: Extract<ImportFormat, "markdown" | "obsidian">;
  readonly content?: string;
  readonly filename?: string;
  readonly files?: readonly ObsidianVaultFileInputDto[];
  readonly options?: ObsidianImportOptionsDto;
}): ParsedImportResult {
  const preserveFolders = input.options?.preserveFoldersAsCollections ?? true;
  const extractInlineTags = input.options?.extractInlineTags ?? true;
  const convertWikilinks = input.options?.convertWikilinks ?? false;

  const rawFiles: ObsidianVaultFileInputDto[] = [];
  if (Array.isArray(input.files) && input.files.length > 0) {
    rawFiles.push(...input.files);
  } else if (typeof input.content === "string" && input.content.trim().length > 0) {
    rawFiles.push({
      path: input.filename?.trim() || "Imported Note.md",
      content: input.content,
    });
  }

  const errors: ImportParseError[] = [];
  const normalizedEntries: {
    readonly rawIndex: number;
    readonly safePath: string;
    readonly content: string;
    readonly lastModified?: number;
  }[] = [];

  for (let i = 0; i < rawFiles.length; i += 1) {
    const file = rawFiles[i]!;
    const safePath = normalizeRelativeVaultPath(file.path);
    if (!safePath) {
      // Silently ignore Obsidian internal dotfiles/system folders (.obsidian/, .trash/, etc.),
      // but always report explicit path traversal (`..`), absolute paths, drive letters, or NUL bytes.
      const normalizedRaw = file.path.replaceAll("\\", "/");
      const rawSegments = normalizedRaw.toLowerCase().split("/");
      const hasTraversalOrAbsolute =
        normalizedRaw.includes("\0") ||
        normalizedRaw.startsWith("/") ||
        /^[a-zA-Z]:/.test(normalizedRaw) ||
        rawSegments.includes("..");
      const isSystem =
        !hasTraversalOrAbsolute &&
        rawSegments.some((seg) => IGNORED_VAULT_SEGMENTS.has(seg) || seg.startsWith("."));
      if (!isSystem) {
        errors.push({
          index: i,
          rawTitle: file.path,
          message: `Skipped unsafe file path '${file.path}'.`,
        });
      }
      continue;
    }

    if (!isMarkdownFilePath(safePath)) {
      continue;
    }

    if (file.content.length > MAX_SINGLE_MARKDOWN_BYTES) {
      errors.push({
        index: i,
        rawTitle: safePath,
        message: `Markdown file '${safePath}' exceeds ${Math.round(MAX_SINGLE_MARKDOWN_BYTES / 1024)} KB limit.`,
      });
      continue;
    }

    normalizedEntries.push({
      rawIndex: i,
      safePath,
      content: file.content,
      lastModified: file.lastModified,
    });
  }

  if (normalizedEntries.length === 0 && errors.length === 0) {
    errors.push({
      index: 0,
      message: "No valid Markdown (.md) notes were found in the import input.",
    });
  }

  const strippedPaths = stripCommonRootFolder(normalizedEntries.map((entry) => entry.safePath));
  const collectionMap = new Map<string, ParsedImportCollection>();
  const tagMap = new Map<string, ParsedImportTag>();
  const items: ParsedImportItem[] = [];

  const registerCollectionPath = (segments: readonly string[]): string | null => {
    if (segments.length === 0) return null;
    let parentSlug: string | null = null;
    const accumulatedNames: string[] = [];

    for (const rawSeg of segments) {
      const segName = rawSeg.trim().slice(0, 100);
      if (!segName) continue;
      accumulatedNames.push(segName);
      const segSlug = slugifyName(segName);
      const mapKey = `${parentSlug ?? ""}::${segSlug}`;
      if (!collectionMap.has(mapKey)) {
        collectionMap.set(mapKey, {
          name: segName,
          slug: segSlug,
          description: null,
          icon: "BookOpen",
          color: "neutral",
          parentSlug,
          sortOrder: collectionMap.size,
        });
      }
      parentSlug = segSlug;
    }

    return accumulatedNames.length > 0 ? accumulatedNames.join(" / ") : null;
  };

  for (const entry of normalizedEntries) {
    const displayPath = strippedPaths.get(entry.safePath) ?? entry.safePath;
    const pathParts = displayPath.split("/");
    const folderSegments = pathParts.slice(0, -1);

    const { frontmatter, body } = parseYamlFrontmatter(entry.content);
    const titleFromFm = readFrontmatterString(frontmatter, ["title", "name"]);
    const headingTitle = extractFirstHeading(body);
    const fileTitle = titleFromFilename(displayPath);
    const title = (titleFromFm || headingTitle || fileTitle).slice(0, MAX_TITLE_LENGTH).trim();

    if (!title) {
      errors.push({
        index: entry.rawIndex,
        rawTitle: displayPath,
        message: `Could not determine a valid title for '${displayPath}'.`,
      });
      continue;
    }

    // Optional URL from frontmatter (`url`, `source`, `link`) — strictly http/https validated
    const rawUrl = readFrontmatterString(frontmatter, ["url", "source", "link"]);
    let url: string | null = null;
    let normalizedUrl: string | null = null;
    let domain: string | null = null;
    if (rawUrl) {
      const sanitized = sanitizeHttpUrl(rawUrl);
      if (sanitized.ok) {
        url = sanitized.url;
        normalizedUrl = sanitized.normalizedUrl;
        domain = sanitized.domain;
      } else {
        errors.push({
          index: entry.rawIndex,
          rawTitle: title,
          rawUrl,
          message: `Ignored invalid frontmatter URL in '${displayPath}': ${sanitized.reason}`,
        });
      }
    }

    // Tags: frontmatter tags + inline `#tags`
    const itemTagSet = new Map<string, string>();
    const fmTags = readFrontmatterStringList(frontmatter, ["tags", "tag"]);
    for (const rawTag of fmTags) {
      const normalized = normalizeObsidianTag(rawTag);
      if (!normalized) continue;
      const slug = slugifyName(normalized);
      if (!itemTagSet.has(slug)) {
        itemTagSet.set(slug, normalized);
      }
    }
    if (extractInlineTags) {
      for (const inlineTag of extractInlineObsidianTags(body)) {
        const slug = slugifyName(inlineTag);
        if (!itemTagSet.has(slug)) {
          itemTagSet.set(slug, inlineTag);
        }
      }
    }
    const itemTags: string[] = [];
    for (const [slug, name] of itemTagSet.entries()) {
      itemTags.push(name);
      if (!tagMap.has(slug)) {
        tagMap.set(slug, { name, slug, color: null });
      }
    }

    // Collections: nested folders + optional frontmatter `collection` / `collections`
    const itemCollections: string[] = [];
    if (preserveFolders && folderSegments.length > 0) {
      const fullPath = registerCollectionPath(folderSegments);
      if (fullPath) {
        itemCollections.push(fullPath);
      }
    }
    const fmCollections = readFrontmatterStringList(frontmatter, ["collections", "collection"]);
    for (const colRef of fmCollections) {
      const parts = colRef
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean);
      const fullPath = registerCollectionPath(parts);
      if (fullPath && !itemCollections.includes(fullPath)) {
        itemCollections.push(fullPath);
      }
    }

    const wikilinks = extractObsidianWikilinks(body);
    const attachmentRefs = extractMarkdownAttachmentReferences(body);
    const aliases = readFrontmatterStringList(frontmatter, ["aliases", "alias"]);
    const processedBody = convertWikilinks ? convertWikilinksToReadableMarkdown(body) : body;
    const finalContent = processedBody.slice(0, MAX_CONTENT_LENGTH);

    const fmDescription = readFrontmatterString(frontmatter, ["description", "summary", "excerpt"]);
    const description =
      (fmDescription || extractDescriptionExcerpt(body) || null)?.slice(
        0,
        MAX_DESCRIPTION_LENGTH,
      ) ?? null;

    const explicitType = normalizeResourceTypeSlug(
      readFrontmatterString(frontmatter, ["resourceType", "resource_type", "type"]),
    );
    const resourceType = explicitType ?? "note";

    const favorite = readFrontmatterBoolean(frontmatter, [
      "favorite",
      "isFavorite",
      "starred",
      "pinned",
    ]);
    const archived = readFrontmatterBoolean(frontmatter, ["archived", "isArchived", "archive"]);

    const createdAt =
      parseIsoTimestamp(frontmatter.created ?? frontmatter.date ?? frontmatter.created_at) ??
      (entry.lastModified ? new Date(entry.lastModified).toISOString() : null);
    const updatedAt =
      parseIsoTimestamp(frontmatter.updated ?? frontmatter.modified ?? frontmatter.updated_at) ??
      (entry.lastModified ? new Date(entry.lastModified).toISOString() : createdAt);

    const obsidianMeta: Record<string, unknown> = {
      vaultPath: displayPath,
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(wikilinks.length > 0 ? { wikilinks } : {}),
      ...(attachmentRefs.length > 0
        ? {
            attachmentRefs: attachmentRefs.map((ref) => ({
              target: ref.target,
              alt: ref.alt,
              isEmbed: ref.isEmbed,
            })),
          }
        : {}),
    };

    const metadata: Record<string, unknown> = {
      importSource: input.format,
      obsidian: obsidianMeta,
      ...(Object.keys(frontmatter).length > 0 ? { frontmatter } : {}),
    };

    items.push({
      index: entry.rawIndex,
      title,
      url,
      normalizedUrl,
      domain,
      description,
      content: finalContent.length > 0 ? finalContent : null,
      resourceType,
      hasExplicitResourceType: Boolean(explicitType),
      faviconUrl: null,
      collections: itemCollections,
      tags: itemTags,
      isFavorite: favorite.value,
      hasExplicitFavorite: favorite.explicit,
      isArchived: archived.value,
      hasExplicitArchived: archived.explicit,
      metadata,
      createdAt,
      updatedAt,
    });
  }

  return {
    format: input.format,
    total: normalizedEntries.length,
    items,
    collections: Array.from(collectionMap.values()),
    tags: Array.from(tagMap.values()),
    errors,
  };
}

/**
 * Extracts Markdown (`.md`/`.markdown`) notes safely from a standard PKZIP archive buffer
 * using Node's built-in `node:zlib` (zero third-party dependencies).
 * Enforces strict zip-bomb caps, max file count, UTF-8 validity, and path-traversal guards.
 */
export function extractMarkdownFilesFromZipBuffer(zipBuffer: Buffer): ExtractZipResult {
  if (zipBuffer.byteLength === 0) {
    throw new ApiServiceError("VALIDATION_ERROR", "Uploaded ZIP archive is empty.");
  }
  if (zipBuffer.byteLength > MAX_ZIP_BYTES) {
    throw new ApiServiceError(
      "PAYLOAD_TOO_LARGE",
      `ZIP archive exceeds maximum allowed size of ${Math.round(MAX_ZIP_BYTES / (1024 * 1024))} MB.`,
    );
  }
  // Verify PKZIP local file header or empty-archive EOCD signature
  if (
    zipBuffer.byteLength < 22 ||
    zipBuffer[0] !== 0x50 ||
    zipBuffer[1] !== 0x4b ||
    (zipBuffer[2] !== 0x03 && zipBuffer[2] !== 0x05)
  ) {
    throw new ApiServiceError("VALIDATION_ERROR", "Uploaded file is not a valid ZIP archive.");
  }

  // Locate End of Central Directory record (0x06054b50) scanning backwards from end
  const maxCommentLen = Math.min(65_535, zipBuffer.byteLength - 22);
  let eocdOffset = -1;
  for (
    let pos = zipBuffer.byteLength - 22;
    pos >= zipBuffer.byteLength - 22 - maxCommentLen;
    pos -= 1
  ) {
    if (zipBuffer.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new ApiServiceError(
      "VALIDATION_ERROR",
      "Corrupted ZIP archive: missing central directory.",
    );
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (centralDirOffset + centralDirSize > zipBuffer.byteLength) {
    throw new ApiServiceError(
      "VALIDATION_ERROR",
      "Corrupted ZIP archive: central directory out of bounds.",
    );
  }

  const files: ObsidianVaultFileInputDto[] = [];
  const attachments: VaultAttachmentInput[] = [];
  const warnings: string[] = [];
  let selectedFilesCount = 0;
  let skippedSystemOrBinaryCount = 0;
  let totalExtractedBytes = 0;
  let cursor = centralDirOffset;
  const decoder = new TextDecoder("utf-8", { fatal: true });

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBuffer.byteLength || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ApiServiceError("VALIDATION_ERROR", "Corrupted ZIP central directory entry.");
    }

    const compressionMethod = zipBuffer.readUInt16LE(cursor + 10);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const fileNameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const rawFileName = zipBuffer.subarray(nameStart, nameStart + fileNameLen).toString("utf8");
    cursor = nameStart + fileNameLen + extraLen + commentLen;

    // Skip directories
    if (rawFileName.endsWith("/")) {
      continue;
    }

    selectedFilesCount += 1;

    // Reject path traversal / ZIP Slip explicitly
    const normalized = rawFileName.replaceAll("\\", "/");
    if (
      normalized.includes("\0") ||
      normalized.startsWith("/") ||
      /^[a-zA-Z]:/.test(normalized) ||
      normalized.split("/").includes("..")
    ) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        `ZIP archive contains an unsafe path '${rawFileName}'.`,
      );
    }

    const safePath = normalizeRelativeVaultPath(normalized);
    if (!safePath) {
      skippedSystemOrBinaryCount += 1;
      continue;
    }

    const isMd = isMarkdownFilePath(safePath);
    const ext = getLowerFileExtension(safePath);
    const isCandidateAttachment = !isMd && ALLOWED_ATTACHMENT_EXTENSIONS.has(ext);

    if (!isMd && !isCandidateAttachment) {
      skippedSystemOrBinaryCount += 1;
      if (warnings.length < 50) {
        warnings.push(`Skipped unsupported file '${safePath}'.`);
      }
      continue;
    }

    if (isMd && files.length >= MAX_VAULT_FILES) {
      throw new ApiServiceError(
        "BAD_REQUEST",
        `Obsidian vault exceeds maximum allowed limit of ${MAX_VAULT_FILES} Markdown notes.`,
      );
    }

    if (isCandidateAttachment && attachments.length >= MAX_VAULT_ATTACHMENTS) {
      skippedSystemOrBinaryCount += 1;
      if (warnings.length < 50) {
        warnings.push(
          `Skipped attachment '${safePath}': exceeded maximum limit of ${MAX_VAULT_ATTACHMENTS} attachments.`,
        );
      }
      continue;
    }

    const singleLimit = isMd ? MAX_SINGLE_MARKDOWN_BYTES : MAX_SINGLE_ATTACHMENT_BYTES;
    if (uncompressedSize > singleLimit) {
      if (isMd) {
        throw new ApiServiceError(
          "PAYLOAD_TOO_LARGE",
          `Markdown note '${safePath}' exceeds maximum allowed size of ${Math.round(MAX_SINGLE_MARKDOWN_BYTES / 1024)} KB.`,
        );
      }
      skippedSystemOrBinaryCount += 1;
      if (warnings.length < 50) {
        warnings.push(
          `Skipped oversized attachment '${safePath}' (> ${Math.round(MAX_SINGLE_ATTACHMENT_BYTES / (1024 * 1024))} MB).`,
        );
      }
      continue;
    }

    if (totalExtractedBytes + uncompressedSize > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new ApiServiceError(
        "PAYLOAD_TOO_LARGE",
        `Extracted vault content exceeds maximum allowed limit of ${Math.round(MAX_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB.`,
      );
    }

    if (
      localHeaderOffset + 30 > zipBuffer.byteLength ||
      zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        `Corrupted ZIP entry header for '${safePath}'.`,
      );
    }

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuffer.byteLength) {
      throw new ApiServiceError("VALIDATION_ERROR", `Corrupted ZIP entry data for '${safePath}'.`);
    }

    const compressedSlice = zipBuffer.subarray(dataStart, dataEnd);
    let rawBytes: Buffer;
    if (compressionMethod === 0) {
      rawBytes = compressedSlice;
    } else if (compressionMethod === 8) {
      try {
        rawBytes = inflateRawSync(compressedSlice, {
          maxOutputLength: singleLimit + 1,
        });
      } catch {
        throw new ApiServiceError(
          "VALIDATION_ERROR",
          `Unable to decompress '${safePath}' from ZIP archive (possible zip bomb or corrupted data).`,
        );
      }
    } else {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        `Unsupported ZIP compression method (${compressionMethod}) for '${safePath}'.`,
      );
    }

    if (rawBytes.byteLength > singleLimit) {
      throw new ApiServiceError(
        "PAYLOAD_TOO_LARGE",
        `Decompressed file '${safePath}' exceeds allowed size limit.`,
      );
    }

    totalExtractedBytes += rawBytes.byteLength;
    if (totalExtractedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new ApiServiceError(
        "PAYLOAD_TOO_LARGE",
        `Extracted vault content exceeds maximum allowed limit of ${Math.round(MAX_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB.`,
      );
    }

    if (isMd) {
      // Reject binary files masquerading with a `.md` extension
      if (rawBytes.includes(0x00)) {
        skippedSystemOrBinaryCount += 1;
        if (warnings.length < 50) {
          warnings.push(`Skipped binary file masquerading as Markdown '${safePath}'.`);
        }
        continue;
      }

      let textContent: string;
      try {
        textContent = decoder.decode(rawBytes);
      } catch {
        skippedSystemOrBinaryCount += 1;
        if (warnings.length < 50) {
          warnings.push(`Skipped non-UTF-8 Markdown file '${safePath}'.`);
        }
        continue;
      }

      files.push({
        path: safePath,
        content: textContent,
      });
    } else {
      attachments.push({
        path: safePath,
        payload: rawBytes,
      });
    }
  }

  return { files, attachments, selectedFilesCount, skippedSystemOrBinaryCount, warnings };
}
