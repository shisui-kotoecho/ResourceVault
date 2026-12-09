import { AuthError } from "@rv/auth";
import { and, eq, schema, type Database } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import type { ActorContext } from "@rv/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectionService } from "./collections";
import { ImportExportService } from "./import-export";
import {
  CSV_EXPORT_HEADERS,
  decodeHtmlEntities,
  escapeHtml,
  formatCsvCell,
  MAX_URL_LENGTH,
  neutralizeCsvFormula,
  normalizeUrlForDeduplication,
  parseCsvImport,
  parseCsvRows,
  parseNetscapeHtml,
  parseResourceVaultJson,
  RESOURCEVAULT_EXPORT_SCHEMA_VERSION,
  sanitizeHttpUrl,
  serializeCsv,
  serializeNetscapeHtml,
  serializeResourceVaultJson,
  type ExportableResourceItem,
} from "./import-export-parsers";
import { ResourceService } from "./resources";
import { SearchService } from "./search";
import { TagService } from "./tags";
import { WorkspaceService } from "./workspaces";

async function seedUserWithPersonalWorkspace(
  db: Database,
  email: string,
  name: string,
): Promise<{ actor: ActorContext; workspaceId: string }> {
  const [user] = await db
    .insert(schema.users)
    .values({ email, name, emailVerified: true })
    .returning();
  if (!user) throw new Error("Failed to insert test user");

  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${user.id.slice(-8)}`;
  const [workspace] = await db
    .insert(schema.workspaces)
    .values({
      name: `${name}'s Vault`,
      slug,
      type: "personal",
      ownerId: user.id,
    })
    .returning();
  if (!workspace) throw new Error("Failed to insert test workspace");

  await db.insert(schema.workspaceMembers).values({
    workspaceId: workspace.id,
    userId: user.id,
    role: "owner",
  });

  return {
    actor: {
      userId: user.id,
      email: user.email,
      authMethod: "session",
      channel: "web",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    },
    workspaceId: workspace.id,
  };
}

describe("import-export-parsers: URL sanitization & deduplication", () => {
  it("normalizes valid http/https URLs consistently", () => {
    const result = sanitizeHttpUrl(
      "  https://WWW.Example.com:443/docs/guide/?b=2&utm_source=hn&fbclid=xyz&a=1#frag  ",
    );
    expect(result).toEqual({
      ok: true,
      url: "https://WWW.Example.com:443/docs/guide/?b=2&utm_source=hn&fbclid=xyz&a=1#frag",
      normalizedUrl: "https://example.com/docs/guide?a=1&b=2",
      domain: "example.com",
    });

    expect(normalizeUrlForDeduplication("http://example.com:80/")).toBe("http://example.com");
    expect(normalizeUrlForDeduplication("https://example.com:8443/api/")).toBe(
      "https://example.com:8443/api",
    );
  });

  it("rejects malicious URL schemes, control chars, oversized URLs, and malformed strings", () => {
    const malicious = [
      "javascript:alert(1)",
      "JAVASCRIPT:void(0)",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "file:///etc/passwd",
      "file://C:/Windows/System32/cmd.exe",
      "vbscript:msgbox(1)",
      "blob:https://example.com/550e8400",
      "ftp://files.example.com/secret.zip",
      "mailto:admin@example.com",
      "https://example.com/\r\nSet-Cookie: evil=1",
      "https://example.com/\0null",
      `https://example.com/${"a".repeat(MAX_URL_LENGTH)}`,
      "not-a-valid-url",
      "   ",
    ];

    for (const candidate of malicious) {
      const result = sanitizeHttpUrl(candidate);
      expect(result.ok, `Expected rejection for: ${candidate.slice(0, 60)}`).toBe(false);
      expect(normalizeUrlForDeduplication(candidate)).toBeNull();
    }
  });
});

describe("import-export-parsers: Netscape Bookmark HTML", () => {
  it("parses nested folders, entities, timestamps, tags, descriptions, and rejects unsafe URLs", () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<script>window.__xss = true;</script>
<style>.hidden { display: none; }</style>
<DL><p>
    <DT><A HREF="https://root.example.com" ADD_DATE="1700000000">Root &amp; Home</A>
    <DD>Top-level &lt;safe&gt; description
    <DT><H3 ADD_DATE="1700000001">Engineering</H3>
    <DD>Folder description should be ignored
    <DL><p>
        <DT><H3>Databases</H3>
        <DL><p>
            <DT><A HREF="https://www.postgresql.org/docs/" ADD_DATE="1700000100" TAGS="postgres, sql , SQL" ICON_URI="https://www.postgresql.org/favicon.ico"><b>PostgreSQL</b> Docs</A>
            <DD>Official PostgreSQL &quot;17&quot; documentation
            <DT><A HREF="javascript:alert(1)">XSS Bookmarklet</A>
            <DD>Should not attach to PostgreSQL Docs
            <DT><A HREF="data:text/html,<script>alert(1)</script>">Data URI</A>
            <DT><A HREF="file:///etc/passwd">Local File</A>
        </DL><p>
        <DT><A HREF="https://drizzle.team" ICON_URI="javascript:alert(2)">Drizzle ORM</A>
    </DL><p>
</DL><p>`;

    const parsed = parseNetscapeHtml(html);

    expect(parsed.format).toBe("html");
    expect(parsed.total).toBe(6);
    expect(parsed.items).toHaveLength(3);
    expect(parsed.errors).toHaveLength(3);
    expect(parsed.errors.map((e) => e.rawUrl)).toEqual([
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
    ]);

    const [rootItem, pgItem, drizzleItem] = parsed.items;
    expect(rootItem).toMatchObject({
      title: "Root & Home",
      url: "https://root.example.com",
      description: "Top-level <safe> description",
      collections: [],
      createdAt: new Date(1700000000 * 1000).toISOString(),
    });

    expect(pgItem).toMatchObject({
      title: "PostgreSQL Docs",
      url: "https://www.postgresql.org/docs/",
      normalizedUrl: "https://postgresql.org/docs",
      domain: "postgresql.org",
      description: 'Official PostgreSQL "17" documentation',
      collections: ["Engineering / Databases"],
      tags: ["postgres", "sql"],
      faviconUrl: "https://www.postgresql.org/favicon.ico",
      resourceType: "bookmark",
    });

    expect(drizzleItem).toMatchObject({
      title: "Drizzle ORM",
      collections: ["Engineering"],
      faviconUrl: null,
    });

    expect(parsed.collections.map((c) => c.name)).toEqual([
      "Engineering / Databases",
      "Engineering",
    ]);
    expect(parsed.tags.map((t) => t.slug)).toEqual(["postgres", "sql"]);
  });

  it("serializes and round-trips Netscape Bookmark HTML with escaped entities and nested folders", () => {
    const items: ExportableResourceItem[] = [
      {
        title: 'Docs & "Guides" <v1>',
        url: "https://example.com/docs?a=1&b=2",
        description: "Multi-line\ndescription & notes",
        content: null,
        resourceType: "documentation",
        faviconUrl: "https://example.com/favicon.ico",
        isFavorite: true,
        isArchived: false,
        collections: ["Databases"],
        htmlCollectionPaths: ["Engineering / Databases"],
        tags: ["postgres", "fts"],
        metadata: {},
        createdAt: "2025-03-15T12:00:00.000Z",
        updatedAt: "2025-03-15T12:00:00.000Z",
      },
      {
        title: "Note Without URL",
        url: null,
        description: "Skipped in HTML bookmark export",
        content: "Body",
        resourceType: "note",
        faviconUrl: null,
        isFavorite: false,
        isArchived: false,
        collections: [],
        tags: [],
        metadata: {},
        createdAt: "2025-03-15T12:00:00.000Z",
        updatedAt: "2025-03-15T12:00:00.000Z",
      },
      {
        title: "Unsafe URL Filtered Out",
        url: "javascript:alert(1)",
        description: null,
        content: null,
        resourceType: "bookmark",
        faviconUrl: null,
        isFavorite: false,
        isArchived: false,
        collections: [],
        tags: [],
        metadata: {},
        createdAt: "2025-03-15T12:00:00.000Z",
        updatedAt: "2025-03-15T12:00:00.000Z",
      },
    ];

    const html = serializeNetscapeHtml(items, { title: "Alice's <Vault>" });
    expect(html).toContain("<!DOCTYPE NETSCAPE-Bookmark-file-1>");
    expect(html).toContain(escapeHtml("Alice's <Vault>"));
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("Note Without URL");

    const reparsed = parseNetscapeHtml(html);
    expect(reparsed.errors).toHaveLength(0);
    expect(reparsed.items).toHaveLength(1);
    expect(reparsed.items[0]).toMatchObject({
      title: 'Docs & "Guides" <v1>',
      url: "https://example.com/docs?a=1&b=2",
      description: "Multi-line description & notes",
      collections: ["Engineering / Databases"],
      tags: ["postgres", "fts"],
      faviconUrl: "https://example.com/favicon.ico",
      createdAt: "2025-03-15T12:00:00.000Z",
    });

    expect(decodeHtmlEntities("A &amp; B &#39;C&#39; &#x3C;D&#x3E;")).toBe("A & B 'C' <D>");
  });
});

describe("import-export-parsers: ResourceVault JSON (schema v1)", () => {
  it("parses lossless schema v1 JSON, blocks prototype pollution & malicious URLs, and round-trips", () => {
    const rawJson = JSON.stringify({
      schemaVersion: RESOURCEVAULT_EXPORT_SCHEMA_VERSION,
      exportedAt: "2025-05-01T10:00:00.000Z",
      source: "resourcevault",
      collections: [
        { name: "Engineering", slug: "engineering", icon: "Code2", color: "blue", sortOrder: 1 },
        {
          name: "Databases",
          slug: "databases",
          parentSlug: "engineering",
          description: "SQL references",
          icon: "Database",
          color: "emerald",
          sortOrder: 2,
        },
      ],
      tags: [{ name: "PostgreSQL", slug: "postgresql", color: "cyan" }],
      resources: [
        {
          title: "PostgreSQL Indexing",
          url: "https://postgresql.org/docs/indexes",
          description: "GIN and GiST indexes",
          content: "# Markdown Notes\n- Use `tsvector` triggers.",
          resourceType: "documentation",
          isFavorite: true,
          isArchived: false,
          collections: ["Databases"],
          tags: ["PostgreSQL", "Search"],
          metadata: JSON.parse(
            '{"version":"17","__proto__":{"polluted":true},"constructor":{"bad":1},"nested":{"ok":true}}',
          ),
          createdAt: "2025-05-01T08:00:00.000Z",
          updatedAt: "2025-05-01T09:00:00.000Z",
        },
        {
          title: "Offline Idea Note",
          url: null,
          content: "Standalone note without URL",
          resourceType: "note",
          isFavorite: false,
          isArchived: true,
          collections: [],
          tags: [],
          metadata: { priority: "high" },
        },
        {
          title: "Evil JS",
          url: "javascript:alert(1)",
        },
        {
          title: "Evil Data",
          url: "data:text/html,<h1>x</h1>",
        },
        {
          title: "Evil File",
          url: "file:///etc/hosts",
        },
        {
          title: "   ",
          url: "https://missing-title.example.com",
        },
      ],
    });

    const parsed = parseResourceVaultJson(rawJson);
    expect(parsed.format).toBe("json");
    expect(parsed.total).toBe(6);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.errors).toHaveLength(4);

    const [first, second] = parsed.items;
    expect(first).toMatchObject({
      title: "PostgreSQL Indexing",
      url: "https://postgresql.org/docs/indexes",
      content: "# Markdown Notes\n- Use `tsvector` triggers.",
      resourceType: "documentation",
      isFavorite: true,
      hasExplicitFavorite: true,
      isArchived: false,
      hasExplicitArchived: true,
      collections: ["Databases"],
      tags: ["PostgreSQL", "Search"],
    });
    expect(Object.prototype.hasOwnProperty.call(first!.metadata, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(first!.metadata, "constructor")).toBe(false);
    expect(first!.metadata).toEqual({ version: "17", nested: { ok: true } });

    expect(second).toMatchObject({
      title: "Offline Idea Note",
      url: null,
      normalizedUrl: null,
      resourceType: "note",
      isArchived: true,
    });

    // Serialize valid items back to JSON and verify lossless round-trip
    const serialized = serializeResourceVaultJson({
      workspace: { id: "ws-1", name: "Engineering Vault", slug: "eng-vault" },
      collections: parsed.collections.map((c) => ({
        name: c.name,
        slug: c.slug,
        description: c.description,
        ...(c.icon ? { icon: c.icon } : {}),
        ...(c.color ? { color: c.color } : {}),
        parentSlug: c.parentSlug,
        ...(c.sortOrder !== null ? { sortOrder: c.sortOrder } : {}),
      })),
      tags: parsed.tags.map((t) => ({
        name: t.name,
        slug: t.slug,
        ...(t.color ? { color: t.color } : {}),
      })),
      resources: parsed.items.map((item) => ({
        title: item.title,
        url: item.url,
        description: item.description,
        content: item.content,
        resourceType: item.resourceType,
        faviconUrl: item.faviconUrl,
        isFavorite: item.isFavorite,
        isArchived: item.isArchived,
        collections: item.collections,
        tags: item.tags,
        metadata: item.metadata,
        createdAt: item.createdAt ?? "2025-05-01T08:00:00.000Z",
        updatedAt: item.updatedAt ?? "2025-05-01T09:00:00.000Z",
      })),
    });

    const reparsed = parseResourceVaultJson(serialized);
    expect(reparsed.errors).toHaveLength(0);
    expect(reparsed.items).toHaveLength(2);
    expect(reparsed.items[0]).toMatchObject({
      title: "PostgreSQL Indexing",
      content: "# Markdown Notes\n- Use `tsvector` triggers.",
      isFavorite: true,
      metadata: { version: "17", nested: { ok: true } },
    });
    expect(reparsed.items[1]).toMatchObject({
      title: "Offline Idea Note",
      url: null,
      isArchived: true,
      metadata: { priority: "high" },
    });
  });

  it("reports structured errors on malformed JSON or unsupported schemaVersion", () => {
    expect(parseResourceVaultJson("").errors).toHaveLength(1);
    expect(parseResourceVaultJson("{invalid").errors[0]?.message).toContain("Invalid JSON");
    expect(parseResourceVaultJson("[]").errors[0]?.message).toContain("export object");
    expect(
      parseResourceVaultJson(JSON.stringify({ schemaVersion: 99, resources: [] })).errors[0]
        ?.message,
    ).toContain("schemaVersion");
    expect(
      parseResourceVaultJson(JSON.stringify({ schemaVersion: 1 })).errors[0]?.message,
    ).toContain("resources");
  });
});

describe("import-export-parsers: RFC-4180 CSV & formula-injection neutralization", () => {
  it("neutralizes OWASP CSV formula triggers (=, +, -, @, leading whitespace, tab, CR) on export", () => {
    expect(neutralizeCsvFormula("=SUM(A1:A10)")).toBe("'=SUM(A1:A10)");
    expect(neutralizeCsvFormula("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(neutralizeCsvFormula("-2+3+cmd|' /C calc'!A0")).toBe("'-2+3+cmd|' /C calc'!A0");
    expect(neutralizeCsvFormula("@SUM(1+1)*cmd|' /C calc'!A0")).toBe(
      "'@SUM(1+1)*cmd|' /C calc'!A0",
    );
    expect(neutralizeCsvFormula('  =HYPERLINK("https://evil.test")')).toBe(
      '\'  =HYPERLINK("https://evil.test")',
    );
    expect(neutralizeCsvFormula("\t=1+1")).toBe("'\t=1+1");
    expect(neutralizeCsvFormula("\rHello")).toBe("'\rHello");
    expect(neutralizeCsvFormula("Normal Title")).toBe("Normal Title");

    // Idempotent: already-neutralized strings are not double-prefixed
    expect(neutralizeCsvFormula("'=SUM(A1:A10)")).toBe("'=SUM(A1:A10)");

    // Quotes cells with commas, quotes, or newlines after formula neutralization
    expect(formatCsvCell('=HYPERLINK("http://evil.test","click")')).toBe(
      '"\'=HYPERLINK(""http://evil.test"",""click"")"',
    );
  });

  it("parses RFC-4180 CSV with BOM, quoted commas/quotes/newlines, aliases, and rejects malicious URLs", () => {
    const csv = [
      "\uFEFFtitle,url,description,resourceType,collections,tags,isFavorite,isArchived",
      '"React ""Hooks"" Guide",https://react.dev/reference,"Line 1\r\nLine 2, with comma",documentation,"Frontend; React Docs","react; hooks",true,false',
      '"Standalone Note","","Offline ideas",note,"Ideas","brainstorm, personal",yes,1',
      '"",https://www.github.com/org/repo,"Fallback title to domain",github_repository,"Code","oss",0,no',
      '"Bad JS",javascript:alert(1),"Blocked",bookmark,"","",false,false',
      '"Bad Data","data:text/html,<script>x</script>","Blocked",bookmark,"","",false,false',
      '"Bad File",file:///etc/passwd,"Blocked",bookmark,"","",false,false',
      '"","","Missing both title and url",note,"","",false,false',
    ].join("\r\n");

    const parsed = parseCsvImport(csv);
    expect(parsed.format).toBe("csv");
    expect(parsed.total).toBe(7);
    expect(parsed.items).toHaveLength(3);
    expect(parsed.errors).toHaveLength(4);

    expect(parsed.items[0]).toMatchObject({
      title: 'React "Hooks" Guide',
      url: "https://react.dev/reference",
      description: "Line 1\r\nLine 2, with comma",
      resourceType: "documentation",
      collections: ["Frontend", "React Docs"],
      tags: ["react", "hooks"],
      isFavorite: true,
      hasExplicitFavorite: true,
      isArchived: false,
      hasExplicitArchived: true,
    });

    expect(parsed.items[1]).toMatchObject({
      title: "Standalone Note",
      url: null,
      resourceType: "note",
      collections: ["Ideas"],
      tags: ["brainstorm", "personal"],
      isFavorite: true,
      isArchived: true,
    });

    expect(parsed.items[2]).toMatchObject({
      title: "github.com",
      url: "https://www.github.com/org/repo",
      resourceType: "github_repository",
      isFavorite: false,
      isArchived: false,
    });
  });

  it("serializes CSV with formula neutralization and round-trips safe resources cleanly", () => {
    const items: ExportableResourceItem[] = [
      {
        title: "Drizzle ORM, Docs",
        url: "https://orm.drizzle.team/docs",
        description: 'SQL "type-safe" ORM\nfor PostgreSQL',
        content: null,
        resourceType: "documentation",
        faviconUrl: null,
        isFavorite: true,
        isArchived: false,
        collections: ["Backend", "SQL"],
        tags: ["drizzle", "postgres"],
        metadata: {},
        createdAt: "2025-05-01T00:00:00.000Z",
        updatedAt: "2025-05-01T00:00:00.000Z",
      },
      {
        title: "=cmd|' /C calc'!A0",
        url: "https://example.com/formula",
        description: "+1+1 dangerous cell",
        content: null,
        resourceType: "bookmark",
        faviconUrl: null,
        isFavorite: false,
        isArchived: true,
        collections: ["-InjectedCol"],
        tags: ["@InjectedTag"],
        metadata: {},
        createdAt: "2025-05-01T00:00:00.000Z",
        updatedAt: "2025-05-01T00:00:00.000Z",
      },
    ];

    const csv = serializeCsv(items);
    const parsedRows = parseCsvRows(csv);
    expect(parsedRows.error).toBeUndefined();
    expect(parsedRows.rows[0]).toEqual([...CSV_EXPORT_HEADERS]);
    // Verify dangerous row cells are neutralized with leading apostrophe
    expect(parsedRows.rows[2]?.[0]).toBe("'=cmd|' /C calc'!A0");
    expect(parsedRows.rows[2]?.[2]).toBe("'+1+1 dangerous cell");
    expect(parsedRows.rows[2]?.[4]).toBe("'-InjectedCol");
    expect(parsedRows.rows[2]?.[5]).toBe("'@InjectedTag");

    // Round-trip safe item
    const reparsed = parseCsvImport(csv);
    expect(reparsed.errors).toHaveLength(0);
    expect(reparsed.items[0]).toMatchObject({
      title: "Drizzle ORM, Docs",
      url: "https://orm.drizzle.team/docs",
      description: 'SQL "type-safe" ORM\nfor PostgreSQL',
      resourceType: "documentation",
      collections: ["Backend", "SQL"],
      tags: ["drizzle", "postgres"],
      isFavorite: true,
      isArchived: false,
    });
  });

  it("reports structured errors on unclosed quotes or missing required CSV headers", () => {
    const unclosed = parseCsvImport('title,url\n"unterminated,https://example.com');
    expect(unclosed.total).toBe(0);
    expect(unclosed.errors[0]?.message).toContain("unclosed quoted field");

    const badHeaders = parseCsvImport("foo,bar\n1,2");
    expect(badHeaders.total).toBe(0);
    expect(badHeaders.errors[0]?.message).toContain("title");
  });
});

describe("ImportExportService (PostgreSQL / PGlite)", () => {
  let handle: TestDatabaseHandle;
  let db: Database;
  let importExportService: ImportExportService;
  let resourceService: ResourceService;
  let collectionService: CollectionService;
  let tagService: TagService;
  let searchService: SearchService;
  let workspaceService: WorkspaceService;

  let userA: ActorContext;
  let wsA: string;
  let userB: ActorContext;
  let wsB: string;

  beforeAll(async () => {
    handle = await createTestDatabase({ seed: true });
    db = handle.db;
    importExportService = new ImportExportService(db);
    resourceService = new ResourceService(db);
    collectionService = new CollectionService(db);
    tagService = new TagService(db);
    searchService = new SearchService(db);
    workspaceService = new WorkspaceService(db);

    const a = await seedUserWithPersonalWorkspace(db, "import-alice@example.test", "Alice");
    userA = a.actor;
    wsA = a.workspaceId;

    const b = await seedUserWithPersonalWorkspace(db, "import-bob@example.test", "Bob");
    userB = b.actor;
    wsB = b.workspaceId;
  });

  afterAll(async () => {
    await handle.close();
  });

  it("performs dry-run preview without mutating DB and reports valid, invalid, duplicates, and new entities", async () => {
    const ws = await workspaceService.createTeamWorkspace(userA, { name: "Preview Lab" });

    await resourceService.create(userA, ws.id, {
      title: "Existing React Docs",
      url: "https://react.dev/learn",
      resourceTypeSlug: "documentation",
    });

    const csv = [
      "title,url,description,resourceType,collections,tags,isFavorite,isArchived",
      '"React Duplicate",https://www.react.dev/learn/?utm_source=twitter,"Already saved",documentation,"SkippedOnlyCol","SkippedOnlyTag",false,false',
      '"Next.js Docs",https://nextjs.org/docs,"Framework docs",documentation,"Web Frameworks","nextjs; react",true,false',
      '"Bad XSS",javascript:alert(1),"Malicious",bookmark,"EvilCol","EvilTag",false,false',
    ].join("\r\n");

    const preview = await importExportService.previewImport(userA, ws.id, {
      format: "csv",
      content: csv,
      duplicatePolicy: "skip",
    });

    expect(preview).toMatchObject({
      format: "csv",
      duplicatePolicy: "skip",
      total: 3,
      valid: 2,
      invalid: 1,
      duplicates: 1,
      newCollections: ["Web Frameworks"],
      newTags: ["nextjs", "react"],
    });
    expect(preview.errors).toHaveLength(1);
    expect(preview.sampleItems).toEqual([
      expect.objectContaining({
        title: "React Duplicate",
        isDuplicate: true,
        action: "skip",
      }),
      expect.objectContaining({
        title: "Next.js Docs",
        isDuplicate: false,
        action: "create",
      }),
    ]);

    // Verify DB was NOT mutated by dry-run preview
    const stats = await searchService.getWorkspaceStats(userA, ws.id);
    expect(stats.totalResources).toBe(1);
    expect(stats.collectionsCount).toBe(0);
    expect(await tagService.list(userA, ws.id)).toHaveLength(0);

    // Document-level parse error reports invalid === 1 and descriptive error
    const brokenPreview = await importExportService.previewImport(userA, ws.id, {
      format: "json",
      content: "{broken json",
    });
    expect(brokenPreview.total).toBe(0);
    expect(brokenPreview.valid).toBe(0);
    expect(brokenPreview.invalid).toBe(1);
    expect(brokenPreview.errors[0]?.message).toContain("Invalid JSON");
  });

  it("enforces duplicate policies (skip, update, create_duplicate) for DB and intra-batch duplicates", async () => {
    const ws = await workspaceService.createTeamWorkspace(userA, { name: "Dedup Lab" });

    const existing = await resourceService.create(userA, ws.id, {
      title: "Original Drizzle",
      url: "https://orm.drizzle.team/docs",
      description: "Initial description",
      metadata: { original: true },
    });

    const payloadJson = JSON.stringify({
      schemaVersion: 1,
      resources: [
        {
          title: "Updated Drizzle Title",
          url: "https://www.orm.drizzle.team/docs/?utm_campaign=spring",
          description: "Refreshed description",
          isFavorite: true,
          collections: ["ORM Docs"],
          tags: ["drizzle"],
          metadata: { imported: true },
        },
        {
          title: "Fresh Vite Guide",
          url: "https://vite.dev/guide",
          tags: ["vite"],
        },
        {
          title: "Fresh Vite Duplicate In Batch",
          url: "https://www.vite.dev/guide/#intro",
          description: "Batch duplicate",
          tags: ["tooling"],
        },
      ],
    });

    // 1. Policy: skip
    const skipResult = await importExportService.executeImport(userA, ws.id, {
      format: "json",
      content: payloadJson,
      duplicatePolicy: "skip",
    });
    expect(skipResult).toMatchObject({
      format: "json",
      duplicatePolicy: "skip",
      total: 3,
      created: 1,
      updated: 0,
      skipped: 2,
      failed: 0,
    });

    const afterSkipExisting = await resourceService.getById(userA, ws.id, existing.id);
    expect(afterSkipExisting.title).toBe("Original Drizzle");
    expect(afterSkipExisting.version).toBe(1);

    // 2. Policy: update
    const updateResult = await importExportService.executeImport(userA, ws.id, {
      format: "json",
      content: payloadJson,
      duplicatePolicy: "update",
    });
    expect(updateResult).toMatchObject({
      format: "json",
      duplicatePolicy: "update",
      total: 3,
      created: 0,
      updated: 3,
      skipped: 0,
      failed: 0,
      collectionsCreated: 1,
    });

    const afterUpdateExisting = await resourceService.getById(userA, ws.id, existing.id);
    expect(afterUpdateExisting.title).toBe("Updated Drizzle Title");
    expect(afterUpdateExisting.description).toBe("Refreshed description");
    expect(afterUpdateExisting.isFavorite).toBe(true);
    expect(afterUpdateExisting.version).toBe(2);
    expect(afterUpdateExisting.metadata).toEqual({ original: true, imported: true });
    expect(afterUpdateExisting.collections.map((c) => c.name)).toContain("ORM Docs");
    expect(afterUpdateExisting.tags.map((t) => t.slug)).toContain("drizzle");

    // 3. Policy: create_duplicate
    const dupResult = await importExportService.executeImport(userA, ws.id, {
      format: "json",
      content: JSON.stringify({
        schemaVersion: 1,
        resources: [
          {
            title: "Drizzle Duplicate Copy",
            url: "https://orm.drizzle.team/docs",
          },
        ],
      }),
      duplicatePolicy: "create_duplicate",
    });
    expect(dupResult).toMatchObject({
      created: 1,
      updated: 0,
      skipped: 0,
      failed: 0,
    });

    const allInWs = await searchService.searchResources(userA, ws.id, { limit: 20 });
    expect(allInWs.totalCount).toBe(3); // existing + Vite + Drizzle duplicate copy
  });

  it("achieves lossless round-trip export & re-import across JSON, Netscape HTML, and CSV plus filtered exports", async () => {
    const sourceWs = await workspaceService.createTeamWorkspace(userA, { name: "Export Source" });

    const parentCol = await collectionService.create(userA, sourceWs.id, {
      name: "Engineering",
      icon: "Code2",
      color: "blue",
    });
    const childCol = await collectionService.create(userA, sourceWs.id, {
      name: "Databases",
      parentId: parentCol.id,
      icon: "Database",
      color: "emerald",
    });
    const tagPg = await tagService.create(userA, sourceWs.id, {
      name: "PostgreSQL",
      color: "cyan",
    });
    const tagSec = await tagService.create(userA, sourceWs.id, {
      name: "Security",
      color: "rose",
    });

    await resourceService.create(userA, sourceWs.id, {
      title: "PostgreSQL 17 Manual",
      url: "https://www.postgresql.org/docs/17/",
      description: "Complete PostgreSQL 17 documentation.",
      notes: "# PG Notes\nRemember GIN indexes on `search_vector`.",
      resourceTypeSlug: "documentation",
      collectionIds: [childCol.id],
      tagIds: [tagPg.id],
      isFavorite: true,
      metadata: { release: "17.0" },
    });

    await resourceService.create(userA, sourceWs.id, {
      title: "=Formula Threat Note",
      description: "@archived security checklist",
      notes: "Zero-trust checklist.",
      resourceTypeSlug: "note",
      collectionIds: [parentCol.id],
      tagIds: [tagSec.id],
      isFavorite: false,
      isArchived: true,
      metadata: { severity: "high" },
    });

    const trashedRes = await resourceService.create(userA, sourceWs.id, {
      title: "Trashed Item",
      url: "https://trash.example.com",
    });
    await resourceService.moveToTrash(userA, sourceWs.id, trashedRes.id);

    // 1. Lossless JSON export -> re-import into fresh target workspace
    const jsonExport = await importExportService.exportWorkspace(userA, sourceWs.id, {
      format: "json",
    });
    expect(jsonExport.contentType).toBe("application/json; charset=utf-8");
    expect(jsonExport.filename).toMatch(/^resourcevault-export-source-\d{4}-\d{2}-\d{2}\.json$/);
    expect(jsonExport.resourceCount).toBe(2); // Active + Archived, excludes Trash

    const jsonTargetWs = await workspaceService.createTeamWorkspace(userA, { name: "JSON Target" });
    const jsonImportResult = await importExportService.executeImport(userA, jsonTargetWs.id, {
      format: "json",
      content: jsonExport.content,
      duplicatePolicy: "skip",
    });
    expect(jsonImportResult).toMatchObject({
      total: 2,
      created: 2,
      failed: 0,
      collectionsCreated: 2,
      tagsCreated: 2,
    });

    const importedCols = await collectionService.list(userA, jsonTargetWs.id);
    const importedParent = importedCols.find((c) => c.slug === "engineering");
    const importedChild = importedCols.find((c) => c.slug === "databases");
    expect(importedParent).toBeDefined();
    expect(importedChild?.parentId).toBe(importedParent?.id);

    const importedActive = await searchService.searchResources(userA, jsonTargetWs.id, {
      view: "all",
    });
    expect(importedActive.totalCount).toBe(1);
    expect(importedActive.items[0]).toMatchObject({
      title: "PostgreSQL 17 Manual",
      content: "# PG Notes\nRemember GIN indexes on `search_vector`.",
      isFavorite: true,
      metadata: { release: "17.0" },
    });

    const importedArchived = await searchService.searchResources(userA, jsonTargetWs.id, {
      view: "archive",
    });
    expect(importedArchived.totalCount).toBe(1);
    expect(importedArchived.items[0]).toMatchObject({
      title: "=Formula Threat Note",
      url: null,
      isArchived: true,
      metadata: { severity: "high" },
    });

    // 2. Netscape HTML export -> re-import into fresh workspace
    const htmlExport = await importExportService.exportWorkspace(userA, sourceWs.id, {
      format: "html",
    });
    expect(htmlExport.contentType).toBe("text/html; charset=utf-8");
    expect(htmlExport.filename).toMatch(/\.html$/);
    expect(htmlExport.content).toContain("<H3>Engineering</H3>");
    expect(htmlExport.content).toContain("<H3>Databases</H3>");

    const htmlTargetWs = await workspaceService.createTeamWorkspace(userA, { name: "HTML Target" });
    const htmlImportResult = await importExportService.executeImport(userA, htmlTargetWs.id, {
      format: "html",
      content: htmlExport.content,
    });
    expect(htmlImportResult).toMatchObject({
      total: 1, // Only URL-bearing bookmark exported in Netscape HTML
      created: 1,
      failed: 0,
    });
    const htmlImportedItems = await searchService.searchResources(userA, htmlTargetWs.id, {});
    expect(htmlImportedItems.items[0]).toMatchObject({
      title: "PostgreSQL 17 Manual",
      url: "https://www.postgresql.org/docs/17/",
      description: "Complete PostgreSQL 17 documentation.",
    });
    expect(htmlImportedItems.items[0]?.collections.map((c) => c.name)).toEqual([
      "Engineering / Databases",
    ]);
    expect(htmlImportedItems.items[0]?.tags.map((t) => t.slug)).toEqual(["postgresql"]);

    // 3. CSV export verifies formula neutralization + filtered views (favorites / archive / trash / q)
    const csvExport = await importExportService.exportWorkspace(userA, sourceWs.id, {
      format: "csv",
    });
    expect(csvExport.contentType).toBe("text/csv; charset=utf-8");
    expect(csvExport.filename).toMatch(/\.csv$/);
    expect(csvExport.content).toContain("'=Formula Threat Note");
    expect(csvExport.content).toContain("'@archived security checklist");

    const favOnlyExport = await importExportService.exportWorkspace(userA, sourceWs.id, {
      format: "json",
      view: "favorites",
    });
    expect(favOnlyExport.resourceCount).toBe(1);

    const trashOnlyExport = await importExportService.exportWorkspace(userA, sourceWs.id, {
      format: "json",
      view: "trash",
    });
    expect(trashOnlyExport.resourceCount).toBe(1);

    const queryExport = await importExportService.exportWorkspace(userA, sourceWs.id, {
      format: "json",
      q: "PostgreSQL",
      collectionId: childCol.id,
      tagIds: [tagPg.id],
    });
    expect(queryExport.resourceCount).toBe(1);

    // Verify audit logs recorded both export and import
    const audits = await db
      .select({ action: schema.auditLogs.action })
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.workspaceId, sourceWs.id));
    expect(audits.map((a) => a.action)).toContain("resource.export");

    const importAudits = await db
      .select({ action: schema.auditLogs.action })
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.workspaceId, jsonTargetWs.id));
    expect(importAudits.map((a) => a.action)).toContain("resource.import");
  });

  it("enforces strict multi-tenant isolation and RBAC (viewer/editor/PAT scopes)", async () => {
    const sampleJson = JSON.stringify({
      schemaVersion: 1,
      resources: [{ title: "Test Item", url: "https://example.org" }],
    });

    // User B cannot preview, execute import, or export User A's personal workspace
    await expect(
      importExportService.previewImport(userB, wsA, { format: "json", content: sampleJson }),
    ).rejects.toThrow(AuthError);
    await expect(
      importExportService.executeImport(userB, wsA, { format: "json", content: sampleJson }),
    ).rejects.toThrow(AuthError);
    await expect(
      importExportService.exportWorkspace(userB, wsA, { format: "json" }),
    ).rejects.toThrow(AuthError);

    // Shared Team Workspace: Viewer can export but CANNOT preview or execute import
    const sharedWs = await workspaceService.createTeamWorkspace(userA, { name: "RBAC Import WS" });
    await db.insert(schema.workspaceMembers).values({
      workspaceId: sharedWs.id,
      userId: userB.userId,
      role: "viewer",
    });

    await expect(
      importExportService.previewImport(userB, sharedWs.id, {
        format: "json",
        content: sampleJson,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    await expect(
      importExportService.executeImport(userB, sharedWs.id, {
        format: "json",
        content: sampleJson,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    const viewerExport = await importExportService.exportWorkspace(userB, sharedWs.id, {
      format: "json",
    });
    expect(viewerExport.resourceCount).toBe(0);

    // Promote User B to editor -> can preview, import, and export
    await db
      .update(schema.workspaceMembers)
      .set({ role: "editor" })
      .where(
        and(
          eq(schema.workspaceMembers.workspaceId, sharedWs.id),
          eq(schema.workspaceMembers.userId, userB.userId),
        ),
      );

    const editorImport = await importExportService.executeImport(userB, sharedWs.id, {
      format: "json",
      content: sampleJson,
    });
    expect(editorImport.created).toBe(1);

    // PAT without export:read or write scopes is denied
    const readOnlyPat: ActorContext = {
      ...userA,
      authMethod: "api_token",
      channel: "mcp",
      tokenWorkspaceId: sharedWs.id,
      tokenScopes: ["resources:read"],
    };
    await expect(
      importExportService.exportWorkspace(readOnlyPat, sharedWs.id, { format: "json" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      importExportService.executeImport(readOnlyPat, sharedWs.id, {
        format: "json",
        content: sampleJson,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // User B's own workspace stays completely unaffected
    const wsBStats = await searchService.getWorkspaceStats(userB, wsB);
    expect(wsBStats.totalResources).toBe(0);
  });
});
