import { createHash, randomBytes } from "node:crypto";
import { type Database, schema } from "@rv/database";
import { PERMISSION_SCOPES, type ActorContext, type PermissionScope } from "@rv/types";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { AuthError } from "./errors";
import { getRolePermissions, WorkspaceAuthorizationService } from "./permissions";

const TOKEN_PREFIX = "rv_live_";
const ALLOWED_SCOPE_SET = new Set<string>(PERMISSION_SCOPES);

export function hashApiToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generateRawApiToken(): {
  rawToken: string;
  tokenPrefix: string;
  tokenHash: string;
} {
  const secret = randomBytes(32).toString("base64url");
  const rawToken = `${TOKEN_PREFIX}${secret}`;
  const tokenPrefix = rawToken.slice(0, 14);
  const tokenHash = hashApiToken(rawToken);
  return { rawToken, tokenPrefix, tokenHash };
}

export interface CreateApiTokenInput {
  readonly workspaceId: string;
  readonly name: string;
  readonly scopes: readonly PermissionScope[];
  readonly channelHint?: "mcp" | "extension" | "api";
  readonly expiresAt?: Date | null;
}

export interface ApiTokenRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly name: string;
  readonly tokenPrefix: string;
  readonly scopes: readonly PermissionScope[];
  readonly channelHint: "mcp" | "extension" | "api";
  readonly lastUsedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface CreatedApiToken {
  readonly token: string;
  readonly record: ApiTokenRecord;
}

export class ApiTokenService {
  private readonly authz: WorkspaceAuthorizationService;

  constructor(private readonly db: Database) {
    this.authz = new WorkspaceAuthorizationService(db);
  }

  async listTokens(actor: ActorContext, workspaceId: string): Promise<ApiTokenRecord[]> {
    if (actor.authMethod !== "session") {
      throw new AuthError(
        "FORBIDDEN",
        "API tokens can only be listed from an interactive session.",
      );
    }

    const membership = await this.authz.assertMembership(actor, workspaceId);
    const canViewAllWorkspaceTokens = membership.role === "owner" || membership.role === "admin";

    const whereClause = canViewAllWorkspaceTokens
      ? eq(schema.apiTokens.workspaceId, workspaceId)
      : and(
          eq(schema.apiTokens.workspaceId, workspaceId),
          eq(schema.apiTokens.userId, actor.userId),
        );

    const rows = await this.db
      .select({
        id: schema.apiTokens.id,
        workspaceId: schema.apiTokens.workspaceId,
        userId: schema.apiTokens.userId,
        name: schema.apiTokens.name,
        tokenPrefix: schema.apiTokens.tokenPrefix,
        scopes: schema.apiTokens.scopes,
        channelHint: schema.apiTokens.channelHint,
        lastUsedAt: schema.apiTokens.lastUsedAt,
        expiresAt: schema.apiTokens.expiresAt,
        revokedAt: schema.apiTokens.revokedAt,
        createdAt: schema.apiTokens.createdAt,
      })
      .from(schema.apiTokens)
      .where(whereClause)
      .orderBy(desc(schema.apiTokens.createdAt));

    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      userId: row.userId,
      name: row.name,
      tokenPrefix: row.tokenPrefix,
      scopes: row.scopes as PermissionScope[],
      channelHint: row.channelHint,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
    }));
  }

  async createToken(actor: ActorContext, input: CreateApiTokenInput): Promise<CreatedApiToken> {
    if (actor.authMethod !== "session") {
      throw new AuthError(
        "FORBIDDEN",
        "API tokens can only be created from an interactive session.",
      );
    }

    const membership = await this.authz.assertMembership(actor, input.workspaceId);
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new AuthError("FORBIDDEN", "Token name must not be empty.");
    }

    const uniqueScopes = [...new Set(input.scopes)];
    if (uniqueScopes.length === 0) {
      throw new AuthError("FORBIDDEN", "At least one permission scope is required.");
    }

    // Cap requested scopes strictly by the member's live workspace role
    // (Editors may also request resources:delete for their own trashed resources).
    const allowedForRole = new Set<PermissionScope>(getRolePermissions(membership.role));
    if (membership.role === "editor") {
      allowedForRole.add("resources:delete");
    }

    for (const scope of uniqueScopes) {
      if (!ALLOWED_SCOPE_SET.has(scope) || !allowedForRole.has(scope)) {
        throw new AuthError(
          "FORBIDDEN",
          `Role '${membership.role}' cannot issue API tokens with scope '${scope}'.`,
        );
      }
    }

    const { rawToken, tokenPrefix, tokenHash } = generateRawApiToken();
    const channelHint = input.channelHint ?? "api";

    const [created] = await this.db
      .insert(schema.apiTokens)
      .values({
        userId: actor.userId,
        workspaceId: input.workspaceId,
        name: trimmedName,
        tokenPrefix,
        tokenHash,
        scopes: uniqueScopes,
        channelHint,
        expiresAt: input.expiresAt ?? null,
      })
      .returning({
        id: schema.apiTokens.id,
        workspaceId: schema.apiTokens.workspaceId,
        userId: schema.apiTokens.userId,
        name: schema.apiTokens.name,
        tokenPrefix: schema.apiTokens.tokenPrefix,
        scopes: schema.apiTokens.scopes,
        channelHint: schema.apiTokens.channelHint,
        lastUsedAt: schema.apiTokens.lastUsedAt,
        expiresAt: schema.apiTokens.expiresAt,
        revokedAt: schema.apiTokens.revokedAt,
        createdAt: schema.apiTokens.createdAt,
      });

    if (!created) {
      throw new Error("Failed to persist API token.");
    }

    await this.db.insert(schema.auditLogs).values({
      workspaceId: input.workspaceId,
      actorUserId: actor.userId,
      actorType: actor.channel,
      apiTokenId: created.id,
      action: "token.create",
      entityType: "api_token",
      entityId: created.id,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
      metadata: {
        tokenPrefix,
        scopes: uniqueScopes,
        channelHint,
      },
    });

    return {
      token: rawToken,
      record: {
        id: created.id,
        workspaceId: created.workspaceId,
        userId: created.userId,
        name: created.name,
        tokenPrefix: created.tokenPrefix,
        scopes: created.scopes as PermissionScope[],
        channelHint: created.channelHint,
        lastUsedAt: created.lastUsedAt,
        expiresAt: created.expiresAt,
        revokedAt: created.revokedAt,
        createdAt: created.createdAt,
      },
    };
  }

  async verifyToken(
    rawToken: string,
    requestMeta?: {
      readonly ipAddress?: string;
      readonly userAgent?: string;
      readonly clientHeader?: string;
    },
  ): Promise<ActorContext> {
    const trimmed = rawToken.trim();
    if (!trimmed.startsWith(TOKEN_PREFIX) || trimmed.length < 32) {
      throw new AuthError("INVALID_TOKEN", "Invalid API token format.");
    }

    const tokenHash = hashApiToken(trimmed);
    const now = new Date();

    const rows = await this.db
      .select({
        tokenId: schema.apiTokens.id,
        userId: schema.apiTokens.userId,
        workspaceId: schema.apiTokens.workspaceId,
        scopes: schema.apiTokens.scopes,
        channelHint: schema.apiTokens.channelHint,
        email: schema.users.email,
      })
      .from(schema.apiTokens)
      .innerJoin(schema.users, eq(schema.apiTokens.userId, schema.users.id))
      .where(
        and(
          eq(schema.apiTokens.tokenHash, tokenHash),
          isNull(schema.apiTokens.revokedAt),
          or(isNull(schema.apiTokens.expiresAt), gt(schema.apiTokens.expiresAt, now)),
        ),
      )
      .limit(1);

    const match = rows[0];
    if (!match) {
      throw new AuthError("INVALID_TOKEN", "API token is invalid, expired, or revoked.");
    }

    await this.db
      .update(schema.apiTokens)
      .set({ lastUsedAt: now })
      .where(eq(schema.apiTokens.id, match.tokenId));

    const channel =
      requestMeta?.clientHeader === "mcp" || match.channelHint === "mcp"
        ? "mcp"
        : requestMeta?.clientHeader === "extension" || match.channelHint === "extension"
          ? "extension"
          : "api_token";

    return {
      userId: match.userId,
      email: match.email,
      authMethod: "api_token",
      channel,
      apiTokenId: match.tokenId,
      tokenWorkspaceId: match.workspaceId,
      tokenScopes: match.scopes as PermissionScope[],
      ipAddress: requestMeta?.ipAddress,
      userAgent: requestMeta?.userAgent,
    };
  }

  async revokeToken(actor: ActorContext, workspaceId: string, tokenId: string): Promise<void> {
    if (actor.authMethod !== "session") {
      throw new AuthError(
        "FORBIDDEN",
        "API tokens can only be revoked from an interactive session.",
      );
    }

    const membership = await this.authz.assertMembership(actor, workspaceId);

    const existing = await this.db
      .select({
        id: schema.apiTokens.id,
        userId: schema.apiTokens.userId,
        revokedAt: schema.apiTokens.revokedAt,
      })
      .from(schema.apiTokens)
      .where(and(eq(schema.apiTokens.id, tokenId), eq(schema.apiTokens.workspaceId, workspaceId)))
      .limit(1);

    const target = existing[0];
    if (!target) {
      throw new AuthError("NOT_FOUND", "API token not found.");
    }

    const canRevoke =
      target.userId === actor.userId || membership.role === "owner" || membership.role === "admin";
    if (!canRevoke) {
      throw new AuthError("FORBIDDEN", "You do not have permission to revoke this token.");
    }

    if (target.revokedAt !== null) {
      return;
    }

    await this.db
      .update(schema.apiTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(schema.apiTokens.id, tokenId), eq(schema.apiTokens.workspaceId, workspaceId)));

    await this.db.insert(schema.auditLogs).values({
      workspaceId,
      actorUserId: actor.userId,
      actorType: actor.channel,
      apiTokenId: tokenId,
      action: "token.revoke",
      entityType: "api_token",
      entityId: tokenId,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
      metadata: {},
    });
  }
}
