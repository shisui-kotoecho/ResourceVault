import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { provisionPersonalWorkspace } from "@rv/auth";
import { eq, schema, type Database } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { LocalStorageProvider } from "@rv/storage";
import type { ActorContext } from "@rv/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AttachmentService } from "./attachments";
import { CollectionService } from "./collections";
import { ImportExportService } from "./import-export";
import {
  convertWikilinksToReadableMarkdown,
  extractInlineObsidianTags,
  extractMarkdownAttachmentReferences,
  extractMarkdownFilesFromZipBuffer,
  extractObsidianWikilinks,
  parseMarkdownOrObsidianImport,
  parseYamlFrontmatter,
} from "./markdown-obsidian-parser";
import { ResourceService } from "./resources";

// Minimal valid 1x1 PNG binary (passes strict PNG magic-byte verification)
const VALID_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
// Minimal valid PDF header (passes strict PDF magic-byte verification)
const VALID_PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "utf8");

/**
 * Builds a minimal standards-compliant PKZIP buffer in memory for testing ZIP extraction,
 * compression methods (stored + deflated), and traversal/zip-bomb defenses.
 */
function buildTestZip(
  entries: readonly {
    readonly name: string;
    readonly data: Buffer;
    readonly deflate?: boolean;
    readonly spoofUncompressedSize?: number;
  }[],
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? deflateRawSync(entry.data) : entry.data;
    const declaredUncompressed = entry.spoofUncompressedSize ?? entry.data.byteLength;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(payload.byteLength, 18);
    localHeader.writeUInt32LE(declaredUncompressed, 22);
    localHeader.writeUInt16LE(nameBuf.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(payload.byteLength, 20);
    centralHeader.writeUInt32LE(declaredUncompressed, 24);
    centralHeader.writeUInt16LE(nameBuf.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.byteLength + nameBuf.byteLength + payload.byteLength;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

async function createActorAndWorkspace(db: Database, email: string) {
  const [user] = await db
    .insert(schema.users)
    .values({ name: "Obsidian Tester", email, emailVerified: true })
    .returning();
  if (!user) throw new Error("Failed to insert test user");
  const provisioned = await provisionPersonalWorkspace(db, {
    id: user.id,
    name: user.name,
    email: user.email,
  });
  const actor: ActorContext = {
    userId: user.id,
    email: user.email,
    authMethod: "session",
    channel: "web",
  };
  return { actor, workspaceId: provisioned.workspaceId };
}

describe("Markdown & Obsidian Parser Unit Tests", () => {
  it("parses YAML frontmatter safely (scalars, inline arrays, block lists, prototype guards)", () => {
    const md = [
      "---",
      'title: "PostgreSQL Full-Text Search"',
      "favorite: true",
      'tags: [postgres, "search/fts"]',
      "aliases:",
      "  - PG FTS",
      "  - Trigram Search",
      "__proto__: polluted",
      "constructor: ignored",
      "---",
      "",
      "# Ignored H1 When Frontmatter Title Exists",
      "",
      "Great guide on GIN indexes with #performance and #dev/backend.",
    ].join("\n");

    const { frontmatter, body } = parseYamlFrontmatter(md);
    expect(frontmatter.title).toBe("PostgreSQL Full-Text Search");
    expect(frontmatter.favorite).toBe(true);
    expect(frontmatter.tags).toEqual(["postgres", "search/fts"]);
    expect(frontmatter.aliases).toEqual(["PG FTS", "Trigram Search"]);
    expect(Object.prototype.hasOwnProperty.call(frontmatter, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(frontmatter, "constructor")).toBe(false);
    expect(body).toContain("# Ignored H1");
  });

  it("extracts inline #tags while ignoring code blocks, inline code, URLs, and pure numbers", () => {
    const body = [
      "Check https://example.com/docs#section-2 and issue #123.",
      "Inline `#not-a-tag` should be ignored.",
      "```ts",
      "// #also-ignored inside code fence",
      "```",
      "Real tags: #typescript, #dev/frontend and #note_2026.",
    ].join("\n");

    const tags = extractInlineObsidianTags(body);
    expect(tags).toEqual(["typescript", "dev/frontend", "note_2026"]);
  });

  it("extracts and optionally converts Obsidian [[wikilinks]] and ![[embeds]]", () => {
    const body =
      "See [[Architecture/Database#Indexes|DB Indexes]] and [[Quick Note]] plus ![[Diagram Note]].";
    const links = extractObsidianWikilinks(body);
    expect(links).toEqual([
      { target: "Architecture/Database", heading: "Indexes", alias: "DB Indexes", embed: false },
      { target: "Quick Note", heading: null, alias: null, embed: false },
      { target: "Diagram Note", heading: null, alias: null, embed: true },
    ]);

    const converted = convertWikilinksToReadableMarkdown(body);
    expect(converted).toContain("**DB Indexes**");
    expect(converted).toContain("**Quick Note**");
    expect(converted).toContain("_[Embedded: Diagram Note]_");
  });

  it("extracts Markdown notes and candidate attachments from ZIP archives, warns on unsupported files, and rejects path traversal", () => {
    const goodZip = buildTestZip([
      { name: "MyVault/.obsidian/workspace.json", data: Buffer.from("{}"), deflate: true },
      { name: "MyVault/.trash/Deleted.md", data: Buffer.from("# Deleted"), deflate: true },
      {
        name: "MyVault/Engineering/Postgres.md",
        data: Buffer.from("---\ntags: [postgres]\n---\n# Postgres\nBody #sql ![[pic.png]]"),
        deflate: true,
      },
      {
        name: "MyVault/README.md",
        data: Buffer.from("# Vault Home\nWelcome to my knowledge base."),
        deflate: false,
      },
      { name: "MyVault/assets/pic.png", data: VALID_PNG_BYTES },
      { name: "MyVault/scripts/bad.exe", data: Buffer.from("MZfake-exe") },
    ]);

    const extracted = extractMarkdownFilesFromZipBuffer(goodZip);
    expect(extracted.files).toHaveLength(2);
    expect(extracted.files.map((f) => f.path)).toEqual([
      "MyVault/Engineering/Postgres.md",
      "MyVault/README.md",
    ]);
    expect(extracted.attachments).toHaveLength(1);
    expect(extracted.attachments[0]?.path).toBe("MyVault/assets/pic.png");
    expect(extracted.selectedFilesCount).toBe(6);
    expect(extracted.warnings.some((w) => w.includes("bad.exe"))).toBe(true);
    expect(extracted.skippedSystemOrBinaryCount).toBe(3);

    const evilZip = buildTestZip([{ name: "../../etc/evil.md", data: Buffer.from("# Evil") }]);
    expect(() => extractMarkdownFilesFromZipBuffer(evilZip)).toThrow(/unsafe path/i);
  });

  it("separates note wikilinks from embedded image/PDF attachment references", () => {
    const body = [
      "See [[Architecture]] and ![[diagram.png|Architecture Diagram]].",
      "Also ![Chart](./assets/chart.webp) and [Whitepaper](docs/spec.pdf).",
      "External ![Remote](https://example.com/pic.png) is not a local vault attachment.",
    ].join("\n");

    const wikilinks = extractObsidianWikilinks(body);
    expect(wikilinks).toEqual([
      { target: "Architecture", heading: null, alias: null, embed: false },
    ]);

    const attRefs = extractMarkdownAttachmentReferences(body);
    expect(attRefs.map((r) => ({ target: r.target, isEmbed: r.isEmbed }))).toEqual([
      { target: "diagram.png", isEmbed: true },
      { target: "./assets/chart.webp", isEmbed: true },
      { target: "docs/spec.pdf", isEmbed: false },
    ]);
  });

  it("rejects unsafe javascript: frontmatter URLs while keeping the rest of the Markdown note", () => {
    const parsed = parseMarkdownOrObsidianImport({
      format: "markdown",
      filename: "XSS Note.md",
      content: "---\nurl: javascript:alert(1)\n---\n# Safe Note\nContent stays safe.",
    });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]!.url).toBeNull();
    expect(parsed.errors.some((e) => e.message.includes("Ignored invalid frontmatter URL"))).toBe(
      true,
    );
  });

  it("handles malformed Markdown gracefully (unclosed frontmatter, broken wikilinks, empty notes, binary/non-UTF-8 ZIP notes)", () => {
    // 1. Unclosed YAML frontmatter fence is treated safely as body without throwing
    const unclosed = parseMarkdownOrObsidianImport({
      format: "markdown",
      filename: "Unclosed.md",
      content:
        "---\ntitle: Missing End Fence\n# Actual Heading\nBroken [[unclosed link stays intact.",
    });
    expect(unclosed.items).toHaveLength(1);
    expect(unclosed.items[0]!.content).toContain("Broken [[unclosed link stays intact.");

    // 2. Empty/stub note falls back safely to filename title while an unsafe path in the same batch is rejected into errors
    const mixedBatch = parseMarkdownOrObsidianImport({
      format: "obsidian",
      files: [
        { path: "Vault/Empty Stub.md", content: "   \n\t  " },
        { path: "../../etc/evil.md", content: "# Blocked" },
        { path: "Vault/Good.md", content: "# Valid Note\nBody text." },
      ],
    });
    expect(mixedBatch.items.map((item) => item.title)).toEqual(["Empty Stub", "Valid Note"]);
    expect(mixedBatch.errors.some((e) => e.message.includes("unsafe file path"))).toBe(true);

    // 3. Binary NUL-byte and invalid UTF-8 bytes masquerading as .md inside ZIP are safely skipped with warnings
    const badTextZip = buildTestZip([
      { name: "Vault/Valid.md", data: Buffer.from("# Valid\nSafe text."), deflate: true },
      { name: "Vault/Binary.md", data: Buffer.from([0x23, 0x20, 0x00, 0x01, 0x02]) },
      { name: "Vault/BadUtf8.md", data: Buffer.from([0xff, 0xfe, 0xfd]) },
    ]);
    const extracted = extractMarkdownFilesFromZipBuffer(badTextZip);
    expect(extracted.files).toHaveLength(1);
    expect(extracted.files[0]?.path).toBe("Vault/Valid.md");
    expect(extracted.warnings.some((w) => w.includes("Binary.md"))).toBe(true);
    expect(extracted.warnings.some((w) => w.includes("BadUtf8.md"))).toBe(true);
  });

  it("blocks all malicious ZIP path traversal variants (POSIX, Windows, absolute, drive letter, NUL byte)", () => {
    const maliciousPaths = [
      "../../etc/evil.md",
      "Vault/../../../etc/passwd.md",
      "..\\..\\Windows\\evil.md",
      "/etc/shadow.md",
      "C:\\Users\\evil.md",
      "Vault/bad\0name.md",
    ];

    for (const badPath of maliciousPaths) {
      const evilZip = buildTestZip([{ name: badPath, data: Buffer.from("# Evil") }]);
      expect(() => extractMarkdownFilesFromZipBuffer(evilZip)).toThrow(/unsafe path/i);
    }
  });

  it("enforces ZIP bomb protection against oversized deflated notes and spoofed uncompressed headers", () => {
    // 1. High-compression deflate bomb: 600 KiB of repeated bytes (> 512 KiB single-note cap) compresses to < 1 KiB
    const largeNote = Buffer.alloc(600 * 1024, "A");
    const declaredBombZip = buildTestZip([
      { name: "Vault/Bomb.md", data: largeNote, deflate: true },
    ]);
    expect(declaredBombZip.byteLength).toBeLessThan(10 * 1024);
    expect(() => extractMarkdownFilesFromZipBuffer(declaredBombZip)).toThrow(/exceeds maximum/i);

    // 2. Spoofed central-directory uncompressedSize (claims 64 bytes, inflates to 600 KiB)
    const spoofedBombZip = buildTestZip([
      {
        name: "Vault/SpoofedBomb.md",
        data: largeNote,
        deflate: true,
        spoofUncompressedSize: 64,
      },
    ]);
    expect(() => extractMarkdownFilesFromZipBuffer(spoofedBombZip)).toThrow(
      /zip bomb|corrupted|exceeds/i,
    );
  });
});

describe("ImportExportService — Markdown & Obsidian Vault PostgreSQL 17 Integration", () => {
  let dbHandle: TestDatabaseHandle;
  let storageDir: string;
  let storage: LocalStorageProvider;
  let importService: ImportExportService;
  let attachmentService: AttachmentService;
  let collectionService: CollectionService;
  let resourceService: ResourceService;

  beforeAll(async () => {
    dbHandle = await createTestDatabase();
    storageDir = mkdtempSync(join(tmpdir(), "rv-obsidian-test-"));
    storage = new LocalStorageProvider({ rootDir: storageDir });
    importService = new ImportExportService(dbHandle.db, undefined, storage);
    attachmentService = new AttachmentService({ db: dbHandle.db, storage });
    collectionService = new CollectionService(dbHandle.db);
    resourceService = new ResourceService(dbHandle.db);
  });

  afterAll(async () => {
    await dbHandle.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it("previews and imports a multi-folder Obsidian vault into nested collections, tags, metadata, and deduplicates on re-import", async () => {
    const { actor, workspaceId } = await createActorAndWorkspace(
      dbHandle.db,
      "obsidian-vault@example.com",
    );

    const vaultFiles = [
      {
        path: "KnowledgeVault/.obsidian/app.json",
        content: '{"legacyEditor":false}',
      },
      {
        path: "KnowledgeVault/Engineering/Backend/PostgreSQL Tuning.md",
        content: [
          "---",
          "title: PostgreSQL Tuning Guide",
          "url: https://www.postgresql.org/docs/current/runtime-config.html",
          "tags:",
          "  - postgres",
          "  - database",
          "aliases: [PG Tuning]",
          "favorite: true",
          "---",
          "",
          "Practical tuning checklist for shared_buffers and work_mem. See [[Query Plans]] #performance.",
        ].join("\n"),
      },
      {
        path: "KnowledgeVault/Engineering/Frontend/React Patterns.md",
        content: [
          "# React Server Components",
          "",
          "Composing server and client boundaries cleanly. Linked from [[PostgreSQL Tuning Guide|PG Guide]] #react #frontend",
        ].join("\n"),
      },
      {
        path: "KnowledgeVault/Daily/2026-12-06.md",
        content: "Daily scratchpad reviewing ![[React Patterns]] and planning roadmap. #daily",
      },
    ];

    // 1. Dry-run preview (does not mutate DB)
    const preview = await importService.previewImport(actor, workspaceId, {
      format: "obsidian",
      files: vaultFiles,
      options: { preserveFoldersAsCollections: true, extractInlineTags: true },
      duplicatePolicy: "skip",
    });

    expect(preview.format).toBe("obsidian");
    expect(preview.total).toBe(3);
    expect(preview.valid).toBe(3);
    expect(preview.duplicates).toBe(0);
    expect(preview.newCollections).toEqual(
      expect.arrayContaining(["Engineering", "Backend", "Frontend", "Daily"]),
    );
    expect(preview.newTags).toEqual(
      expect.arrayContaining(["postgres", "database", "performance", "react", "frontend", "daily"]),
    );
    expect(preview.sampleItems[0]?.sourcePath).toBe("engineering/backend/postgresql tuning.md");
    expect(preview.sampleItems[0]?.wikilinksCount).toBe(1);

    // 2. Execute import
    const executed = await importService.executeImport(actor, workspaceId, {
      format: "obsidian",
      files: vaultFiles,
      options: { preserveFoldersAsCollections: true, extractInlineTags: true },
      duplicatePolicy: "skip",
    });
    expect(executed.created).toBe(3);
    expect(executed.updated).toBe(0);
    expect(executed.skipped).toBe(0);
    expect(executed.collectionsCreated).toBe(4);
    expect(executed.tagsCreated).toBe(6);

    // Verify nested collection hierarchy (Engineering -> Backend & Frontend)
    const collections = await collectionService.list(actor, workspaceId);
    const engineering = collections.find((c) => c.name === "Engineering");
    const backend = collections.find((c) => c.name === "Backend");
    const frontend = collections.find((c) => c.name === "Frontend");
    expect(engineering?.parentId).toBeNull();
    expect(backend?.parentId).toBe(engineering?.id);
    expect(frontend?.parentId).toBe(engineering?.id);

    // Verify imported resource details, obsidian metadata & wikilinks
    const resources = await dbHandle.db
      .select()
      .from(schema.resources)
      .where(eq(schema.resources.workspaceId, workspaceId));
    expect(resources).toHaveLength(3);
    const pgNote = resources.find((r) => r.title === "PostgreSQL Tuning Guide");
    expect(pgNote?.isFavorite).toBe(true);
    expect(pgNote?.url).toBe("https://www.postgresql.org/docs/current/runtime-config.html");
    const pgObsidian = (
      pgNote?.metadata as { obsidian?: { aliases?: string[]; wikilinks?: unknown[] } }
    )?.obsidian;
    expect(pgObsidian?.aliases).toEqual(["PG Tuning"]);
    expect(pgObsidian?.wikilinks).toHaveLength(1);

    // 3. Re-import with `skip` skips all 3 (even after renaming a note without URL!)
    const reactNote = resources.find((r) => r.title === "React Server Components")!;
    await resourceService.update(actor, workspaceId, reactNote.id, {
      expectedVersion: reactNote.version,
      title: "React Server Components (Edited in RV)",
    });

    const reimportSkip = await importService.executeImport(actor, workspaceId, {
      format: "obsidian",
      files: vaultFiles,
      duplicatePolicy: "skip",
    });
    expect(reimportSkip.created).toBe(0);
    expect(reimportSkip.skipped).toBe(3);

    // 4. Re-import with `update` updates existing notes cleanly by vaultPath / normalizedUrl
    const updatedVaultFiles = vaultFiles.map((f) =>
      f.path.endsWith("2026-12-06.md")
        ? { ...f, content: "Updated daily scratchpad content #daily #updated" }
        : f,
    );
    const reimportUpdate = await importService.executeImport(actor, workspaceId, {
      format: "obsidian",
      files: updatedVaultFiles,
      duplicatePolicy: "update",
    });
    expect(reimportUpdate.updated).toBe(3);
    expect(reimportUpdate.created).toBe(0);
  });

  it("resolves internal wikilinks, preserves unresolved links & unknown frontmatter, imports and deduplicates referenced attachments, rejects spoofed binaries, and enforces workspace isolation", async () => {
    const { actor: actorA, workspaceId: wsA } = await createActorAndWorkspace(
      dbHandle.db,
      "obsidian-attachments-a@example.com",
    );
    const { actor: actorB } = await createActorAndWorkspace(
      dbHandle.db,
      "obsidian-attachments-b@example.com",
    );

    const zipBuf = buildTestZip([
      {
        name: "TeamVault/Architecture/Overview.md",
        data: Buffer.from(
          [
            "---",
            "title: System Architecture Overview",
            "aliases: [SysArch]",
            "rating: 5",
            'author: "Ada Lovelace"',
            "tags: [architecture, docs]",
            "---",
            "",
            "Core architecture diagram:",
            "![[diagram.png|System Diagram]]",
            "",
            "Specification: [Design Spec](../docs/spec.pdf)",
            "",
            "Spoofed image (should warn and remain safe): ![[spoofed.png]]",
            "",
            "Links: [[Database Guide#Indexes|DB Indexes]] and [[Unwritten Future Note]]",
          ].join("\n"),
        ),
        deflate: true,
      },
      {
        name: "TeamVault/Engineering/Database Guide.md",
        data: Buffer.from(
          [
            "---",
            "title: Database Guide",
            "---",
            "",
            "Back to [[SysArch]] and embed ![[Overview]].",
          ].join("\n"),
        ),
        deflate: true,
      },
      {
        name: "TeamVault/assets/diagram.png",
        data: VALID_PNG_BYTES,
      },
      {
        name: "TeamVault/docs/spec.pdf",
        data: VALID_PDF_BYTES,
      },
      {
        name: "TeamVault/assets/spoofed.png",
        data: Buffer.from("<html><script>alert(1)</script></html>", "utf8"),
      },
      {
        name: "TeamVault/misc/installer.exe",
        data: Buffer.from("MZnot-allowed", "utf8"),
      },
    ]);

    const extracted = extractMarkdownFilesFromZipBuffer(zipBuf);

    // 1. Preview reports files, folder structure, valid attachments, links, and warnings
    const preview = await importService.previewImport(actorA, wsA, {
      format: "obsidian",
      files: extracted.files,
      attachments: extracted.attachments,
      selectedFilesCount: extracted.selectedFilesCount,
      warnings: extracted.warnings,
      duplicatePolicy: "skip",
    });

    expect(preview.selectedFilesCount).toBe(6);
    expect(preview.detectedMarkdownCount).toBe(2);
    expect(preview.detectedAttachmentCount).toBe(2); // diagram.png + spec.pdf (spoofed.png rejected!)
    expect(preview.folderStructure).toEqual(["Architecture", "Engineering"]);
    expect(preview.resolvedLinksCount).toBe(3); // Database Guide, SysArch (alias), Overview (embed)
    expect(preview.unresolvedLinksCount).toBe(1); // Unwritten Future Note
    expect(preview.warnings?.some((w) => w.includes("spoofed.png"))).toBe(true);
    expect(preview.warnings?.some((w) => w.includes("installer.exe"))).toBe(true);

    // 2. Execute import: valid notes + valid attachments succeed despite spoofed.png & installer.exe
    const executed = await importService.executeImport(actorA, wsA, {
      format: "obsidian",
      files: extracted.files,
      attachments: extracted.attachments,
      selectedFilesCount: extracted.selectedFilesCount,
      warnings: extracted.warnings,
      duplicatePolicy: "skip",
    });

    expect(executed.created).toBe(2);
    expect(executed.failed).toBe(0);
    expect(executed.attachmentsImported).toBe(2);
    expect(executed.attachmentsDeduplicated).toBe(0);
    expect(executed.linksResolved).toBe(3);
    expect(executed.unresolvedLinks).toBe(1);
    expect(executed.warnings?.some((w) => w.includes("spoofed.png"))).toBe(true);

    // Inspect stored resources & rewritten attachment URLs
    const resources = await dbHandle.db
      .select()
      .from(schema.resources)
      .where(eq(schema.resources.workspaceId, wsA));
    const overview = resources.find((r) => r.title === "System Architecture Overview")!;
    const dbGuide = resources.find((r) => r.title === "Database Guide")!;
    expect(overview).toBeDefined();
    expect(dbGuide).toBeDefined();

    // Unknown frontmatter fields preserved verbatim without inventing fields
    const frontmatter = (overview.metadata as { frontmatter?: Record<string, unknown> })
      .frontmatter;
    expect(frontmatter?.rating).toBe(5);
    expect(frontmatter?.author).toBe("Ada Lovelace");

    // Wikilink resolution: Database Guide resolved to dbGuide.id, Unwritten Future Note preserved unresolved
    const overviewObsidian = (
      overview.metadata as {
        obsidian?: {
          wikilinks?: Array<{
            target: string;
            resolved?: boolean;
            targetResourceId?: string | null;
          }>;
        };
      }
    ).obsidian;
    const resolvedDbLink = overviewObsidian?.wikilinks?.find((w) => w.target === "Database Guide");
    const unresolvedLink = overviewObsidian?.wikilinks?.find(
      (w) => w.target === "Unwritten Future Note",
    );
    expect(resolvedDbLink?.resolved).toBe(true);
    expect(resolvedDbLink?.targetResourceId).toBe(dbGuide.id);
    expect(unresolvedLink?.resolved).toBe(false);
    expect(unresolvedLink?.targetResourceId).toBeNull();
    // Unresolved wikilink text preserved verbatim in content
    expect(overview.content).toContain("[[Unwritten Future Note]]");

    // Alias + embed wikilinks in Database Guide both resolve to overview.id
    const dbObsidian = (
      dbGuide.metadata as {
        obsidian?: {
          wikilinks?: Array<{
            target: string;
            resolved?: boolean;
            targetResourceId?: string | null;
          }>;
        };
      }
    ).obsidian;
    expect(
      dbObsidian?.wikilinks?.every((w) => w.resolved && w.targetResourceId === overview.id),
    ).toBe(true);

    // Attachment links rewritten to authenticated workspace attachment endpoints
    const attachments = await attachmentService.listForResource(actorA, wsA, overview.id);
    expect(attachments).toHaveLength(2);
    const pngAtt = attachments.find((a) => a.originalFilename === "diagram.png")!;
    const pdfAtt = attachments.find((a) => a.originalFilename === "spec.pdf")!;
    expect(overview.content).toContain(
      `![System Diagram](/api/v1/workspaces/${wsA}/attachments/${pngAtt.id}/download?inline=1)`,
    );
    expect(overview.content).toContain(
      `[Design Spec](/api/v1/workspaces/${wsA}/attachments/${pdfAtt.id}/download)`,
    );
    // Spoofed attachment was NOT stored
    expect(attachments.some((a) => a.originalFilename === "spoofed.png")).toBe(false);

    // Workspace isolation: User B cannot download User A's imported attachment
    await expect(attachmentService.getDownload(actorB, wsA, pngAtt.id)).rejects.toThrow();

    // 3. Re-import with `update` deduplicates identical attachments via SHA-256
    const reimport = await importService.executeImport(actorA, wsA, {
      format: "obsidian",
      files: extracted.files,
      attachments: extracted.attachments,
      selectedFilesCount: extracted.selectedFilesCount,
      warnings: extracted.warnings,
      duplicatePolicy: "update",
    });
    expect(reimport.updated).toBe(2);
    expect(reimport.attachmentsImported).toBe(0);
    expect(reimport.attachmentsDeduplicated).toBe(2);

    const attachmentsAfter = await attachmentService.listForResource(actorA, wsA, overview.id);
    expect(attachmentsAfter).toHaveLength(2);
  });

  it("supports single Markdown import, deep nested folders, create_duplicate policy, cross-user 403 protection, and partial import failure recovery", async () => {
    const { actor: actorA, workspaceId: wsA } = await createActorAndWorkspace(
      dbHandle.db,
      "obsidian-full-a@example.com",
    );
    const { actor: actorB } = await createActorAndWorkspace(
      dbHandle.db,
      "obsidian-full-b@example.com",
    );

    // 1. Single Markdown file import
    const singleExec = await importService.executeImport(actorA, wsA, {
      format: "markdown",
      filename: "Single Note.md",
      content:
        "---\ntitle: Single Markdown Guide\ntags: [single, guide]\n---\n\n# Single Markdown Guide\n\nSimple note with #markdown.",
      duplicatePolicy: "skip",
    });
    expect(singleExec.created).toBe(1);
    expect(singleExec.failed).toBe(0);

    // 2. Duplicate handling: `create_duplicate` creates a distinct second resource row
    const duplicateExec = await importService.executeImport(actorA, wsA, {
      format: "markdown",
      filename: "Single Note.md",
      content:
        "---\ntitle: Single Markdown Guide\ntags: [single]\n---\n\nSecond copy allowed via create_duplicate.",
      duplicatePolicy: "create_duplicate",
    });
    expect(duplicateExec.created).toBe(1);

    const singleCopies = (
      await dbHandle.db.select().from(schema.resources).where(eq(schema.resources.workspaceId, wsA))
    ).filter((r) => r.title === "Single Markdown Guide");
    expect(singleCopies).toHaveLength(2);

    // 3. Cross-user access protection: User B cannot preview, execute, or read resources in User A's workspace
    await expect(
      importService.previewImport(actorB, wsA, {
        format: "markdown",
        filename: "Hijack.md",
        content: "# Hijack",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      importService.executeImport(actorB, wsA, {
        format: "markdown",
        filename: "Hijack.md",
        content: "# Hijack",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(resourceService.getById(actorB, wsA, singleCopies[0]!.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    await expect(collectionService.list(actorB, wsA)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // 4. Partial import failure + 3-level nested folders: valid note + valid PNG succeed while an oversized
    //    note (> 512 KiB), spoofed attachment, and unsupported file report errors/warnings cleanly without rolling back valid data
    const partialResult = await importService.executeImport(actorA, wsA, {
      format: "obsidian",
      files: [
        {
          path: "DeepVault/Engineering/Backend/Postgres/Indexes.md",
          content: "# Postgres Indexes\n\nValid diagram: ![[ok.png]] and spoof ![[bad.png]]",
        },
        {
          path: "DeepVault/README.md",
          content: "# Deep Vault Home\n\nRoot index note.",
        },
        {
          path: "DeepVault/Engineering/Backend/Postgres/Oversized.md",
          content: `# Too Big\n${"x".repeat(600 * 1024)}`,
        },
      ],
      attachments: [
        { path: "DeepVault/assets/ok.png", payload: VALID_PNG_BYTES },
        { path: "DeepVault/assets/bad.png", payload: Buffer.from("<html>not-a-png</html>") },
      ],
      warnings: ["Skipped unsupported file 'DeepVault/scripts/run.exe'."],
      duplicatePolicy: "skip",
    });

    expect(partialResult.created).toBe(2);
    expect(partialResult.failed).toBe(1); // Oversized.md rejected cleanly
    expect(partialResult.attachmentsImported).toBe(1); // ok.png succeeded
    expect(partialResult.errors.some((e) => e.message.includes("exceeds 512 KB"))).toBe(true);
    expect(partialResult.warnings?.some((w) => w.includes("bad.png"))).toBe(true);
    expect(partialResult.warnings?.some((w) => w.includes("run.exe"))).toBe(true);

    // Verify 3-level nested collections: Engineering -> Backend -> Postgres
    const cols = await collectionService.list(actorA, wsA);
    const eng = cols.find((c) => c.name === "Engineering");
    const backend = cols.find((c) => c.name === "Backend");
    const pg = cols.find((c) => c.name === "Postgres");
    expect(eng?.parentId).toBeNull();
    expect(backend?.parentId).toBe(eng?.id);
    expect(pg?.parentId).toBe(backend?.id);
  });
});
