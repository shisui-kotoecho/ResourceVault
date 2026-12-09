import { describe, expect, it } from "vitest";
import {
  createApiTokenSchema,
  createCollectionSchema,
  createResourceSchema,
  createTagSchema,
  createWorkspaceSchema,
  exportQuerySchema,
  importExecuteSchema,
  importPreviewSchema,
  importRequestSchema,
  resourceListQuerySchema,
  toggleArchiveSchema,
  toggleFavoriteSchema,
  updateCollectionSchema,
  updateResourceSchema,
  updateTagSchema,
} from "./index";

const VALID_UUID_1 = "0195f000-0000-7000-8000-000000000001";
const VALID_UUID_2 = "0195f000-0000-7000-8000-000000000002";

describe("@rv/validation domain schemas", () => {
  describe("createResourceSchema & updateResourceSchema", () => {
    it("parses valid resource creation payloads and normalizes blank optional URLs", () => {
      const parsed = createResourceSchema.parse({
        title: "  PostgreSQL Full Text Search  ",
        url: "https://www.postgresql.org/docs/current/textsearch.html",
        description: "Official PG FTS documentation",
        content: "# Notes\nUse `websearch_to_tsquery`.",
        resourceTypeSlug: "documentation",
        collectionIds: [VALID_UUID_1],
        tagIds: [VALID_UUID_2],
        isFavorite: true,
        metadata: { project: "postgres", version: "17" },
      });

      expect(parsed.title).toBe("PostgreSQL Full Text Search");
      expect(parsed.url).toBe("https://www.postgresql.org/docs/current/textsearch.html");
      expect(parsed.resourceTypeSlug).toBe("documentation");
      expect(parsed.isFavorite).toBe(true);
      expect(parsed.collectionIds).toEqual([VALID_UUID_1]);
      expect(parsed.tagIds).toEqual([VALID_UUID_2]);

      const noteResource = createResourceSchema.parse({
        title: "Architecture Idea",
        url: "   ",
        notes: "Standalone note without URL",
        resourceTypeSlug: "github_repository",
      });
      expect(noteResource.url).toBeNull();
      expect(noteResource.notes).toBe("Standalone note without URL");
      expect(noteResource.resourceTypeSlug).toBe("github_repository");
    });

    it("rejects unsafe URL schemes on create and update", () => {
      const badUrls = [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
      ];

      for (const url of badUrls) {
        expect(createResourceSchema.safeParse({ title: "Bad", url }).success).toBe(false);
        expect(updateResourceSchema.safeParse({ expectedVersion: 1, url }).success).toBe(false);
      }
    });

    it("requires positive integer expectedVersion on updateResourceSchema", () => {
      expect(updateResourceSchema.safeParse({ title: "Missing version" }).success).toBe(false);
      expect(updateResourceSchema.safeParse({ expectedVersion: 0, title: "Zero" }).success).toBe(
        false,
      );
      expect(
        updateResourceSchema.safeParse({ expectedVersion: 2, title: "Valid", url: null }).success,
      ).toBe(true);
    });

    it("defaults toggle favorite & archive schemas safely", () => {
      expect(toggleFavoriteSchema.parse(undefined)).toEqual({});
      expect(toggleFavoriteSchema.parse({ isFavorite: true, expectedVersion: 3 })).toEqual({
        isFavorite: true,
        expectedVersion: 3,
      });
      expect(toggleArchiveSchema.parse(undefined)).toEqual({});
      expect(toggleArchiveSchema.parse({ isArchived: false })).toEqual({ isArchived: false });
    });
  });

  describe("resourceListQuerySchema", () => {
    it("applies defaults and parses comma-separated or array filter params", () => {
      const defaults = resourceListQuerySchema.parse({});
      expect(defaults).toEqual({
        q: undefined,
        view: "all",
        collectionId: undefined,
        tagIds: [],
        resourceTypes: [],
        domain: undefined,
        sort: "date_desc",
        cursor: undefined,
        limit: 24,
      });

      const parsed = resourceListQuerySchema.parse({
        q: "  drizzle orm ",
        view: "favorites",
        collectionId: VALID_UUID_1,
        tagIds: `${VALID_UUID_1},${VALID_UUID_2},${VALID_UUID_1}`,
        resourceTypes: "github_repository,documentation",
        domain: "  GitHub.com ",
        sort: "relevance",
        limit: "50",
      });

      expect(parsed.q).toBe("drizzle orm");
      expect(parsed.view).toBe("favorites");
      expect(parsed.collectionId).toBe(VALID_UUID_1);
      expect(parsed.tagIds).toEqual([VALID_UUID_1, VALID_UUID_2]);
      expect(parsed.resourceTypes).toEqual(["github_repository", "documentation"]);
      expect(parsed.domain).toBe("github.com");
      expect(parsed.sort).toBe("relevance");
      expect(parsed.limit).toBe(50);
    });

    it("rejects invalid views, sorts, and malformed tag UUIDs", () => {
      expect(resourceListQuerySchema.safeParse({ view: "unknown" }).success).toBe(false);
      expect(resourceListQuerySchema.safeParse({ sort: "random" }).success).toBe(false);
      expect(resourceListQuerySchema.safeParse({ tagIds: "not-a-uuid" }).success).toBe(false);
      expect(resourceListQuerySchema.safeParse({ limit: 500 }).success).toBe(false);
    });
  });

  describe("collection, tag, workspace, and import/export schemas", () => {
    it("validates collection create and update payloads", () => {
      const col = createCollectionSchema.parse({ name: "Design Systems", icon: "Palette" });
      expect(col.name).toBe("Design Systems");
      expect(col.icon).toBe("Palette");
      expect(col.color).toBe("neutral");
      expect(col.sortOrder).toBe(0);

      expect(createCollectionSchema.safeParse({ name: "   " }).success).toBe(false);
      expect(
        updateCollectionSchema.parse({ name: "Renamed", expectedVersion: 2 }).expectedVersion,
      ).toBe(2);
    });

    it("validates tag tones and rejects invalid colors", () => {
      const tag = createTagSchema.parse({ name: "TypeScript", color: "blue" });
      expect(tag).toEqual({ name: "TypeScript", color: "blue" });
      expect(createTagSchema.safeParse({ name: "Tag", color: "neon-green" }).success).toBe(false);
      expect(updateTagSchema.parse({ color: "emerald" })).toEqual({ color: "emerald" });
    });

    it("validates workspace creation", () => {
      expect(createWorkspaceSchema.parse({ name: "Core Engineering" })).toEqual({
        name: "Core Engineering",
      });
      expect(createWorkspaceSchema.safeParse({ name: "" }).success).toBe(false);
      expect(createWorkspaceSchema.safeParse({ name: "Team", slug: "bad slug!" }).success).toBe(
        false,
      );
    });

    it("validates import preview/execute/request and export query payloads", () => {
      const preview = importPreviewSchema.parse({
        format: "html",
        content: '<DT><A HREF="https://example.com">Example</A></DT>',
      });
      expect(preview.duplicatePolicy).toBe("skip");

      const exec = importExecuteSchema.parse({
        format: "json",
        content: '{"version":1,"resources":[]}',
        duplicatePolicy: "update",
      });
      expect(exec.duplicatePolicy).toBe("update");

      const req = importRequestSchema.parse({
        mode: "execute",
        format: "csv",
        content: "title,url\nExample,https://example.com",
        duplicatePolicy: "create_duplicate",
      });
      expect(req.mode).toBe("execute");

      expect(importPreviewSchema.safeParse({ format: "xml", content: "x" }).success).toBe(false);
      expect(importPreviewSchema.safeParse({ format: "json", content: "" }).success).toBe(false);

      const exp = exportQuerySchema.parse({
        format: "csv",
        view: "favorites",
        tagIds: VALID_UUID_1,
      });
      expect(exp).toEqual({
        format: "csv",
        view: "favorites",
        collectionId: undefined,
        tagIds: [VALID_UUID_1],
        q: undefined,
      });
    });
  });

  describe("createApiTokenSchema", () => {
    it("trims name, deduplicates scopes, defaults channelHint to mcp, and validates expiresInDays", () => {
      const parsed = createApiTokenSchema.parse({
        name: "  Claude Desktop MCP  ",
        scopes: ["resources:read", "resources:write", "resources:read"],
        expiresInDays: 30,
      });
      expect(parsed).toEqual({
        name: "Claude Desktop MCP",
        scopes: ["resources:read", "resources:write"],
        channelHint: "mcp",
        expiresInDays: 30,
      });

      const minDays = createApiTokenSchema.parse({
        name: "One Day Token",
        scopes: ["resources:read"],
        channelHint: "extension",
        expiresInDays: 1,
      });
      expect(minDays.channelHint).toBe("extension");
      expect(minDays.expiresInDays).toBe(1);

      const maxDays = createApiTokenSchema.parse({
        name: "One Year Token",
        scopes: ["export:read"],
        channelHint: "api",
        expiresInDays: 365,
      });
      expect(maxDays.channelHint).toBe("api");
      expect(maxDays.expiresInDays).toBe(365);

      const noExpiryNull = createApiTokenSchema.parse({
        name: "Never Expires",
        scopes: ["tags:read"],
        expiresInDays: null,
      });
      expect(noExpiryNull.expiresInDays).toBeNull();
      expect(noExpiryNull.channelHint).toBe("mcp");

      const noExpiryOmitted = createApiTokenSchema.parse({
        name: "Omitted Expiry",
        scopes: ["collections:read"],
      });
      expect(noExpiryOmitted.expiresInDays).toBeUndefined();
      expect(noExpiryOmitted.channelHint).toBe("mcp");
    });

    it("rejects invalid names, empty/unknown scopes, bad channelHint, and out-of-range or non-integer expiresInDays", () => {
      expect(
        createApiTokenSchema.safeParse({ name: "   ", scopes: ["resources:read"] }).success,
      ).toBe(false);
      expect(
        createApiTokenSchema.safeParse({ name: "a".repeat(81), scopes: ["resources:read"] })
          .success,
      ).toBe(false);
      expect(createApiTokenSchema.safeParse({ name: "Empty Scopes", scopes: [] }).success).toBe(
        false,
      );
      expect(
        createApiTokenSchema.safeParse({ name: "Bad Scope", scopes: ["admin:super"] }).success,
      ).toBe(false);
      expect(
        createApiTokenSchema.safeParse({
          name: "Bad Channel",
          scopes: ["resources:read"],
          channelHint: "cli",
        }).success,
      ).toBe(false);
      expect(
        createApiTokenSchema.safeParse({
          name: "Zero Days",
          scopes: ["resources:read"],
          expiresInDays: 0,
        }).success,
      ).toBe(false);
      expect(
        createApiTokenSchema.safeParse({
          name: "Negative Days",
          scopes: ["resources:read"],
          expiresInDays: -7,
        }).success,
      ).toBe(false);
      expect(
        createApiTokenSchema.safeParse({
          name: "Too Many Days",
          scopes: ["resources:read"],
          expiresInDays: 366,
        }).success,
      ).toBe(false);
      expect(
        createApiTokenSchema.safeParse({
          name: "Float Days",
          scopes: ["resources:read"],
          expiresInDays: 7.5,
        }).success,
      ).toBe(false);
    });
  });
});
