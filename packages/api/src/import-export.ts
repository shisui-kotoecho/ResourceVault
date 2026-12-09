import { createHash } from "node:crypto";
import { WorkspaceAuthorizationService } from "@rv/auth";
import { getServerEnv } from "@rv/config";
import {
  and,
  asc,
  desc,
  eq,
  generateId,
  getDatabase,
  isNull,
  or,
  schema,
  sql,
  type Database,
} from "@rv/database";
import {
  inspectFileMagicBytes,
  LocalStorageProvider,
  sanitizeAttachmentFilename,
  StorageError,
  type StorageProvider,
} from "@rv/storage";
import {
  ALL_IMPORT_FORMATS,
  DUPLICATE_POLICIES,
  IMPORT_EXPORT_FORMATS,
  RESOURCE_VIEWS,
  TAG_TONES,
  type ActorContext,
  type DuplicatePolicy,
  type ExportWorkspaceOptionsDto,
  type ExportWorkspaceResultDto,
  type ImportErrorItemDto,
  type ImportExecuteResultDto,
  type ImportExportFormat,
  type ImportFormat,
  type ImportPreviewItemDto,
  type ImportPreviewResultDto,
  type ObsidianImportOptionsDto,
  type ObsidianVaultFileInputDto,
  type ResourceView,
  type TagTone,
} from "@rv/types";
import { ApiServiceError } from "./errors";
import {
  normalizeUrlForDeduplication,
  parseImportContent,
  serializeCsv,
  serializeNetscapeHtml,
  serializeResourceVaultJson,
  slugifyName,
  type ExportableResourceItem,
  type ParsedImportCollection,
  type ParsedImportItem,
  type ParsedImportResult,
  type ParsedImportTag,
  type ResourceVaultExportCollection,
  type ResourceVaultExportTag,
} from "./import-export-parsers";
import {
  parseMarkdownOrObsidianImport,
  resolveRelativeVaultTarget,
  rewriteMarkdownAttachmentReferences,
  type ObsidianWikilinkRef,
  type VaultAttachmentInput,
} from "./markdown-obsidian-parser";
import { recordAuditLog, recordSyncChange } from "./workspaces";

const MAX_IMPORT_CONTENT_CHARS = 10_000_000;
const MAX_IMPORT_ITEMS = 5_000;
const MAX_PREVIEW_SAMPLE_ITEMS = 25;
const MAX_REPORTED_ERRORS = 200;

const FORMAT_SET = new Set<string>(IMPORT_EXPORT_FORMATS);
const IMPORT_FORMAT_SET = new Set<string>(ALL_IMPORT_FORMATS);
const POLICY_SET = new Set<string>(DUPLICATE_POLICIES);
const VIEW_SET = new Set<string>(RESOURCE_VIEWS);
const TAG_TONE_SET = new Set<string>(TAG_TONES);
const AUTO_TAG_TONES: readonly TagTone[] = ["blue", "purple", "cyan", "emerald", "amber", "rose"];

export interface ImportServiceInput {
  readonly format: ImportFormat;
  readonly content?: string;
  readonly filename?: string;
  readonly files?: readonly ObsidianVaultFileInputDto[];
  readonly attachments?: readonly VaultAttachmentInput[];
  readonly selectedFilesCount?: number;
  readonly warnings?: readonly string[];
  readonly options?: ObsidianImportOptionsDto;
  readonly duplicatePolicy?: DuplicatePolicy;
}

interface ExistingResourceSnapshot {
  readonly id: string;
  readonly title: string;
  readonly url: string | null;
  readonly normalizedUrl: string | null;
  readonly domain: string | null;
  readonly description: string | null;
  readonly content: string | null;
  readonly resourceTypeId: string;
  readonly faviconUrl: string | null;
  readonly isFavorite: boolean;
  readonly isArchived: boolean;
  readonly archivedAt: Date | null;
  readonly version: number;
  readonly metadata: Record<string, unknown>;
}

interface CollectionLookupEntry {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly parentId: string | null;
  readonly fullPath: string;
}

interface PlannedItemAction {
  readonly item: ParsedImportItem;
  readonly isDuplicate: boolean;
  readonly action: "create" | "update" | "skip" | "create_duplicate";
  readonly existingResourceId: string | null;
}

function assertValidFormat(format: unknown): ImportExportFormat {
  if (typeof format !== "string" || !FORMAT_SET.has(format)) {
    throw new ApiServiceError(
      "VALIDATION_ERROR",
      `Unsupported export format '${String(format)}'. Expected one of: ${IMPORT_EXPORT_FORMATS.join(", ")}.`,
    );
  }
  return format as ImportExportFormat;
}

function assertValidImportFormat(format: unknown): ImportFormat {
  if (typeof format !== "string" || !IMPORT_FORMAT_SET.has(format)) {
    throw new ApiServiceError(
      "VALIDATION_ERROR",
      `Unsupported import format '${String(format)}'. Expected one of: ${ALL_IMPORT_FORMATS.join(", ")}.`,
    );
  }
  return format as ImportFormat;
}

function parseImportServiceInput(
  format: ImportFormat,
  input: ImportServiceInput,
): ParsedImportResult {
  if (format === "markdown" || format === "obsidian") {
    const hasFiles = Array.isArray(input.files) && input.files.length > 0;
    const hasContent = typeof input.content === "string" && input.content.trim().length > 0;
    if (!hasFiles && !hasContent) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        "Markdown or Obsidian import requires at least one note file or Markdown content.",
      );
    }
    if (typeof input.content === "string" && input.content.length > MAX_IMPORT_CONTENT_CHARS) {
      throw new ApiServiceError(
        "BAD_REQUEST",
        `Import content exceeds maximum allowed size of ${MAX_IMPORT_CONTENT_CHARS} characters.`,
      );
    }
    return parseMarkdownOrObsidianImport({
      format,
      content: input.content,
      filename: input.filename,
      files: input.files,
      options: input.options,
    });
  }

  const content = assertValidImportContent(input.content);
  return parseImportContent(format, content);
}

function extractObsidianVaultPath(metadata: Record<string, unknown> | undefined): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const obs = metadata.obsidian;
  if (!obs || typeof obs !== "object" || Array.isArray(obs)) return null;
  const vp = (obs as Record<string, unknown>).vaultPath;
  return typeof vp === "string" && vp.trim().length > 0 ? vp.trim().toLowerCase() : null;
}

function extractObsidianWikilinksCount(metadata: Record<string, unknown> | undefined): number {
  if (!metadata || typeof metadata !== "object") return 0;
  const obs = metadata.obsidian;
  if (!obs || typeof obs !== "object" || Array.isArray(obs)) return 0;
  const links = (obs as Record<string, unknown>).wikilinks;
  return Array.isArray(links) ? links.length : 0;
}

function extractObsidianWikilinksList(
  metadata: Record<string, unknown> | undefined,
): ObsidianWikilinkRef[] {
  if (!metadata || typeof metadata !== "object") return [];
  const obs = metadata.obsidian;
  if (!obs || typeof obs !== "object" || Array.isArray(obs)) return [];
  const links = (obs as Record<string, unknown>).wikilinks;
  if (!Array.isArray(links)) return [];
  return links.filter(
    (entry): entry is ObsidianWikilinkRef =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as ObsidianWikilinkRef).target === "string",
  );
}

interface StoredAttachmentRefHint {
  readonly target: string;
  readonly alt: string | null;
  readonly isEmbed: boolean;
}

function extractObsidianAttachmentRefs(
  metadata: Record<string, unknown> | undefined,
): StoredAttachmentRefHint[] {
  if (!metadata || typeof metadata !== "object") return [];
  const obs = metadata.obsidian;
  if (!obs || typeof obs !== "object" || Array.isArray(obs)) return [];
  const refs = (obs as Record<string, unknown>).attachmentRefs;
  if (!Array.isArray(refs)) return [];
  return refs.filter(
    (entry): entry is StoredAttachmentRefHint =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as StoredAttachmentRefHint).target === "string",
  );
}

function extractObsidianAliases(metadata: Record<string, unknown> | undefined): string[] {
  if (!metadata || typeof metadata !== "object") return [];
  const obs = metadata.obsidian;
  if (!obs || typeof obs !== "object" || Array.isArray(obs)) return [];
  const aliases = (obs as Record<string, unknown>).aliases;
  if (!Array.isArray(aliases)) return [];
  return aliases.filter((a): a is string => typeof a === "string" && a.trim().length > 0);
}

function stripMdExtension(vaultPath: string): string {
  return vaultPath
    .replace(/\.(?:md|markdown)$/i, "")
    .trim()
    .toLowerCase();
}

function collectFolderStructureFromItems(items: readonly ParsedImportItem[]): string[] {
  const folders = new Set<string>();
  for (const item of items) {
    const obs = item.metadata.obsidian;
    if (!obs || typeof obs !== "object" || Array.isArray(obs)) continue;
    const rawPath = (obs as Record<string, unknown>).vaultPath;
    if (typeof rawPath !== "string" || !rawPath.includes("/")) continue;
    const parts = rawPath.split("/").slice(0, -1).filter(Boolean);
    for (let depth = 1; depth <= parts.length; depth += 1) {
      folders.add(parts.slice(0, depth).join(" / "));
    }
  }
  return Array.from(folders).sort((a, b) => a.localeCompare(b));
}

interface VaultAttachmentIndex {
  readonly byPath: Map<string, VaultAttachmentInput>;
  readonly byBasename: Map<string, VaultAttachmentInput>;
}

function detectCommonVaultRootPrefix(
  files: readonly ObsidianVaultFileInputDto[] | undefined,
): string | null {
  if (!files || files.length <= 1) return null;
  const cleaned = files
    .map((f) => f.path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, ""))
    .filter((p) => p.includes("/"));
  if (cleaned.length !== files.length) return null;
  const firstRoot = cleaned[0]!.split("/")[0];
  if (!firstRoot) return null;
  return cleaned.every((p) => p.startsWith(`${firstRoot}/`)) ? `${firstRoot}/` : null;
}

function indexVaultAttachments(
  attachments: readonly VaultAttachmentInput[] | undefined,
  files: readonly ObsidianVaultFileInputDto[] | undefined,
): VaultAttachmentIndex {
  const byPath = new Map<string, VaultAttachmentInput>();
  const byBasename = new Map<string, VaultAttachmentInput>();
  if (!attachments || attachments.length === 0) {
    return { byPath, byBasename };
  }

  const rootPrefix = detectCommonVaultRootPrefix(files)?.toLowerCase() ?? null;
  for (const att of attachments) {
    let normalized = att.path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
    if (!normalized) continue;
    let lower = normalized.toLowerCase();
    if (rootPrefix && lower.startsWith(rootPrefix)) {
      normalized = normalized.slice(rootPrefix.length);
      lower = normalized.toLowerCase();
    }
    const entry: VaultAttachmentInput = { ...att, path: normalized };
    if (!byPath.has(lower)) {
      byPath.set(lower, entry);
    }
    const base = lower.split("/").pop();
    if (base && !byBasename.has(base)) {
      byBasename.set(base, entry);
    }
  }
  return { byPath, byBasename };
}

function resolveAttachmentForNote(
  noteVaultPath: string,
  rawTarget: string,
  attIndex: VaultAttachmentIndex,
): VaultAttachmentInput | undefined {
  const relativeResolved = resolveRelativeVaultTarget(noteVaultPath, rawTarget);
  if (relativeResolved) {
    const exactRel = attIndex.byPath.get(relativeResolved);
    if (exactRel) return exactRel;
  }
  const direct = rawTarget
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .trim()
    .toLowerCase();
  const exactDirect = attIndex.byPath.get(direct);
  if (exactDirect) return exactDirect;
  const base = direct.split("/").pop();
  return base ? attIndex.byBasename.get(base) : undefined;
}

interface NoteLinkTarget {
  readonly resourceId: string;
  readonly vaultPath: string;
  readonly title: string;
}

interface ObsidianNoteIndex {
  readonly byPathNoExt: Map<string, NoteLinkTarget>;
  readonly byBasenameNoExt: Map<string, NoteLinkTarget>;
  readonly byAlias: Map<string, NoteLinkTarget>;
}

function buildObsidianNoteIndex(
  entries: readonly {
    readonly resourceId: string;
    readonly title: string;
    readonly metadata: Record<string, unknown>;
  }[],
): ObsidianNoteIndex {
  const byPathNoExt = new Map<string, NoteLinkTarget>();
  const byBasenameNoExt = new Map<string, NoteLinkTarget>();
  const byAlias = new Map<string, NoteLinkTarget>();

  for (const entry of entries) {
    const vaultPath = extractObsidianVaultPath(entry.metadata);
    if (!vaultPath) continue;
    const target: NoteLinkTarget = {
      resourceId: entry.resourceId,
      vaultPath,
      title: entry.title,
    };
    const pathNoExt = stripMdExtension(vaultPath);
    if (pathNoExt && !byPathNoExt.has(pathNoExt)) {
      byPathNoExt.set(pathNoExt, target);
    }
    const basenameNoExt = pathNoExt.split("/").pop();
    if (basenameNoExt && !byBasenameNoExt.has(basenameNoExt)) {
      byBasenameNoExt.set(basenameNoExt, target);
    }
    const titleKey = entry.title.trim().toLowerCase();
    if (titleKey && !byAlias.has(titleKey)) {
      byAlias.set(titleKey, target);
    }
    for (const alias of extractObsidianAliases(entry.metadata)) {
      const aliasKey = alias.trim().toLowerCase();
      if (aliasKey && !byAlias.has(aliasKey)) {
        byAlias.set(aliasKey, target);
      }
    }
  }
  return { byPathNoExt, byBasenameNoExt, byAlias };
}

function resolveObsidianWikilinks(
  wikilinks: readonly ObsidianWikilinkRef[],
  noteVaultPath: string,
  noteIndex: ObsidianNoteIndex,
): {
  readonly resolvedLinks: readonly ObsidianWikilinkRef[];
  readonly resolvedCount: number;
  readonly unresolvedCount: number;
} {
  let resolvedCount = 0;
  let unresolvedCount = 0;

  const resolvedLinks = wikilinks.map((link) => {
    const cleanedTarget = stripMdExtension(link.target.replaceAll("\\", "/").replace(/^\/+/, ""));
    const relResolved = resolveRelativeVaultTarget(noteVaultPath, link.target);
    const relNoExt = relResolved ? stripMdExtension(relResolved) : null;
    const basename = cleanedTarget.split("/").pop() ?? cleanedTarget;

    const match =
      (relNoExt ? noteIndex.byPathNoExt.get(relNoExt) : undefined) ??
      noteIndex.byPathNoExt.get(cleanedTarget) ??
      noteIndex.byBasenameNoExt.get(basename) ??
      noteIndex.byAlias.get(cleanedTarget);

    if (match) {
      resolvedCount += 1;
      return {
        ...link,
        resolved: true,
        targetResourceId: match.resourceId,
        targetVaultPath: match.vaultPath,
      };
    }

    unresolvedCount += 1;
    return {
      ...link,
      resolved: false,
      targetResourceId: null,
      targetVaultPath: null,
    };
  });

  return { resolvedLinks, resolvedCount, unresolvedCount };
}

function resolveDuplicatePolicy(policy: unknown): DuplicatePolicy {
  if (policy === undefined) {
    return "skip";
  }
  if (typeof policy !== "string" || !POLICY_SET.has(policy)) {
    throw new ApiServiceError(
      "VALIDATION_ERROR",
      `Unsupported duplicatePolicy '${String(policy)}'. Expected one of: ${DUPLICATE_POLICIES.join(", ")}.`,
    );
  }
  return policy as DuplicatePolicy;
}

function resolveExportView(view: unknown): ResourceView {
  if (view === undefined) {
    return "all";
  }
  if (typeof view !== "string" || !VIEW_SET.has(view)) {
    throw new ApiServiceError(
      "VALIDATION_ERROR",
      `Unsupported export view '${String(view)}'. Expected one of: ${RESOURCE_VIEWS.join(", ")}.`,
    );
  }
  return view as ResourceView;
}

function assertValidImportContent(content: unknown): string {
  if (typeof content !== "string" || content.length === 0) {
    throw new ApiServiceError("VALIDATION_ERROR", "Import content must be a non-empty string.");
  }
  if (content.length > MAX_IMPORT_CONTENT_CHARS) {
    throw new ApiServiceError(
      "BAD_REQUEST",
      `Import content exceeds maximum allowed size of ${MAX_IMPORT_CONTENT_CHARS} characters.`,
    );
  }
  return content;
}

function pickToneForSlug(slug: string, preferred: string | null): TagTone {
  if (preferred && TAG_TONE_SET.has(preferred)) {
    return preferred as TagTone;
  }
  let hash = 0;
  for (let i = 0; i < slug.length; i += 1) {
    hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  }
  return AUTO_TAG_TONES[hash % AUTO_TAG_TONES.length] ?? "blue";
}

function resolveSafeCollectionColor(preferred: string | null): TagTone {
  if (preferred && TAG_TONE_SET.has(preferred)) {
    return preferred as TagTone;
  }
  return "neutral";
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function sanitizeFilenameSlug(slug: string): string {
  const cleaned = slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : "workspace";
}

function buildCollectionFullPaths(
  rows: readonly {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly parentId: string | null;
  }[],
): Map<string, string> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const memo = new Map<string, string>();

  const resolvePath = (id: string, visited: Set<string>): string => {
    const cached = memo.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const row = byId.get(id);
    if (!row) {
      return "";
    }
    if (!row.parentId || visited.has(row.parentId)) {
      memo.set(id, row.name);
      return row.name;
    }
    visited.add(id);
    const parentPath = resolvePath(row.parentId, visited);
    const fullPath = parentPath ? `${parentPath} / ${row.name}` : row.name;
    memo.set(id, fullPath);
    return fullPath;
  };

  for (const row of rows) {
    resolvePath(row.id, new Set<string>());
  }
  return memo;
}

class CollectionIndex {
  private readonly byId = new Map<string, CollectionLookupEntry>();
  private readonly byFullPathLower = new Map<string, CollectionLookupEntry>();
  private readonly byNameLower = new Map<string, CollectionLookupEntry>();
  private readonly bySlug = new Map<string, CollectionLookupEntry>();
  private readonly byParentAndSlug = new Map<string, CollectionLookupEntry>();

  constructor(
    rows: readonly {
      readonly id: string;
      readonly name: string;
      readonly slug: string;
      readonly parentId: string | null;
    }[],
  ) {
    const fullPaths = buildCollectionFullPaths(rows);
    for (const row of rows) {
      this.register({
        id: row.id,
        name: row.name,
        slug: row.slug,
        parentId: row.parentId,
        fullPath: fullPaths.get(row.id) ?? row.name,
      });
    }
  }

  register(entry: CollectionLookupEntry): void {
    this.byId.set(entry.id, entry);
    this.byFullPathLower.set(entry.fullPath.toLowerCase(), entry);
    if (!this.byNameLower.has(entry.name.toLowerCase())) {
      this.byNameLower.set(entry.name.toLowerCase(), entry);
    }
    if (!this.bySlug.has(entry.slug)) {
      this.bySlug.set(entry.slug, entry);
    }
    this.byParentAndSlug.set(`${entry.parentId ?? ""}::${entry.slug}`, entry);
  }

  findByReference(reference: string): CollectionLookupEntry | undefined {
    const trimmed = reference.trim();
    if (!trimmed) {
      return undefined;
    }
    const lower = trimmed.toLowerCase();
    return (
      this.byFullPathLower.get(lower) ??
      this.byNameLower.get(lower) ??
      this.bySlug.get(slugifyName(trimmed))
    );
  }

  findByParentAndSlug(parentId: string | null, slug: string): CollectionLookupEntry | undefined {
    return this.byParentAndSlug.get(`${parentId ?? ""}::${slug}`);
  }

  findBySlug(slug: string): CollectionLookupEntry | undefined {
    return this.bySlug.get(slug);
  }

  getById(id: string): CollectionLookupEntry | undefined {
    return this.byId.get(id);
  }
}

function buildResourceLookupMaps(rows: readonly ExistingResourceSnapshot[]): {
  readonly byUrl: Map<string, ExistingResourceSnapshot>;
  readonly byVaultPath: Map<string, ExistingResourceSnapshot>;
  readonly byTitleWithoutUrl: Map<string, ExistingResourceSnapshot>;
} {
  const byUrl = new Map<string, ExistingResourceSnapshot>();
  const byVaultPath = new Map<string, ExistingResourceSnapshot>();
  const byTitleWithoutUrl = new Map<string, ExistingResourceSnapshot>();

  for (const row of rows) {
    if (row.normalizedUrl) {
      if (!byUrl.has(row.normalizedUrl)) {
        byUrl.set(row.normalizedUrl, row);
      }
    }
    if (row.url) {
      const canonical = normalizeUrlForDeduplication(row.url);
      if (canonical && !byUrl.has(canonical)) {
        byUrl.set(canonical, row);
      }
    }
    const vaultPath = extractObsidianVaultPath(row.metadata);
    if (vaultPath && !byVaultPath.has(vaultPath)) {
      byVaultPath.set(vaultPath, row);
    }
    if (!row.url && !row.normalizedUrl) {
      const titleKey = row.title.trim().toLowerCase();
      if (titleKey && !byTitleWithoutUrl.has(titleKey)) {
        byTitleWithoutUrl.set(titleKey, row);
      }
    }
  }

  return { byUrl, byVaultPath, byTitleWithoutUrl };
}

function planImportItems(
  items: readonly ParsedImportItem[],
  existingRows: readonly ExistingResourceSnapshot[],
  duplicatePolicy: DuplicatePolicy,
): {
  readonly planned: readonly PlannedItemAction[];
  readonly duplicateCount: number;
} {
  const { byUrl, byVaultPath, byTitleWithoutUrl } = buildResourceLookupMaps(existingRows);
  const seenBatchUrls = new Set<string>();
  const seenBatchVaultPaths = new Set<string>();
  const seenBatchTitles = new Set<string>();

  const planned: PlannedItemAction[] = [];
  let duplicateCount = 0;

  for (const item of items) {
    let existing: ExistingResourceSnapshot | undefined;
    let isDuplicate = false;
    const vaultPath = extractObsidianVaultPath(item.metadata);

    if (item.normalizedUrl) {
      existing = byUrl.get(item.normalizedUrl);
      if (existing || seenBatchUrls.has(item.normalizedUrl)) {
        isDuplicate = true;
      }
    } else if (vaultPath) {
      existing =
        byVaultPath.get(vaultPath) ?? byTitleWithoutUrl.get(item.title.trim().toLowerCase());
      if (
        existing ||
        seenBatchVaultPaths.has(vaultPath) ||
        seenBatchTitles.has(item.title.trim().toLowerCase())
      ) {
        isDuplicate = true;
      }
    } else {
      const titleKey = item.title.trim().toLowerCase();
      existing = byTitleWithoutUrl.get(titleKey);
      if (existing || seenBatchTitles.has(titleKey)) {
        isDuplicate = true;
      }
    }

    if (isDuplicate) {
      duplicateCount += 1;
      planned.push({
        item,
        isDuplicate: true,
        action: duplicatePolicy,
        existingResourceId: existing?.id ?? null,
      });
    } else {
      planned.push({
        item,
        isDuplicate: false,
        action: "create",
        existingResourceId: null,
      });
      if (item.normalizedUrl) {
        seenBatchUrls.add(item.normalizedUrl);
      } else {
        if (vaultPath) {
          seenBatchVaultPaths.add(vaultPath);
        }
        seenBatchTitles.add(item.title.trim().toLowerCase());
      }
    }
  }

  return { planned, duplicateCount };
}

function collectPendingCollectionsAndTags(
  parsed: ParsedImportResult,
  planned: readonly PlannedItemAction[],
  collectionIndex: CollectionIndex,
  existingTagSlugs: ReadonlySet<string>,
): {
  readonly collectionsToCreate: readonly ParsedImportCollection[];
  readonly tagsToCreate: readonly ParsedImportTag[];
} {
  const activeCollectionRefs = new Set<string>();
  const skippedCollectionRefs = new Set<string>();
  const activeTagSlugs = new Set<string>();
  const skippedTagSlugs = new Set<string>();

  for (const entry of planned) {
    const targetColSet = entry.action === "skip" ? skippedCollectionRefs : activeCollectionRefs;
    const targetTagSet = entry.action === "skip" ? skippedTagSlugs : activeTagSlugs;
    for (const colName of entry.item.collections) {
      targetColSet.add(colName.toLowerCase());
      targetColSet.add(slugifyName(colName));
    }
    for (const tagName of entry.item.tags) {
      targetTagSet.add(slugifyName(tagName));
    }
  }

  const collectionsToCreate: ParsedImportCollection[] = [];
  const plannedColKeys = new Set<string>();

  for (const col of parsed.collections) {
    const nameLower = col.name.toLowerCase();
    const isReferencedByActive =
      activeCollectionRefs.has(nameLower) || activeCollectionRefs.has(col.slug);
    const isReferencedOnlyBySkipped =
      !isReferencedByActive &&
      (skippedCollectionRefs.has(nameLower) || skippedCollectionRefs.has(col.slug));

    // Do not create collections that are exclusively referenced by skipped duplicates.
    // Top-level JSON collections not tied to any skipped-only resource are preserved.
    if (isReferencedOnlyBySkipped) {
      continue;
    }

    const parentEntry = col.parentSlug ? collectionIndex.findBySlug(col.parentSlug) : undefined;
    const alreadyExists = col.parentSlug
      ? Boolean(parentEntry && collectionIndex.findByParentAndSlug(parentEntry.id, col.slug))
      : Boolean(collectionIndex.findByReference(col.name) ?? collectionIndex.findBySlug(col.slug));

    if (alreadyExists) {
      continue;
    }

    const key = `${col.parentSlug ?? ""}::${col.slug}`;
    if (!plannedColKeys.has(key)) {
      plannedColKeys.add(key);
      collectionsToCreate.push(col);
    }
  }

  // Ensure any ancestor collection referenced by a child collection to be created is included too
  let addedAncestor = true;
  while (addedAncestor) {
    addedAncestor = false;
    const parentSlugsNeeded = new Set(
      collectionsToCreate
        .map((c) => c.parentSlug)
        .filter((s): s is string => s !== null && !collectionIndex.findBySlug(s)),
    );
    if (parentSlugsNeeded.size === 0) {
      break;
    }
    for (const col of parsed.collections) {
      if (parentSlugsNeeded.has(col.slug)) {
        const key = `${col.parentSlug ?? ""}::${col.slug}`;
        if (!plannedColKeys.has(key)) {
          plannedColKeys.add(key);
          collectionsToCreate.unshift(col);
          addedAncestor = true;
        }
      }
    }
  }

  const tagsToCreate: ParsedImportTag[] = [];
  const plannedTagSlugs = new Set<string>();

  for (const tag of parsed.tags) {
    const isReferencedByActive = activeTagSlugs.has(tag.slug);
    const isReferencedOnlyBySkipped = !isReferencedByActive && skippedTagSlugs.has(tag.slug);
    if (isReferencedOnlyBySkipped) {
      continue;
    }
    if (existingTagSlugs.has(tag.slug) || plannedTagSlugs.has(tag.slug)) {
      continue;
    }
    plannedTagSlugs.add(tag.slug);
    tagsToCreate.push(tag);
  }

  return { collectionsToCreate, tagsToCreate };
}

function sortCollectionsParentsFirst(
  list: readonly ParsedImportCollection[],
): ParsedImportCollection[] {
  const remaining = [...list];
  const ordered: ParsedImportCollection[] = [];
  const availableSlugs = new Set<string>();

  let progressed = true;
  while (remaining.length > 0 && progressed) {
    progressed = false;
    for (let i = remaining.length - 1; i >= 0; i -= 1) {
      const candidate = remaining[i];
      if (!candidate) continue;
      const parentSatisfied =
        !candidate.parentSlug ||
        availableSlugs.has(candidate.parentSlug) ||
        !remaining.some((other) => other.slug === candidate.parentSlug);
      if (parentSatisfied) {
        ordered.push(candidate);
        availableSlugs.add(candidate.slug);
        remaining.splice(i, 1);
        progressed = true;
      }
    }
  }

  // Break any circular references by appending remaining nodes at root
  for (const leftover of remaining) {
    ordered.push({ ...leftover, parentSlug: null });
  }
  return ordered;
}

function resolveResourceTypeId(
  typeMap: ReadonlyMap<string, string>,
  requestedSlug: string,
  hasUrl: boolean,
): string {
  const direct = typeMap.get(requestedSlug);
  if (direct) {
    return direct;
  }

  const fallbackOrder = hasUrl ? ["bookmark", "website", "note"] : ["note", "bookmark", "website"];
  for (const candidate of fallbackOrder) {
    const found = typeMap.get(candidate);
    if (found) {
      return found;
    }
  }

  const firstAvailable = typeMap.values().next().value;
  if (firstAvailable) {
    return firstAvailable;
  }

  throw new ApiServiceError(
    "INTERNAL_ERROR",
    "No resource types are configured in the database. Run seedSystemResourceTypes first.",
  );
}

export class ImportExportService {
  private readonly db: Database;
  private readonly authz: WorkspaceAuthorizationService;
  private readonly storage: StorageProvider;

  constructor(
    db: Database = getDatabase(),
    authz?: WorkspaceAuthorizationService,
    storage?: StorageProvider,
  ) {
    this.db = db;
    this.authz = authz ?? new WorkspaceAuthorizationService(db);
    this.storage = storage ?? new LocalStorageProvider();
  }

  /**
   * Dry-run import preview. Enforces `resources:write` permission via WorkspaceAuthorizationService,
   * never mutates database state, and reports valid/invalid/duplicate counts, new collections/tags,
   * sample items, and item-level errors.
   */
  async previewImport(
    actor: ActorContext,
    workspaceId: string,
    input: ImportServiceInput,
  ): Promise<ImportPreviewResultDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const format = assertValidImportFormat(input.format);
    const duplicatePolicy = resolveDuplicatePolicy(input.duplicatePolicy);
    const parsed = parseImportServiceInput(format, input);
    if (parsed.items.length > MAX_IMPORT_ITEMS) {
      throw new ApiServiceError(
        "BAD_REQUEST",
        `Import contains ${parsed.items.length} resources, exceeding the maximum of ${MAX_IMPORT_ITEMS} per import.`,
      );
    }

    const [existingResources, existingCollections, existingTags] = await Promise.all([
      this.loadExistingWorkspaceResources(workspaceId),
      this.loadWorkspaceCollections(workspaceId),
      this.loadWorkspaceTags(workspaceId),
    ]);

    const { planned, duplicateCount } = planImportItems(
      parsed.items,
      existingResources,
      duplicatePolicy,
    );

    const collectionIndex = new CollectionIndex(existingCollections);
    const existingTagSlugs = new Set(existingTags.map((tag) => tag.slug));

    const { collectionsToCreate, tagsToCreate } = collectPendingCollectionsAndTags(
      parsed,
      planned,
      collectionIndex,
      existingTagSlugs,
    );

    const isMarkdownOrObsidian = format === "markdown" || format === "obsidian";
    const warnings: string[] = [...(input.warnings ?? [])];
    let detectedAttachmentCount = 0;
    let resolvedLinksCount = 0;
    let unresolvedLinksCount = 0;
    let folderStructure: string[] | undefined;

    const attIndex = isMarkdownOrObsidian
      ? indexVaultAttachments(input.attachments, input.files)
      : {
          byPath: new Map<string, VaultAttachmentInput>(),
          byBasename: new Map<string, VaultAttachmentInput>(),
        };

    const previewNoteIndex = isMarkdownOrObsidian
      ? buildObsidianNoteIndex([
          ...existingResources.map((r) => ({
            resourceId: r.id,
            title: r.title,
            metadata: r.metadata,
          })),
          ...parsed.items.map((item, idx) => ({
            resourceId: `preview:${idx}`,
            title: item.title,
            metadata: item.metadata,
          })),
        ])
      : null;

    if (isMarkdownOrObsidian) {
      folderStructure = collectFolderStructureFromItems(parsed.items);
      const maxAttBytes = getServerEnv().UPLOAD_MAX_FILE_BYTES;
      const validAttachmentPaths = new Set<string>();
      const warnedAttachmentPaths = new Set<string>();

      for (const item of parsed.items) {
        const vp = extractObsidianVaultPath(item.metadata) ?? "";
        const wikilinks = extractObsidianWikilinksList(item.metadata);
        if (previewNoteIndex && wikilinks.length > 0) {
          const linkRes = resolveObsidianWikilinks(wikilinks, vp, previewNoteIndex);
          resolvedLinksCount += linkRes.resolvedCount;
          unresolvedLinksCount += linkRes.unresolvedCount;
        }

        const attRefs = extractObsidianAttachmentRefs(item.metadata);
        for (const ref of attRefs) {
          const matched = resolveAttachmentForNote(vp, ref.target, attIndex);
          if (!matched) continue;
          const pathKey = matched.path.toLowerCase();
          if (validAttachmentPaths.has(pathKey) || warnedAttachmentPaths.has(pathKey)) {
            continue;
          }
          if (matched.payload.byteLength > maxAttBytes) {
            warnedAttachmentPaths.add(pathKey);
            if (warnings.length < 50) {
              warnings.push(`Attachment '${matched.path}' exceeds max allowed size.`);
            }
            continue;
          }
          try {
            inspectFileMagicBytes(matched.payload, sanitizeAttachmentFilename(matched.path));
            validAttachmentPaths.add(pathKey);
          } catch (err) {
            warnedAttachmentPaths.add(pathKey);
            if (warnings.length < 50) {
              warnings.push(
                `Rejected unsafe attachment '${matched.path}': ${err instanceof Error ? err.message : "invalid file signature"}`,
              );
            }
          }
        }
      }
      detectedAttachmentCount = validAttachmentPaths.size;
    }

    const sampleItems: ImportPreviewItemDto[] = planned
      .slice(0, MAX_PREVIEW_SAMPLE_ITEMS)
      .map((entry) => {
        const sourcePath = extractObsidianVaultPath(entry.item.metadata);
        const wikilinksCount = extractObsidianWikilinksCount(entry.item.metadata);
        const attachmentsCount = extractObsidianAttachmentRefs(entry.item.metadata).length;
        return {
          index: entry.item.index,
          title: entry.item.title,
          url: entry.item.url,
          resourceTypeSlug: entry.item.resourceType,
          collections: entry.item.collections,
          tags: entry.item.tags,
          isDuplicate: entry.isDuplicate,
          action: entry.action,
          ...(sourcePath ? { sourcePath } : {}),
          ...(wikilinksCount > 0 ? { wikilinksCount } : {}),
          ...(attachmentsCount > 0 ? { attachmentsCount } : {}),
        };
      });

    const errors: ImportErrorItemDto[] = parsed.errors.slice(0, MAX_REPORTED_ERRORS);

    return {
      format,
      duplicatePolicy,
      total: parsed.total,
      valid: parsed.items.length,
      invalid: parsed.errors.length,
      duplicates: duplicateCount,
      newCollections: collectionsToCreate.map((col) => col.name),
      newTags: tagsToCreate.map((tag) => tag.name),
      sampleItems,
      errors,
      ...(isMarkdownOrObsidian
        ? {
            selectedFilesCount:
              input.selectedFilesCount ??
              (input.files?.length ?? 1) + (input.attachments?.length ?? 0),
            detectedMarkdownCount: parsed.total,
            detectedAttachmentCount,
            folderStructure,
            resolvedLinksCount,
            unresolvedLinksCount,
            warnings,
          }
        : {}),
    };
  }

  /**
   * Executes a workspace-scoped import inside a single PostgreSQL transaction.
   * Enforces `resources:write`, `collections:write`, and `tags:write` permissions,
   * creates missing collections/tags, applies duplicatePolicy (`skip` | `update` | `create_duplicate`),
   * records `sync_changes` for every created/updated entity, and logs `resource.import` in `audit_logs`.
   */
  async executeImport(
    actor: ActorContext,
    workspaceId: string,
    input: ImportServiceInput,
  ): Promise<ImportExecuteResultDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);
    await this.authz.assertCan(actor, "collections:write", workspaceId);
    await this.authz.assertCan(actor, "tags:write", workspaceId);

    const format = assertValidImportFormat(input.format);
    const duplicatePolicy = resolveDuplicatePolicy(input.duplicatePolicy);
    const parsed = parseImportServiceInput(format, input);
    if (parsed.items.length > MAX_IMPORT_ITEMS) {
      throw new ApiServiceError(
        "BAD_REQUEST",
        `Import contains ${parsed.items.length} resources, exceeding the maximum of ${MAX_IMPORT_ITEMS} per import.`,
      );
    }

    return this.db
      .transaction(async (tx) => {
        const [existingResources, existingCollections, existingTags, availableTypes] =
          await Promise.all([
            this.loadExistingWorkspaceResources(workspaceId, tx),
            this.loadWorkspaceCollections(workspaceId, tx),
            this.loadWorkspaceTags(workspaceId, tx),
            tx
              .select({
                id: schema.resourceTypes.id,
                slug: schema.resourceTypes.slug,
                workspaceId: schema.resourceTypes.workspaceId,
              })
              .from(schema.resourceTypes)
              .where(
                or(
                  isNull(schema.resourceTypes.workspaceId),
                  eq(schema.resourceTypes.workspaceId, workspaceId),
                ),
              ),
          ]);

        const resourceTypeMap = new Map<string, string>();
        // Prefer custom workspace types over system types if both share a slug
        for (const rt of availableTypes) {
          if (rt.workspaceId === null && !resourceTypeMap.has(rt.slug)) {
            resourceTypeMap.set(rt.slug, rt.id);
          }
        }
        for (const rt of availableTypes) {
          if (rt.workspaceId === workspaceId) {
            resourceTypeMap.set(rt.slug, rt.id);
          }
        }

        const collectionIndex = new CollectionIndex(existingCollections);
        const tagBySlug = new Map<string, { readonly id: string; readonly name: string }>(
          existingTags.map((tag) => [tag.slug, { id: tag.id, name: tag.name }]),
        );

        const { planned } = planImportItems(parsed.items, existingResources, duplicatePolicy);
        const { collectionsToCreate, tagsToCreate } = collectPendingCollectionsAndTags(
          parsed,
          planned,
          collectionIndex,
          new Set(tagBySlug.keys()),
        );

        let collectionsCreated = 0;
        const orderedCollections = sortCollectionsParentsFirst(collectionsToCreate);

        for (const col of orderedCollections) {
          const parentEntry = col.parentSlug
            ? collectionIndex.findBySlug(col.parentSlug)
            : undefined;
          const parentId = parentEntry?.id ?? null;

          if (collectionIndex.findByParentAndSlug(parentId, col.slug)) {
            continue;
          }

          const [insertedCol] = await tx
            .insert(schema.collections)
            .values({
              workspaceId,
              parentId,
              name: col.name,
              slug: col.slug,
              description: col.description,
              icon: col.icon ?? "Folder",
              color: resolveSafeCollectionColor(col.color),
              sortOrder: col.sortOrder ?? 0,
              createdById: actor.userId,
              version: 1,
            })
            .onConflictDoNothing()
            .returning({
              id: schema.collections.id,
              name: schema.collections.name,
              slug: schema.collections.slug,
              parentId: schema.collections.parentId,
            });

          if (insertedCol) {
            collectionsCreated += 1;
            const fullPath = parentEntry
              ? `${parentEntry.fullPath} / ${insertedCol.name}`
              : insertedCol.name;
            collectionIndex.register({
              id: insertedCol.id,
              name: insertedCol.name,
              slug: insertedCol.slug,
              parentId: insertedCol.parentId,
              fullPath,
            });
            await recordSyncChange(tx, {
              workspaceId,
              entityType: "collection",
              entityId: insertedCol.id,
              operation: "upsert",
              entityVersion: 1,
              actorId: actor.userId,
            });
          }
        }

        let tagsCreated = 0;
        for (const tag of tagsToCreate) {
          if (tagBySlug.has(tag.slug)) {
            continue;
          }

          const [insertedTag] = await tx
            .insert(schema.tags)
            .values({
              workspaceId,
              name: tag.name,
              slug: tag.slug,
              color: pickToneForSlug(tag.slug, tag.color),
              createdById: actor.userId,
            })
            .onConflictDoNothing()
            .returning({
              id: schema.tags.id,
              name: schema.tags.name,
              slug: schema.tags.slug,
            });

          if (insertedTag) {
            tagsCreated += 1;
            tagBySlug.set(insertedTag.slug, { id: insertedTag.id, name: insertedTag.name });
            await recordSyncChange(tx, {
              workspaceId,
              entityType: "tag",
              entityId: insertedTag.id,
              operation: "upsert",
              entityVersion: 1,
              actorId: actor.userId,
            });
          }
        }

        const { byUrl, byVaultPath, byTitleWithoutUrl } =
          buildResourceLookupMaps(existingResources);
        const now = new Date();
        const isMarkdownOrObsidian = format === "markdown" || format === "obsidian";

        let created = 0;
        let updated = 0;
        let skipped = 0;
        const touchedNotes: {
          id: string;
          version: number;
          title: string;
          content: string | null;
          metadata: Record<string, unknown>;
        }[] = [];

        for (const item of parsed.items) {
          const vaultPath = extractObsidianVaultPath(item.metadata);
          const existing = item.normalizedUrl
            ? byUrl.get(item.normalizedUrl)
            : ((vaultPath ? byVaultPath.get(vaultPath) : undefined) ??
              byTitleWithoutUrl.get(item.title.trim().toLowerCase()));

          const collectionIds = this.resolveItemCollectionIds(item.collections, collectionIndex);
          const tagIds = this.resolveItemTagIds(item.tags, tagBySlug);

          if (existing && duplicatePolicy === "skip") {
            skipped += 1;
            continue;
          }

          if (existing && duplicatePolicy === "update") {
            const nextVersion = existing.version + 1;
            const nextResourceTypeId = item.hasExplicitResourceType
              ? resolveResourceTypeId(resourceTypeMap, item.resourceType, Boolean(item.url))
              : existing.resourceTypeId;
            const nextIsFavorite = item.hasExplicitFavorite ? item.isFavorite : existing.isFavorite;
            const nextIsArchived = item.hasExplicitArchived ? item.isArchived : existing.isArchived;
            const nextArchivedAt = nextIsArchived ? (existing.archivedAt ?? now) : null;
            const nextDescription =
              item.description !== null ? item.description : existing.description;
            const nextContent = item.content !== null ? item.content : existing.content;
            const nextFaviconUrl = item.faviconUrl !== null ? item.faviconUrl : existing.faviconUrl;
            const mergedMetadata: Record<string, unknown> = {
              ...existing.metadata,
              ...item.metadata,
            };

            const [updatedRow] = await tx
              .update(schema.resources)
              .set({
                title: item.title,
                url: item.url ?? existing.url,
                normalizedUrl: item.normalizedUrl ?? existing.normalizedUrl,
                domain: item.domain ?? existing.domain,
                description: nextDescription,
                content: nextContent,
                resourceTypeId: nextResourceTypeId,
                faviconUrl: nextFaviconUrl,
                isFavorite: nextIsFavorite,
                isArchived: nextIsArchived,
                archivedAt: nextArchivedAt,
                metadata: mergedMetadata,
                updatedById: actor.userId,
                version: nextVersion,
                updatedAt: now,
              })
              .where(
                and(
                  eq(schema.resources.id, existing.id),
                  eq(schema.resources.workspaceId, workspaceId),
                ),
              )
              .returning({
                id: schema.resources.id,
                version: schema.resources.version,
              });

            if (updatedRow) {
              await this.linkResourceCollectionsAndTags(
                tx,
                updatedRow.id,
                collectionIds,
                tagIds,
                actor.userId,
              );

              await recordSyncChange(tx, {
                workspaceId,
                entityType: "resource",
                entityId: updatedRow.id,
                operation: "upsert",
                entityVersion: updatedRow.version,
                actorId: actor.userId,
              });

              const refreshed: ExistingResourceSnapshot = {
                ...existing,
                title: item.title,
                url: item.url ?? existing.url,
                normalizedUrl: item.normalizedUrl ?? existing.normalizedUrl,
                domain: item.domain ?? existing.domain,
                description: nextDescription,
                content: nextContent,
                resourceTypeId: nextResourceTypeId,
                faviconUrl: nextFaviconUrl,
                isFavorite: nextIsFavorite,
                isArchived: nextIsArchived,
                archivedAt: nextArchivedAt,
                version: updatedRow.version,
                metadata: mergedMetadata,
              };
              if (refreshed.normalizedUrl) {
                byUrl.set(refreshed.normalizedUrl, refreshed);
              } else {
                const vp = extractObsidianVaultPath(refreshed.metadata);
                if (vp) byVaultPath.set(vp, refreshed);
                byTitleWithoutUrl.set(refreshed.title.trim().toLowerCase(), refreshed);
              }

              updated += 1;
              if (isMarkdownOrObsidian) {
                touchedNotes.push({
                  id: updatedRow.id,
                  version: updatedRow.version,
                  title: item.title,
                  content: nextContent,
                  metadata: mergedMetadata,
                });
              }
            }
            continue;
          }

          // Create new resource (either non-duplicate, or duplicate under "create_duplicate")
          const resourceTypeId = resolveResourceTypeId(
            resourceTypeMap,
            item.resourceType,
            Boolean(item.url),
          );
          const createdAtDate = item.createdAt ? new Date(item.createdAt) : now;
          const updatedAtDate = item.updatedAt ? new Date(item.updatedAt) : createdAtDate;
          const archivedAtDate = item.isArchived ? updatedAtDate : null;

          const [insertedResource] = await tx
            .insert(schema.resources)
            .values({
              workspaceId,
              ownerId: actor.userId,
              updatedById: actor.userId,
              resourceTypeId,
              title: item.title,
              url: item.url,
              normalizedUrl: item.normalizedUrl,
              domain: item.domain,
              description: item.description,
              content: item.content,
              faviconUrl: item.faviconUrl,
              isFavorite: item.isFavorite,
              isArchived: item.isArchived,
              archivedAt: archivedAtDate,
              isTrashed: false,
              trashedAt: null,
              version: 1,
              metadata: item.metadata,
              createdAt: createdAtDate,
              updatedAt: updatedAtDate,
            })
            .returning({
              id: schema.resources.id,
              title: schema.resources.title,
              url: schema.resources.url,
              normalizedUrl: schema.resources.normalizedUrl,
              domain: schema.resources.domain,
              description: schema.resources.description,
              content: schema.resources.content,
              resourceTypeId: schema.resources.resourceTypeId,
              faviconUrl: schema.resources.faviconUrl,
              isFavorite: schema.resources.isFavorite,
              isArchived: schema.resources.isArchived,
              archivedAt: schema.resources.archivedAt,
              version: schema.resources.version,
              metadata: schema.resources.metadata,
            });

          if (insertedResource) {
            await this.linkResourceCollectionsAndTags(
              tx,
              insertedResource.id,
              collectionIds,
              tagIds,
              actor.userId,
            );

            await recordSyncChange(tx, {
              workspaceId,
              entityType: "resource",
              entityId: insertedResource.id,
              operation: "upsert",
              entityVersion: insertedResource.version,
              actorId: actor.userId,
            });

            if (insertedResource.normalizedUrl && !byUrl.has(insertedResource.normalizedUrl)) {
              byUrl.set(insertedResource.normalizedUrl, insertedResource);
            } else if (!insertedResource.url && !insertedResource.normalizedUrl) {
              const vp = extractObsidianVaultPath(insertedResource.metadata);
              if (vp && !byVaultPath.has(vp)) {
                byVaultPath.set(vp, insertedResource);
              }
              const titleKey = insertedResource.title.trim().toLowerCase();
              if (!byTitleWithoutUrl.has(titleKey)) {
                byTitleWithoutUrl.set(titleKey, insertedResource);
              }
            }

            created += 1;
            if (isMarkdownOrObsidian) {
              touchedNotes.push({
                id: insertedResource.id,
                version: insertedResource.version,
                title: insertedResource.title,
                content: insertedResource.content,
                metadata: insertedResource.metadata,
              });
            }
          }
        }

        // Resolve internal Obsidian [[wikilinks]] & ![[embedded notes]] across all workspace + imported notes
        let linksResolved = 0;
        let unresolvedLinks = 0;
        if (isMarkdownOrObsidian && touchedNotes.length > 0) {
          const noteIndex = buildObsidianNoteIndex([
            ...existingResources.map((r) => ({
              resourceId: r.id,
              title: r.title,
              metadata: r.metadata,
            })),
            ...touchedNotes.map((n) => ({
              resourceId: n.id,
              title: n.title,
              metadata: n.metadata,
            })),
          ]);

          for (const note of touchedNotes) {
            const wikilinks = extractObsidianWikilinksList(note.metadata);
            if (wikilinks.length === 0) continue;
            const vp = extractObsidianVaultPath(note.metadata) ?? "";
            const resolution = resolveObsidianWikilinks(wikilinks, vp, noteIndex);
            linksResolved += resolution.resolvedCount;
            unresolvedLinks += resolution.unresolvedCount;

            const existingObs =
              note.metadata.obsidian &&
              typeof note.metadata.obsidian === "object" &&
              !Array.isArray(note.metadata.obsidian)
                ? (note.metadata.obsidian as Record<string, unknown>)
                : {};
            const updatedMetadata: Record<string, unknown> = {
              ...note.metadata,
              obsidian: {
                ...existingObs,
                wikilinks: resolution.resolvedLinks,
              },
            };

            await tx
              .update(schema.resources)
              .set({ metadata: updatedMetadata })
              .where(
                and(
                  eq(schema.resources.id, note.id),
                  eq(schema.resources.workspaceId, workspaceId),
                ),
              );

            note.metadata = updatedMetadata;
          }
        }

        const failed = parsed.errors.length;
        const reportedErrors = parsed.errors.slice(0, MAX_REPORTED_ERRORS);

        return {
          txResult: {
            format,
            duplicatePolicy,
            total: parsed.total,
            created,
            updated,
            skipped,
            failed,
            collectionsCreated,
            tagsCreated,
            errors: reportedErrors,
            linksResolved,
            unresolvedLinks,
          },
          touchedNotes,
        };
      })
      .then(async ({ txResult, touchedNotes }) => {
        const warnings: string[] = [...(input.warnings ?? [])];
        let attachmentsImported = 0;
        let attachmentsDeduplicated = 0;
        const isMarkdownOrObsidian = format === "markdown" || format === "obsidian";

        if (
          isMarkdownOrObsidian &&
          touchedNotes.length > 0 &&
          input.attachments &&
          input.attachments.length > 0
        ) {
          const attIndex = indexVaultAttachments(input.attachments, input.files);
          const maxBytes = getServerEnv().UPLOAD_MAX_FILE_BYTES;

          for (const note of touchedNotes) {
            const refs = extractObsidianAttachmentRefs(note.metadata);
            if (refs.length === 0) continue;
            const vp = extractObsidianVaultPath(note.metadata) ?? "";

            const existingAttRows = await this.db
              .select({
                id: schema.attachments.id,
                sha256: schema.attachments.sha256,
                originalFilename: schema.attachments.originalFilename,
                mimeType: schema.attachments.mimeType,
              })
              .from(schema.attachments)
              .where(
                and(
                  eq(schema.attachments.workspaceId, workspaceId),
                  eq(schema.attachments.resourceId, note.id),
                ),
              );
            const existingBySha = new Map(existingAttRows.map((row) => [row.sha256, row]));

            const rewriteMap = new Map<
              string,
              {
                readonly downloadUrl: string;
                readonly isInlineImage: boolean;
                readonly filename: string;
              }
            >();
            const linkedAttachmentsMeta: Record<string, unknown>[] = [];
            const processedTargets = new Set<string>();

            for (const ref of refs) {
              const targetKey = ref.target.toLowerCase();
              if (processedTargets.has(targetKey)) continue;
              processedTargets.add(targetKey);

              const matched = resolveAttachmentForNote(vp, ref.target, attIndex);
              if (!matched) continue;

              if (matched.payload.byteLength === 0 || matched.payload.byteLength > maxBytes) {
                if (warnings.length < 50) {
                  warnings.push(
                    `Skipped attachment '${matched.path}' for note '${note.title}': invalid size.`,
                  );
                }
                continue;
              }

              const safeFilename = sanitizeAttachmentFilename(matched.path);
              let inspected;
              try {
                inspected = inspectFileMagicBytes(matched.payload, safeFilename);
              } catch (error) {
                if (warnings.length < 50) {
                  const msg =
                    error instanceof StorageError ? error.message : "unsupported file type";
                  warnings.push(`Rejected attachment '${matched.path}': ${msg}`);
                }
                continue;
              }

              const sha256 = createHash("sha256").update(matched.payload).digest("hex");
              const existingAtt = existingBySha.get(sha256);

              let attachmentId: string;
              if (existingAtt) {
                attachmentId = existingAtt.id;
                attachmentsDeduplicated += 1;
              } else {
                attachmentId = generateId();
                const storageKey = `workspaces/${workspaceId}/resources/${note.id}/${attachmentId}${inspected.extension}`;
                try {
                  await this.storage.put({
                    key: storageKey,
                    body: matched.payload,
                    contentType: inspected.mimeType,
                    sizeBytes: matched.payload.byteLength,
                  });
                  await this.db.insert(schema.attachments).values({
                    id: attachmentId,
                    workspaceId,
                    resourceId: note.id,
                    uploadedById: actor.userId,
                    storageProvider: this.storage.name,
                    storageKey,
                    originalFilename: safeFilename,
                    mimeType: inspected.mimeType,
                    sizeBytes: matched.payload.byteLength,
                    sha256,
                    kind: "file",
                  });
                  await recordSyncChange(this.db, {
                    workspaceId,
                    entityType: "attachment",
                    entityId: attachmentId,
                    operation: "upsert",
                    entityVersion: 1,
                    actorId: actor.userId,
                  });
                  existingBySha.set(sha256, {
                    id: attachmentId,
                    sha256,
                    originalFilename: safeFilename,
                    mimeType: inspected.mimeType,
                  });
                  attachmentsImported += 1;
                } catch (err) {
                  await this.storage.delete(storageKey).catch(() => {});
                  if (warnings.length < 50) {
                    warnings.push(
                      `Failed to store attachment '${matched.path}': ${err instanceof Error ? err.message : "storage error"}`,
                    );
                  }
                  continue;
                }
              }

              const downloadUrl = `/api/v1/workspaces/${workspaceId}/attachments/${attachmentId}/download`;
              rewriteMap.set(targetKey, {
                downloadUrl,
                isInlineImage: inspected.isSafeInlineImage,
                filename: safeFilename,
              });
              linkedAttachmentsMeta.push({
                originalTarget: ref.target,
                attachmentId,
                filename: safeFilename,
                mimeType: inspected.mimeType,
                sha256,
              });
            }

            if (rewriteMap.size > 0) {
              const rewrittenContent = note.content
                ? rewriteMarkdownAttachmentReferences(note.content, rewriteMap)
                : note.content;
              const existingObs =
                note.metadata.obsidian &&
                typeof note.metadata.obsidian === "object" &&
                !Array.isArray(note.metadata.obsidian)
                  ? (note.metadata.obsidian as Record<string, unknown>)
                  : {};
              const nextMetadata: Record<string, unknown> = {
                ...note.metadata,
                obsidian: {
                  ...existingObs,
                  attachments: linkedAttachmentsMeta,
                },
              };

              await this.db
                .update(schema.resources)
                .set({
                  content: rewrittenContent,
                  metadata: nextMetadata,
                  updatedAt: new Date(),
                })
                .where(
                  and(
                    eq(schema.resources.id, note.id),
                    eq(schema.resources.workspaceId, workspaceId),
                  ),
                );
            }
          }
        }

        await recordAuditLog(this.db, actor, {
          workspaceId,
          action: "resource.import",
          entityType: "workspace",
          entityId: workspaceId,
          metadata: {
            format: txResult.format,
            duplicatePolicy: txResult.duplicatePolicy,
            total: txResult.total,
            created: txResult.created,
            updated: txResult.updated,
            skipped: txResult.skipped,
            failed: txResult.failed,
            collectionsCreated: txResult.collectionsCreated,
            tagsCreated: txResult.tagsCreated,
            ...(isMarkdownOrObsidian
              ? {
                  attachmentsImported,
                  attachmentsDeduplicated,
                  linksResolved: txResult.linksResolved,
                  unresolvedLinks: txResult.unresolvedLinks,
                }
              : {}),
          },
        });

        return {
          format: txResult.format,
          duplicatePolicy: txResult.duplicatePolicy,
          total: txResult.total,
          created: txResult.created,
          updated: txResult.updated,
          skipped: txResult.skipped,
          failed: txResult.failed,
          collectionsCreated: txResult.collectionsCreated,
          tagsCreated: txResult.tagsCreated,
          errors: txResult.errors,
          ...(isMarkdownOrObsidian
            ? {
                attachmentsImported,
                attachmentsDeduplicated,
                linksResolved: txResult.linksResolved,
                unresolvedLinks: txResult.unresolvedLinks,
                warnings,
              }
            : {}),
        };
      });
  }

  /**
   * Exports strictly workspace-scoped resources in JSON (lossless schema v1),
   * Netscape Bookmark HTML, or RFC-4180 CSV (with formula-injection neutralization).
   * Enforces `export:read` via WorkspaceAuthorizationService and writes `resource.export` to `audit_logs`.
   */
  async exportWorkspace(
    actor: ActorContext,
    workspaceId: string,
    options: ExportWorkspaceOptionsDto,
  ): Promise<ExportWorkspaceResultDto> {
    await this.authz.assertCan(actor, "export:read", workspaceId);

    const format = assertValidFormat(options.format);
    const view = resolveExportView(options.view);
    const trimmedQuery = options.q?.trim() ?? "";
    const tagIds = (options.tagIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0);
    const collectionId = options.collectionId?.trim() || undefined;

    const [workspaceRow] = await this.db
      .select({
        id: schema.workspaces.id,
        name: schema.workspaces.name,
        slug: schema.workspaces.slug,
      })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, workspaceId))
      .limit(1);

    if (!workspaceRow) {
      throw new ApiServiceError("NOT_FOUND", "Workspace not found.");
    }

    const conditions = [eq(schema.resources.workspaceId, workspaceId)];

    switch (view) {
      case "favorites":
        conditions.push(
          eq(schema.resources.isFavorite, true),
          eq(schema.resources.isTrashed, false),
        );
        break;
      case "archive":
        conditions.push(
          eq(schema.resources.isArchived, true),
          eq(schema.resources.isTrashed, false),
        );
        break;
      case "trash":
        conditions.push(eq(schema.resources.isTrashed, true));
        break;
      case "all":
        conditions.push(eq(schema.resources.isTrashed, false));
        break;
    }

    if (collectionId) {
      conditions.push(
        sql`EXISTS (
          SELECT 1
          FROM ${schema.resourceCollections} rc
          INNER JOIN ${schema.collections} c ON c.id = rc.collection_id
          WHERE rc.resource_id = ${schema.resources.id}
            AND rc.collection_id = ${collectionId}
            AND c.workspace_id = ${workspaceId}
        )`,
      );
    }

    for (const tagId of tagIds) {
      conditions.push(
        sql`EXISTS (
          SELECT 1
          FROM ${schema.resourceTags} rt
          INNER JOIN ${schema.tags} t ON t.id = rt.tag_id
          WHERE rt.resource_id = ${schema.resources.id}
            AND rt.tag_id = ${tagId}
            AND t.workspace_id = ${workspaceId}
        )`,
      );
    }

    if (trimmedQuery.length > 0) {
      const pattern = `%${escapeLikePattern(trimmedQuery)}%`;
      conditions.push(
        sql`(
          ${schema.resources.searchVector} @@ websearch_to_tsquery('simple', ${trimmedQuery})
          OR similarity(${schema.resources.title}, ${trimmedQuery}) >= 0.2
          OR ${schema.resources.title} ILIKE ${pattern} ESCAPE '\\'
          OR coalesce(${schema.resources.description}, '') ILIKE ${pattern} ESCAPE '\\'
          OR coalesce(${schema.resources.domain}, '') ILIKE ${pattern} ESCAPE '\\'
          OR coalesce(${schema.resources.url}, '') ILIKE ${pattern} ESCAPE '\\'
          OR EXISTS (
            SELECT 1
            FROM ${schema.resourceTags} rt
            INNER JOIN ${schema.tags} t ON t.id = rt.tag_id
            WHERE rt.resource_id = ${schema.resources.id}
              AND t.workspace_id = ${workspaceId}
              AND (t.name ILIKE ${pattern} ESCAPE '\\' OR t.slug ILIKE ${pattern} ESCAPE '\\')
          )
        )`,
      );
    }

    const [resourceRows, collectionRows, tagRows, resourceTypeRows, collectionLinks, tagLinks] =
      await Promise.all([
        this.db
          .select({
            id: schema.resources.id,
            title: schema.resources.title,
            url: schema.resources.url,
            description: schema.resources.description,
            content: schema.resources.content,
            resourceTypeId: schema.resources.resourceTypeId,
            faviconUrl: schema.resources.faviconUrl,
            isFavorite: schema.resources.isFavorite,
            isArchived: schema.resources.isArchived,
            isTrashed: schema.resources.isTrashed,
            metadata: schema.resources.metadata,
            createdAt: schema.resources.createdAt,
            updatedAt: schema.resources.updatedAt,
          })
          .from(schema.resources)
          .where(and(...conditions))
          .orderBy(desc(schema.resources.createdAt), asc(schema.resources.id)),
        this.db
          .select({
            id: schema.collections.id,
            name: schema.collections.name,
            slug: schema.collections.slug,
            description: schema.collections.description,
            icon: schema.collections.icon,
            color: schema.collections.color,
            parentId: schema.collections.parentId,
            sortOrder: schema.collections.sortOrder,
          })
          .from(schema.collections)
          .where(eq(schema.collections.workspaceId, workspaceId))
          .orderBy(asc(schema.collections.sortOrder), asc(schema.collections.name)),
        this.db
          .select({
            id: schema.tags.id,
            name: schema.tags.name,
            slug: schema.tags.slug,
            color: schema.tags.color,
          })
          .from(schema.tags)
          .where(eq(schema.tags.workspaceId, workspaceId))
          .orderBy(asc(schema.tags.name)),
        this.db
          .select({
            id: schema.resourceTypes.id,
            slug: schema.resourceTypes.slug,
          })
          .from(schema.resourceTypes)
          .where(
            or(
              isNull(schema.resourceTypes.workspaceId),
              eq(schema.resourceTypes.workspaceId, workspaceId),
            ),
          ),
        this.db
          .select({
            resourceId: schema.resourceCollections.resourceId,
            collectionId: schema.resourceCollections.collectionId,
          })
          .from(schema.resourceCollections)
          .innerJoin(
            schema.collections,
            eq(schema.resourceCollections.collectionId, schema.collections.id),
          )
          .where(eq(schema.collections.workspaceId, workspaceId)),
        this.db
          .select({
            resourceId: schema.resourceTags.resourceId,
            tagId: schema.resourceTags.tagId,
          })
          .from(schema.resourceTags)
          .innerJoin(schema.tags, eq(schema.resourceTags.tagId, schema.tags.id))
          .where(eq(schema.tags.workspaceId, workspaceId)),
      ]);

    const typeSlugById = new Map(resourceTypeRows.map((rt) => [rt.id, rt.slug]));
    const collectionById = new Map(collectionRows.map((col) => [col.id, col]));
    const collectionFullPaths = buildCollectionFullPaths(collectionRows);
    const tagById = new Map(tagRows.map((tag) => [tag.id, tag]));

    const collectionIdsByResource = new Map<string, string[]>();
    for (const link of collectionLinks) {
      const list = collectionIdsByResource.get(link.resourceId) ?? [];
      list.push(link.collectionId);
      collectionIdsByResource.set(link.resourceId, list);
    }

    const tagIdsByResource = new Map<string, string[]>();
    for (const link of tagLinks) {
      const list = tagIdsByResource.get(link.resourceId) ?? [];
      list.push(link.tagId);
      tagIdsByResource.set(link.resourceId, list);
    }

    const referencedCollectionIds = new Set<string>();
    const referencedTagIds = new Set<string>();

    const exportItems: ExportableResourceItem[] = resourceRows.map((row) => {
      const resColIds = collectionIdsByResource.get(row.id) ?? [];
      const resTagIds = tagIdsByResource.get(row.id) ?? [];

      const colNames: string[] = [];
      const htmlColPaths: string[] = [];
      for (const cid of resColIds) {
        const col = collectionById.get(cid);
        if (col) {
          referencedCollectionIds.add(cid);
          colNames.push(col.name);
          htmlColPaths.push(collectionFullPaths.get(cid) ?? col.name);
        }
      }

      const tagNames: string[] = [];
      for (const tid of resTagIds) {
        const tag = tagById.get(tid);
        if (tag) {
          referencedTagIds.add(tid);
          tagNames.push(tag.name);
        }
      }

      return {
        id: row.id,
        title: row.title,
        url: row.url,
        description: row.description,
        content: row.content,
        resourceType: typeSlugById.get(row.resourceTypeId) ?? "bookmark",
        faviconUrl: row.faviconUrl,
        isFavorite: row.isFavorite,
        isArchived: row.isArchived,
        isTrashed: row.isTrashed,
        collections: colNames,
        htmlCollectionPaths: htmlColPaths,
        tags: tagNames,
        metadata: row.metadata,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });

    const isFiltered =
      view !== "all" || Boolean(collectionId) || tagIds.length > 0 || trimmedQuery.length > 0;

    // When exporting a filtered subset, include only referenced collections (and their parent chain) and referenced tags
    if (isFiltered) {
      for (const cid of Array.from(referencedCollectionIds)) {
        let cursor = collectionById.get(cid)?.parentId ?? null;
        const visited = new Set<string>([cid]);
        while (cursor && !visited.has(cursor)) {
          visited.add(cursor);
          referencedCollectionIds.add(cursor);
          cursor = collectionById.get(cursor)?.parentId ?? null;
        }
      }
    }

    const exportedCollections: ResourceVaultExportCollection[] = collectionRows
      .filter((col) => !isFiltered || referencedCollectionIds.has(col.id))
      .map((col) => ({
        id: col.id,
        name: col.name,
        slug: col.slug,
        description: col.description,
        icon: col.icon,
        color: col.color,
        parentSlug: col.parentId ? (collectionById.get(col.parentId)?.slug ?? null) : null,
        sortOrder: col.sortOrder,
      }));

    const exportedTags: ResourceVaultExportTag[] = tagRows
      .filter((tag) => !isFiltered || referencedTagIds.has(tag.id))
      .map((tag) => ({
        id: tag.id,
        name: tag.name,
        slug: tag.slug,
        color: tag.color,
      }));

    const dateStamp = new Date().toISOString().slice(0, 10);
    const safeSlug = sanitizeFilenameSlug(workspaceRow.slug);

    let content: string;
    let contentType: string;
    let filename: string;

    switch (format) {
      case "json":
        content = serializeResourceVaultJson({
          workspace: {
            id: workspaceRow.id,
            name: workspaceRow.name,
            slug: workspaceRow.slug,
          },
          collections: exportedCollections,
          tags: exportedTags,
          resources: exportItems,
        });
        contentType = "application/json; charset=utf-8";
        filename = `resourcevault-${safeSlug}-${dateStamp}.json`;
        break;
      case "html":
        content = serializeNetscapeHtml(exportItems, {
          title: `${workspaceRow.name} Bookmarks`,
        });
        contentType = "text/html; charset=utf-8";
        filename = `resourcevault-${safeSlug}-${dateStamp}.html`;
        break;
      case "csv":
        content = serializeCsv(exportItems);
        contentType = "text/csv; charset=utf-8";
        filename = `resourcevault-${safeSlug}-${dateStamp}.csv`;
        break;
    }

    await recordAuditLog(this.db, actor, {
      workspaceId,
      action: "resource.export",
      entityType: "workspace",
      entityId: workspaceId,
      metadata: {
        format,
        view,
        collectionId: collectionId ?? null,
        tagIds,
        hasQuery: trimmedQuery.length > 0,
        resourceCount: exportItems.length,
      },
    });

    return {
      filename,
      contentType,
      content,
      resourceCount: exportItems.length,
    };
  }

  private async loadExistingWorkspaceResources(
    workspaceId: string,
    db: Database = this.db,
  ): Promise<ExistingResourceSnapshot[]> {
    return db
      .select({
        id: schema.resources.id,
        title: schema.resources.title,
        url: schema.resources.url,
        normalizedUrl: schema.resources.normalizedUrl,
        domain: schema.resources.domain,
        description: schema.resources.description,
        content: schema.resources.content,
        resourceTypeId: schema.resources.resourceTypeId,
        faviconUrl: schema.resources.faviconUrl,
        isFavorite: schema.resources.isFavorite,
        isArchived: schema.resources.isArchived,
        archivedAt: schema.resources.archivedAt,
        version: schema.resources.version,
        metadata: schema.resources.metadata,
      })
      .from(schema.resources)
      .where(
        and(eq(schema.resources.workspaceId, workspaceId), eq(schema.resources.isTrashed, false)),
      );
  }

  private async loadWorkspaceCollections(workspaceId: string, db: Database = this.db) {
    return db
      .select({
        id: schema.collections.id,
        name: schema.collections.name,
        slug: schema.collections.slug,
        parentId: schema.collections.parentId,
      })
      .from(schema.collections)
      .where(eq(schema.collections.workspaceId, workspaceId));
  }

  private async loadWorkspaceTags(workspaceId: string, db: Database = this.db) {
    return db
      .select({
        id: schema.tags.id,
        name: schema.tags.name,
        slug: schema.tags.slug,
      })
      .from(schema.tags)
      .where(eq(schema.tags.workspaceId, workspaceId));
  }

  private resolveItemCollectionIds(
    collectionNames: readonly string[],
    collectionIndex: CollectionIndex,
  ): string[] {
    const ids = new Set<string>();
    for (const name of collectionNames) {
      const entry = collectionIndex.findByReference(name);
      if (entry) {
        ids.add(entry.id);
      }
    }
    return Array.from(ids);
  }

  private resolveItemTagIds(
    tagNames: readonly string[],
    tagBySlug: ReadonlyMap<string, { readonly id: string; readonly name: string }>,
  ): string[] {
    const ids = new Set<string>();
    for (const name of tagNames) {
      const tag = tagBySlug.get(slugifyName(name));
      if (tag) {
        ids.add(tag.id);
      }
    }
    return Array.from(ids);
  }

  private async linkResourceCollectionsAndTags(
    tx: Database,
    resourceId: string,
    collectionIds: readonly string[],
    tagIds: readonly string[],
    actorUserId: string,
  ): Promise<void> {
    if (collectionIds.length > 0) {
      await tx
        .insert(schema.resourceCollections)
        .values(
          collectionIds.map((collectionId) => ({
            resourceId,
            collectionId,
            addedById: actorUserId,
          })),
        )
        .onConflictDoNothing();
    }

    if (tagIds.length > 0) {
      await tx
        .insert(schema.resourceTags)
        .values(
          tagIds.map((tagId) => ({
            resourceId,
            tagId,
          })),
        )
        .onConflictDoNothing();
    }
  }
}
