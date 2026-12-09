import { randomBytes } from "node:crypto";
import { AuthError, WorkspaceAuthorizationService } from "@rv/auth";
import { asc, desc, eq, getDatabase, isNull, or, schema, type Database } from "@rv/database";
import type { ActorContext, ResourceTypeDto, WorkspaceDto } from "@rv/types";
import { createWorkspaceSchema, type CreateWorkspaceInput } from "@rv/validation";
import { ApiServiceError, isPgUniqueViolation } from "./errors";

export type SyncEntityType = "resource" | "collection" | "tag" | "attachment";
export type SyncOperation = "upsert" | "delete";

export interface SyncChangeInput {
  readonly workspaceId: string;
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly operation: SyncOperation;
  readonly entityVersion?: number | null;
  readonly actorId?: string | null;
}

export interface AuditLogInput {
  readonly workspaceId: string | null;
  readonly action: string;
  readonly entityType?: string | null;
  readonly entityId?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export function slugify(input: string, maxLength = 72): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}

export async function recordSyncChange(db: Database, entry: SyncChangeInput): Promise<void> {
  await db.insert(schema.syncChanges).values({
    workspaceId: entry.workspaceId,
    entityType: entry.entityType,
    entityId: entry.entityId,
    operation: entry.operation,
    entityVersion: entry.entityVersion ?? null,
    actorId: entry.actorId ?? null,
  });
}

export async function recordAuditLog(
  db: Database,
  actor: ActorContext,
  entry: AuditLogInput,
): Promise<void> {
  await db.insert(schema.auditLogs).values({
    workspaceId: entry.workspaceId,
    actorUserId: actor.userId,
    actorType: actor.channel,
    apiTokenId: actor.apiTokenId ?? null,
    action: entry.action,
    entityType: entry.entityType ?? null,
    entityId: entry.entityId ?? null,
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
    metadata: entry.metadata ?? {},
  });
}

export function mapResourceTypeRowToDto(row: schema.ResourceTypeRow): ResourceTypeDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    slug: row.slug,
    label: row.label,
    icon: row.icon,
    color: row.color,
    isSystem: row.isSystem,
    schemaHint: row.schemaHint,
  };
}

export class WorkspaceService {
  private readonly authz: WorkspaceAuthorizationService;

  constructor(private readonly db: Database = getDatabase()) {
    this.authz = new WorkspaceAuthorizationService(this.db);
  }

  async listForActor(actor: ActorContext): Promise<WorkspaceDto[]> {
    if (!actor.userId) {
      throw new AuthError("UNAUTHORIZED", "Authentication required.");
    }

    const rows = await this.db
      .select({
        id: schema.workspaces.id,
        name: schema.workspaces.name,
        slug: schema.workspaces.slug,
        type: schema.workspaces.type,
        role: schema.workspaceMembers.role,
        ownerId: schema.workspaces.ownerId,
        createdAt: schema.workspaces.createdAt,
        updatedAt: schema.workspaces.updatedAt,
      })
      .from(schema.workspaceMembers)
      .innerJoin(schema.workspaces, eq(schema.workspaceMembers.workspaceId, schema.workspaces.id))
      .where(eq(schema.workspaceMembers.userId, actor.userId))
      .orderBy(asc(schema.workspaces.type), asc(schema.workspaces.createdAt));

    const filtered =
      actor.authMethod === "api_token" && actor.tokenWorkspaceId
        ? rows.filter((row) => row.id === actor.tokenWorkspaceId)
        : rows;

    return filtered.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      type: row.type,
      role: row.role,
      ownerId: row.ownerId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async createTeamWorkspace(
    actor: ActorContext,
    rawInput: CreateWorkspaceInput,
  ): Promise<WorkspaceDto> {
    if (!actor.userId) {
      throw new AuthError("UNAUTHORIZED", "Authentication required.");
    }
    if (actor.authMethod !== "session") {
      throw new AuthError(
        "FORBIDDEN",
        "Creating a team workspace requires an interactive session.",
      );
    }

    const input = createWorkspaceSchema.parse(rawInput);
    const baseSlug = input.slug ?? (slugify(input.name, 56) || "workspace");

    let resolvedSlug = baseSlug;
    if (!input.slug) {
      const existing = await this.db
        .select({ id: schema.workspaces.id })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.slug, baseSlug))
        .limit(1);
      if (existing.length > 0) {
        resolvedSlug = `${baseSlug}-${randomBytes(3).toString("hex")}`;
      }
    }

    try {
      const created = await this.db.transaction(async (tx) => {
        const [workspace] = await tx
          .insert(schema.workspaces)
          .values({
            name: input.name,
            slug: resolvedSlug,
            type: "team",
            ownerId: actor.userId,
          })
          .returning();

        if (!workspace) {
          throw new ApiServiceError("INTERNAL_ERROR", "Failed to create team workspace.");
        }

        await tx.insert(schema.workspaceMembers).values({
          workspaceId: workspace.id,
          userId: actor.userId,
          role: "owner",
        });

        await recordAuditLog(tx, actor, {
          workspaceId: workspace.id,
          action: "workspace.create",
          entityType: "workspace",
          entityId: workspace.id,
          metadata: {
            name: workspace.name,
            slug: workspace.slug,
            type: workspace.type,
          },
        });

        return workspace;
      });

      return {
        id: created.id,
        name: created.name,
        slug: created.slug,
        type: created.type,
        role: "owner",
        ownerId: created.ownerId,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ApiServiceError(
          "CONFLICT",
          `Workspace slug "${resolvedSlug}" is already in use.`,
        );
      }
      throw error;
    }
  }

  async listResourceTypes(actor: ActorContext, workspaceId: string): Promise<ResourceTypeDto[]> {
    await this.authz.assertCan(actor, "resources:read", workspaceId);

    const rows = await this.db
      .select()
      .from(schema.resourceTypes)
      .where(
        or(
          isNull(schema.resourceTypes.workspaceId),
          eq(schema.resourceTypes.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(schema.resourceTypes.isSystem), asc(schema.resourceTypes.label));

    return rows.map(mapResourceTypeRowToDto);
  }
}
