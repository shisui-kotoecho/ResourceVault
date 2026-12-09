import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { provisionPersonalWorkspace } from "@rv/auth";
import { schema, type Database } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { LocalStorageProvider } from "@rv/storage";
import type { ActorContext } from "@rv/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AttachmentService } from "./attachments";
import {
  extractHtmlMetadata,
  isBlockedHostname,
  isPrivateOrReservedIp,
  MetadataService,
} from "./metadata";
import { ResourceService } from "./resources";
import { UserSettingsService } from "./settings-and-audit";

async function createActorAndWorkspace(db: Database, email: string) {
  const [user] = await db
    .insert(schema.users)
    .values({ name: email.split("@")[0]!, email, emailVerified: true })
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
  return { actor, workspace: { id: provisioned.workspaceId } };
}

describe("SSRF-Protected MetadataService & IP/DNS Guards", () => {
  it("blocks all loopback, RFC1918, cloud metadata, IPv6 ULA/link-local, and IPv4-mapped private IPs", () => {
    for (const blocked of [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "64:ff9b::169.254.169.254",
    ]) {
      expect(isPrivateOrReservedIp(blocked), `Expected ${blocked} to be blocked`).toBe(true);
    }

    for (const allowed of [
      "93.184.216.34",
      "1.1.1.1",
      "8.8.8.8",
      "2606:2800:220:1:248:1893:25c8:1946",
    ]) {
      expect(isPrivateOrReservedIp(allowed), `Expected ${allowed} to be allowed`).toBe(false);
    }

    expect(isBlockedHostname("localhost")).toBe(true);
    expect(isBlockedHostname("api.localhost")).toBe(true);
    expect(isBlockedHostname("printer.local")).toBe(true);
    expect(isBlockedHostname("metadata.google.internal")).toBe(true);
    expect(isBlockedHostname("example.com")).toBe(false);
  });

  it("extracts OpenGraph, Twitter, HTML title/description, and resolved http(s) favicon", () => {
    const html = `<!doctype html><html><head>
      <title>Fallback &amp; Title</title>
      <meta property="og:title" content="ResourceVault &mdash; Docs">
      <meta name="description" content="Self-hosted bookmark manager">
      <meta property="og:site_name" content="ResourceVault">
      <link rel="shortcut icon" href="/assets/icon.png">
    </head><body></body></html>`;
    const meta = extractHtmlMetadata(html, new URL("https://docs.example.org/guide"));
    expect(meta.title).toBe("ResourceVault — Docs");
    expect(meta.description).toBe("Self-hosted bookmark manager");
    expect(meta.siteName).toBe("ResourceVault");
    expect(meta.faviconUrl).toBe("https://docs.example.org/assets/icon.png");
  });
});

describe("AttachmentService & MetadataService PostgreSQL 17 Integration", () => {
  let ctx: TestDatabaseHandle;
  let storageDir: string;

  beforeAll(async () => {
    ctx = await createTestDatabase();
    storageDir = mkdtempSync(path.join(tmpdir(), "rv-attachments-test-"));
  });

  afterAll(async () => {
    await ctx.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it("uploads, lists, downloads with sandbox headers, isolates across workspaces, and deletes attachments", async () => {
    const { actor: alice, workspace: aliceWs } = await createActorAndWorkspace(
      ctx.db,
      "alice@test.local",
    );
    const { actor: bob } = await createActorAndWorkspace(ctx.db, "bob@test.local");

    const storage = new LocalStorageProvider({
      rootDir: storageDir,
      maxFileBytes: 5 * 1024 * 1024,
    });
    const resourceService = new ResourceService(ctx.db);
    const attachmentService = new AttachmentService({ db: ctx.db, storage });

    const resource = await resourceService.create(alice, aliceWs.id, {
      title: "Architecture Diagram",
      resourceTypeSlug: "image",
    });

    // Reject spoofed HTML renamed to .png
    await expect(
      attachmentService.upload(alice, aliceWs.id, resource.id, {
        filename: "spoofed.png",
        payload: Buffer.from("<!DOCTYPE html><script>alert(1)</script>", "utf8"),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", statusCode: 400 });

    // Upload valid PNG
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03,
    ]);
    const uploaded = await attachmentService.upload(alice, aliceWs.id, resource.id, {
      filename: "../nested/diagram.png",
      payload: validPng,
    });
    expect(uploaded.originalFilename).toBe("diagram.png");
    expect(uploaded.mimeType).toBe("image/png");
    expect(uploaded.sizeBytes).toBe(validPng.byteLength);

    // Cross-tenant isolation: Bob cannot read or download Alice's attachment
    await expect(
      attachmentService.listForResource(bob, aliceWs.id, resource.id),
    ).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(attachmentService.getDownload(bob, aliceWs.id, uploaded.id)).rejects.toMatchObject(
      {
        statusCode: 403,
      },
    );

    // Download verifies hardened sandbox headers and intact byte payload
    const download = await attachmentService.getDownload(alice, aliceWs.id, uploaded.id);
    expect(download.headers["Content-Security-Policy"]).toBe("default-src 'none'; sandbox");
    expect(download.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(download.headers["Content-Disposition"]).toContain("attachment;");
    const chunks: Buffer[] = [];
    for await (const chunk of download.object.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    expect(Buffer.concat(chunks).equals(validPng)).toBe(true);

    // Delete removes DB record and blob
    await attachmentService.delete(alice, aliceWs.id, uploaded.id);
    const remaining = await attachmentService.listForResource(alice, aliceWs.id, resource.id);
    expect(remaining).toHaveLength(0);
  });

  it("blocks SSRF targets, DNS-rebinding redirects to 169.254.169.254, and fetches valid public metadata", async () => {
    const { actor, workspace } = await createActorAndWorkspace(ctx.db, "meta@test.local");

    const metaService = new MetadataService({
      db: ctx.db,
      enabled: true,
      resolveHost: async (hostname) => {
        if (hostname === "rebind.example.test") {
          return [{ address: "169.254.169.254", family: 4 }];
        }
        return [{ address: "93.184.216.34", family: 4 }];
      },
      httpRequest: async ({ url }) => {
        if (url.hostname === "redirect-to-internal.example.test") {
          return {
            statusCode: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" },
            bodyText: "",
          };
        }
        return {
          statusCode: 200,
          headers: { "content-type": "text/html" },
          bodyText:
            "<html><head><title>Public Docs</title><meta name='description' content='Verified'/></head></html>",
        };
      },
    });

    // Direct loopback / metadata IP blocked
    await expect(
      metaService.fetchMetadata(actor, workspace.id, "http://127.0.0.1:5432/"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      metaService.fetchMetadata(actor, workspace.id, "http://169.254.169.254/latest/meta-data/"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // DNS record resolving to private IP blocked
    await expect(
      metaService.fetchMetadata(actor, workspace.id, "https://rebind.example.test/page"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // Redirect hop to cloud metadata IP blocked with exact 403 FORBIDDEN
    await expect(
      metaService.fetchMetadata(actor, workspace.id, "https://redirect-to-internal.example.test/"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // Obfuscated decimal/hex loopback URLs & non-standard ports blocked with 403 FORBIDDEN
    await expect(
      metaService.fetchMetadata(actor, workspace.id, "http://2130706433/"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      metaService.fetchMetadata(actor, workspace.id, "http://0x7f000001/"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      metaService.fetchMetadata(actor, workspace.id, "https://docs.example.test:22/"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // Valid public host succeeds with pinned IP
    const okMeta = await metaService.fetchMetadata(
      actor,
      workspace.id,
      "https://docs.example.test/start",
    );
    expect(okMeta.title).toBe("Public Docs");
    expect(okMeta.description).toBe("Verified");

    // Per-user opt-out in user_settings blocks metadata fetching
    const settingsService = new UserSettingsService(ctx.db);
    await settingsService.updateForActor(actor, { metadataFetchOptIn: false });
    await expect(
      metaService.fetchMetadata(actor, workspace.id, "https://docs.example.test/start"),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
  });

  it("cleans up attachment blobs on disk when a resource is permanently deleted", async () => {
    const { actor, workspace } = await createActorAndWorkspace(ctx.db, "orphan-clean@test.local");
    const storage = new LocalStorageProvider({
      rootDir: storageDir,
      maxFileBytes: 5 * 1024 * 1024,
    });
    const resourceService = new ResourceService(ctx.db, storage);
    const attachmentService = new AttachmentService({ db: ctx.db, storage });

    const res = await resourceService.create(actor, workspace.id, {
      title: "Resource With File",
      resourceTypeSlug: "file",
    });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x09, 0x08]);
    const uploaded = await attachmentService.upload(actor, workspace.id, res.id, {
      filename: "clean-me.png",
      payload: png,
    });

    const storageKey = `workspaces/${workspace.id}/resources/${res.id}/${uploaded.id}.png`;
    expect(await storage.exists(storageKey)).toBe(true);

    await resourceService.deletePermanently(actor, workspace.id, res.id);
    expect(await storage.exists(storageKey)).toBe(false);
  });
});
