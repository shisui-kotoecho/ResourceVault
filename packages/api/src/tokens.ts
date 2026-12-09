import { ApiTokenService, type CreatedApiToken } from "@rv/auth";
import { getDatabase, type Database } from "@rv/database";
import type { ActorContext, ApiTokenDto, CreatedApiTokenDto } from "@rv/types";
import { createApiTokenSchema, type CreateApiTokenRequestInput } from "@rv/validation";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function mapTokenRecordToDto(record: CreatedApiToken["record"]): ApiTokenDto {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    userId: record.userId,
    name: record.name,
    tokenPrefix: record.tokenPrefix,
    scopes: [...record.scopes],
    channelHint: record.channelHint,
    lastUsedAt: record.lastUsedAt ? record.lastUsedAt.toISOString() : null,
    expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,
    revokedAt: record.revokedAt ? record.revokedAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
  };
}

export class TokenService {
  private readonly apiTokens: ApiTokenService;

  constructor(private readonly db: Database = getDatabase()) {
    this.apiTokens = new ApiTokenService(this.db);
  }

  async list(actor: ActorContext, workspaceId: string): Promise<ApiTokenDto[]> {
    const records = await this.apiTokens.listTokens(actor, workspaceId);
    return records.map(mapTokenRecordToDto);
  }

  async create(
    actor: ActorContext,
    workspaceId: string,
    rawInput: CreateApiTokenRequestInput,
  ): Promise<CreatedApiTokenDto> {
    const input = createApiTokenSchema.parse(rawInput);
    const expiresAt =
      typeof input.expiresInDays === "number"
        ? new Date(Date.now() + input.expiresInDays * MS_PER_DAY)
        : null;

    const created = await this.apiTokens.createToken(actor, {
      workspaceId,
      name: input.name,
      scopes: input.scopes,
      channelHint: input.channelHint,
      expiresAt,
    });

    return {
      token: created.token,
      record: mapTokenRecordToDto(created.record),
    };
  }

  async revoke(
    actor: ActorContext,
    workspaceId: string,
    tokenId: string,
  ): Promise<{ revokedId: string }> {
    await this.apiTokens.revokeToken(actor, workspaceId, tokenId);
    return { revokedId: tokenId };
  }
}
