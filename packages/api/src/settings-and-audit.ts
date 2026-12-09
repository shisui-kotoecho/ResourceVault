import { WorkspaceAuthorizationService } from "@rv/auth";
import { and, asc, desc, eq, getDatabase, schema, type Database } from "@rv/database";
import type {
  ActorContext,
  AuditLogEntryDto,
  ResourceSortOption,
  UserSettingsDto,
  WorkspaceMemberDto,
} from "@rv/types";
import { RESOURCE_SORT_OPTIONS } from "@rv/types";
import { ApiServiceError } from "./errors";
import { recordAuditLog } from "./workspaces";

export const SUPPORTED_LOCALES = ["en", "es", "de", "fr", "bn"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export interface UpdateUserSettingsInput {
  readonly locale?: string;
  readonly defaultView?: "grid" | "list";
  readonly defaultSort?: ResourceSortOption;
  readonly metadataFetchOptIn?: boolean;
}

const VALID_SORTS = new Set<string>(RESOURCE_SORT_OPTIONS);
const VALID_LOCALES = new Set<string>(SUPPORTED_LOCALES);

function normalizeSort(raw: string): ResourceSortOption {
  if (raw === "updated_desc") return "date_desc";
  if (VALID_SORTS.has(raw)) return raw as ResourceSortOption;
  return "date_desc";
}

function mapUserSettingsRow(row?: schema.UserSettingsRow): UserSettingsDto {
  if (!row) {
    return {
      locale: "en",
      defaultView: "grid",
      defaultSort: "date_desc",
      metadataFetchOptIn: true,
      updatedAt: new Date(0).toISOString(),
    };
  }
  return {
    locale: VALID_LOCALES.has(row.locale) ? row.locale : "en",
    defaultView: row.defaultViewMode,
    defaultSort: normalizeSort(row.defaultSort),
    metadataFetchOptIn: row.fetchMetadataEnabled,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class UserSettingsService {
  constructor(private readonly db: Database = getDatabase()) {}

  async getForActor(actor: ActorContext): Promise<UserSettingsDto> {
    const [row] = await this.db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userId, actor.userId))
      .limit(1);

    return mapUserSettingsRow(row);
  }

  async updateForActor(
    actor: ActorContext,
    input: UpdateUserSettingsInput,
  ): Promise<UserSettingsDto> {
    if (input.locale !== undefined && !VALID_LOCALES.has(input.locale)) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        `Unsupported locale "${input.locale}". Supported locales: ${SUPPORTED_LOCALES.join(", ")}.`,
      );
    }

    if (
      input.defaultView !== undefined &&
      input.defaultView !== "grid" &&
      input.defaultView !== "list"
    ) {
      throw new ApiServiceError("VALIDATION_ERROR", "defaultView must be 'grid' or 'list'.");
    }

    if (input.defaultSort !== undefined && !VALID_SORTS.has(input.defaultSort)) {
      throw new ApiServiceError("VALIDATION_ERROR", "Invalid defaultSort value.");
    }

    const existing = await this.getForActor(actor);
    const nextLocale = input.locale ?? existing.locale;
    const nextView = input.defaultView ?? existing.defaultView;
    const nextSort = input.defaultSort ?? existing.defaultSort;
    const nextMetadata = input.metadataFetchOptIn ?? existing.metadataFetchOptIn;
    const now = new Date();

    const [saved] = await this.db
      .insert(schema.userSettings)
      .values({
        userId: actor.userId,
        locale: nextLocale,
        defaultViewMode: nextView,
        defaultSort: nextSort,
        fetchMetadataEnabled: nextMetadata,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.userSettings.userId,
        set: {
          locale: nextLocale,
          defaultViewMode: nextView,
          defaultSort: nextSort,
          fetchMetadataEnabled: nextMetadata,
          updatedAt: now,
        },
      })
      .returning();

    return mapUserSettingsRow(saved);
  }
}

export class AuditLogService {
  private readonly authz: WorkspaceAuthorizationService;

  constructor(private readonly db: Database = getDatabase()) {
    this.authz = new WorkspaceAuthorizationService(this.db);
  }

  async listForWorkspace(
    actor: ActorContext,
    workspaceId: string,
    options: { readonly limit?: number; readonly action?: string } = {},
  ): Promise<AuditLogEntryDto[]> {
    // Only workspace owners and admins can inspect audit logs
    await this.authz.assertCan(actor, "workspace:admin", workspaceId);

    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)));
    const actionFilter = options.action?.trim();

    const conditions = [eq(schema.auditLogs.workspaceId, workspaceId)];
    if (actionFilter) {
      conditions.push(eq(schema.auditLogs.action, actionFilter));
    }

    const rows = await this.db
      .select({
        id: schema.auditLogs.id,
        workspaceId: schema.auditLogs.workspaceId,
        actorUserId: schema.auditLogs.actorUserId,
        actorEmail: schema.users.email,
        actorType: schema.auditLogs.actorType,
        apiTokenId: schema.auditLogs.apiTokenId,
        action: schema.auditLogs.action,
        entityType: schema.auditLogs.entityType,
        entityId: schema.auditLogs.entityId,
        metadata: schema.auditLogs.metadata,
        createdAt: schema.auditLogs.createdAt,
      })
      .from(schema.auditLogs)
      .leftJoin(schema.users, eq(schema.auditLogs.actorUserId, schema.users.id))
      .where(and(...conditions))
      .orderBy(desc(schema.auditLogs.createdAt))
      .limit(limit);

    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      actorUserId: row.actorUserId,
      actorEmail: row.actorEmail ?? null,
      actorType:
        row.actorType === "api_token" ? "api" : (row.actorType as AuditLogEntryDto["actorType"]),
      apiTokenId: row.apiTokenId,
      action: row.action,
      entityType: row.entityType ?? "workspace",
      entityId: row.entityId,
      metadata: row.metadata ?? {},
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async listMembers(actor: ActorContext, workspaceId: string): Promise<WorkspaceMemberDto[]> {
    await this.authz.assertCan(actor, "resources:read", workspaceId);

    const rows = await this.db
      .select({
        id: schema.workspaceMembers.id,
        workspaceId: schema.workspaceMembers.workspaceId,
        userId: schema.workspaceMembers.userId,
        name: schema.users.name,
        email: schema.users.email,
        role: schema.workspaceMembers.role,
        joinedAt: schema.workspaceMembers.joinedAt,
      })
      .from(schema.workspaceMembers)
      .innerJoin(schema.users, eq(schema.workspaceMembers.userId, schema.users.id))
      .where(eq(schema.workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(schema.workspaceMembers.joinedAt));

    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      userId: row.userId,
      name: row.name,
      email: row.email,
      role: row.role,
      createdAt: row.joinedAt.toISOString(),
    }));
  }

  async recordManualAudit(
    actor: ActorContext,
    workspaceId: string,
    action: string,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.authz.assertCan(actor, "workspace:admin", workspaceId);
    await recordAuditLog(this.db, actor, {
      workspaceId,
      action,
      entityType: "workspace",
      entityId: workspaceId,
      metadata,
    });
  }
}
