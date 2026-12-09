import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ApiServiceError,
  getHealthReport,
  ImportExportService,
  ResourceService,
  SearchService,
  SyncService,
  WorkspaceService,
} from "@rv/api";
import { ConsoleEmailProvider, createAuth, requireActorFromHeaders } from "@rv/auth";
import { parseServerEnv } from "@rv/config";
import { isUuidV7, seedSystemResourceTypes } from "@rv/database";
import { createTestDatabase } from "@rv/database/testing";
import { LocalStorageProvider } from "@rv/storage";

const BASE_URL = "http://localhost:3000";

function extractCookieHeader(response: Response): string {
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  const cookies = getSetCookie ? getSetCookie.call(response.headers) : [];
  if (cookies.length === 0) {
    const single = response.headers.get("set-cookie");
    if (single) cookies.push(single);
  }
  return cookies
    .map((entry) => entry.split(";")[0]?.trim())
    .filter((pair): pair is string => Boolean(pair))
    .join("; ");
}

async function main(): Promise<void> {
  const tempStorageDir = await mkdtemp(path.join(os.tmpdir(), "rv-clean-install-storage-"));
  const primaryDb = await createTestDatabase({ seed: true });
  const restoredDb = await createTestDatabase({ seed: true });

  try {
    console.info(`[verify:clean] 1. Fresh PostgreSQL 17 (${primaryDb.dialect}) migrated & seeded.`);
    const reseeded = await seedSystemResourceTypes(primaryDb.db);
    if (reseeded !== 0) {
      throw new Error(`Expected idempotent seed to insert 0 rows on second run, got ${reseeded}`);
    }

    console.info(
      `[verify:clean] 2. Verifying persistent LocalStorageProvider at ${tempStorageDir}...`,
    );
    const storage = new LocalStorageProvider({ rootDir: tempStorageDir });
    const payload = Buffer.from("clean-install-probe", "utf8");
    await storage.put({
      key: "clean/probe.txt",
      body: payload,
      contentType: "text/plain",
      sizeBytes: payload.byteLength,
    });
    if (!(await storage.exists("clean/probe.txt"))) {
      throw new Error("Expected stored probe file to exist on disk.");
    }
    const health = await getHealthReport({
      checkDb: async () => ({ status: "connected", latencyMs: 1 }),
      checkStorage: () => storage.checkHealth(),
    });
    if (health.status !== "ok" || health.checks.storage?.status !== "ok") {
      throw new Error(`Expected ok health report, got ${JSON.stringify(health)}`);
    }

    console.info("[verify:clean] 3. Verifying zero-SMTP local Better Auth registration & login...");
    const mailer = new ConsoleEmailProvider({ silent: true });
    const env = parseServerEnv({
      NODE_ENV: "test",
      APP_URL: BASE_URL,
      AUTH_SECRET: "clean-install-test-secret-with-at-least-32-chars",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
      EMAIL_PROVIDER: "console",
      STORAGE_LOCAL_PATH: tempStorageDir,
    });
    const auth = createAuth({
      db: primaryDb.db,
      env,
      emailProvider: mailer,
      enableNextCookies: false,
    });

    const signUpRes = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({
          name: "Clean Installer",
          email: "clean@resourcevault.local",
          password: "CleanInstallPassword123!",
        }),
      }),
    );
    if (signUpRes.status !== 200) {
      throw new Error(`Sign-up failed with status ${signUpRes.status}`);
    }
    const signInRes = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({
          email: "clean@resourcevault.local",
          password: "CleanInstallPassword123!",
        }),
      }),
    );
    if (signInRes.status !== 200) {
      throw new Error(`Sign-in failed with status ${signInRes.status}`);
    }
    const cookie = extractCookieHeader(signInRes);
    const actor = await requireActorFromHeaders(new Headers({ cookie }), {
      auth,
      db: primaryDb.db,
    });

    const workspaceService = new WorkspaceService(primaryDb.db);
    const workspaces = await workspaceService.listForActor(actor);
    const wsId = workspaces[0]?.id;
    if (!wsId) {
      throw new Error("Personal workspace was not auto-provisioned.");
    }

    console.info("[verify:clean] 4. Verifying sync delta feed & optimistic conflict detection...");
    const resourceService = new ResourceService(primaryDb.db);
    const syncService = new SyncService(primaryDb.db);

    const initialSync = await syncService.getSyncState(actor, wsId);
    const created = await resourceService.create(actor, wsId, {
      title: "Self-Hosted Sync Guide",
      url: "https://example.org/self-hosted-sync",
      description: "Verified from a clean environment",
      resourceTypeSlug: "documentation",
      isFavorite: true,
    });
    if (!isUuidV7(created.id)) {
      throw new Error(`Expected stable UUIDv7 resource ID, got ${created.id}`);
    }

    const updated = await resourceService.update(actor, wsId, created.id, {
      expectedVersion: created.version,
      title: "Self-Hosted Sync Guide v2",
    });

    // Stale write must fail with 409 VERSION_CONFLICT (never silent overwrite)
    let conflictCaught = false;
    try {
      await resourceService.update(actor, wsId, created.id, {
        expectedVersion: created.version,
        title: "Stale Overwrite Attempt",
      });
    } catch (error) {
      if (error instanceof ApiServiceError && error.code === "VERSION_CONFLICT") {
        conflictCaught = true;
      } else {
        throw error;
      }
    }
    if (!conflictCaught) {
      throw new Error("Expected 409 VERSION_CONFLICT on stale expectedVersion.");
    }

    const delta = await syncService.getChanges(actor, wsId, { since: initialSync.latestSeq });
    if (delta.changes.length < 2 || delta.entities.resources[0]?.version !== updated.version) {
      throw new Error("Expected sync delta to include hydrated v2 resource.");
    }

    console.info("[verify:clean] 5. Verifying backup export -> clean DB restore round-trip...");
    const importExportPrimary = new ImportExportService(primaryDb.db);
    const exported = await importExportPrimary.exportWorkspace(actor, wsId, { format: "json" });

    // Restore into second brand-new clean PostgreSQL instance
    const authRestored = createAuth({
      db: restoredDb.db,
      env,
      emailProvider: new ConsoleEmailProvider({ silent: true }),
      enableNextCookies: false,
    });
    const reg2 = await authRestored.handler(
      new Request(`${BASE_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({
          name: "Clean Installer",
          email: "clean@resourcevault.local",
          password: "CleanInstallPassword123!",
        }),
      }),
    );
    const cookie2 = extractCookieHeader(reg2);
    const actor2 = await requireActorFromHeaders(new Headers({ cookie: cookie2 }), {
      auth: authRestored,
      db: restoredDb.db,
    });
    const ws2 = (await new WorkspaceService(restoredDb.db).listForActor(actor2))[0]!.id;
    const importResult = await new ImportExportService(restoredDb.db).executeImport(actor2, ws2, {
      format: "json",
      content: exported.content,
      duplicatePolicy: "skip",
    });
    const restoredSearch = await new SearchService(restoredDb.db).searchResources(actor2, ws2, {
      q: "Self-Hosted",
    });

    if (
      importResult.created !== 1 ||
      restoredSearch.items[0]?.title !== "Self-Hosted Sync Guide v2"
    ) {
      throw new Error("Restored clean DB did not match exported workspace data.");
    }

    console.info(
      "[verify:clean] SUCCESS: Clean environment install, storage, auth, sync, conflict detection, and backup/restore verified.",
    );
  } finally {
    await primaryDb.close();
    await restoredDb.close();
    await rm(tempStorageDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("[verify:clean] FAILED:", error);
  process.exitCode = 1;
});
