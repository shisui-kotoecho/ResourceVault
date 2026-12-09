import { randomBytes } from "node:crypto";
import { getAuth, type AuthInstance } from "@rv/auth";
import { getServerEnv } from "@rv/config";
import { and, eq, getDatabase, schema, sql, type Database } from "@rv/database";
import {
  buildAvatarResponseHeaders,
  inspectAvatarImageMagicBytes,
  LocalStorageProvider,
  StorageError,
  type StorageObject,
  type StorageProvider,
} from "@rv/storage";
import {
  BUILT_IN_AVATAR_IDS,
  type ActorContext,
  type AvatarType,
  type BuiltInAvatarId,
  type EmailChangeRequestResultDto,
  type UserProfileDto,
} from "@rv/types";
import { changeEmailRequestSchema, updateProfileSchema } from "@rv/validation";
import { ApiServiceError } from "./errors";
import { recordAuditLog } from "./workspaces";

const PRESET_PREFIX = "preset:";
const AVATAR_PREFIX = "avatar:";
const SAFE_AVATAR_FILENAME_REGEX = /^[a-f0-9]{32}\.(?:jpg|png|webp)$/;
const BUILT_IN_AVATAR_SET = new Set<string>(BUILT_IN_AVATAR_IDS);

export interface ParsedStoredAvatar {
  readonly avatarType: AvatarType;
  readonly avatarPresetId: BuiltInAvatarId | null;
  readonly avatarUrl: string | null;
  readonly avatarFileName: string | null;
}

export interface UserProfileServiceOptions {
  readonly db?: Database;
  readonly storage?: StorageProvider;
  readonly auth?: AuthInstance;
}

export interface UploadAvatarInput {
  readonly filename: string;
  readonly mimeType?: string | null;
  readonly payload: Buffer;
}

export interface OwnedAvatarResult {
  readonly object: StorageObject;
  readonly headers: Record<string, string>;
}

/**
 * Interprets `users.image` into safe client-facing metadata without ever leaking
 * filesystem paths, internal storage keys, or untrusted URLs.
 */
export function parseStoredUserAvatar(rawImage: string | null | undefined): ParsedStoredAvatar {
  if (!rawImage || typeof rawImage !== "string") {
    return {
      avatarType: "none",
      avatarPresetId: null,
      avatarUrl: null,
      avatarFileName: null,
    };
  }

  if (rawImage.startsWith(PRESET_PREFIX)) {
    const presetId = rawImage.slice(PRESET_PREFIX.length);
    if (BUILT_IN_AVATAR_SET.has(presetId)) {
      return {
        avatarType: "preset",
        avatarPresetId: presetId as BuiltInAvatarId,
        avatarUrl: null,
        avatarFileName: null,
      };
    }
  }

  if (rawImage.startsWith(AVATAR_PREFIX)) {
    const fileName = rawImage.slice(AVATAR_PREFIX.length);
    if (SAFE_AVATAR_FILENAME_REGEX.test(fileName)) {
      const versionTag = fileName.slice(0, 16);
      return {
        avatarType: "upload",
        avatarPresetId: null,
        avatarUrl: `/api/v1/profile/avatar?v=${versionTag}`,
        avatarFileName: fileName,
      };
    }
  }

  return {
    avatarType: "none",
    avatarPresetId: null,
    avatarUrl: null,
    avatarFileName: null,
  };
}

function buildAvatarStorageKey(userId: string, fileName: string): string {
  if (!SAFE_AVATAR_FILENAME_REGEX.test(fileName)) {
    throw new ApiServiceError("BAD_REQUEST", "Invalid avatar reference.");
  }
  return `users/${userId}/avatars/${fileName}`;
}

function mimeAndExtFromFileName(fileName: string): {
  readonly mimeType: string;
  readonly extension: string;
} {
  if (fileName.endsWith(".png")) {
    return { mimeType: "image/png", extension: ".png" };
  }
  if (fileName.endsWith(".webp")) {
    return { mimeType: "image/webp", extension: ".webp" };
  }
  return { mimeType: "image/jpeg", extension: ".jpg" };
}

function mapUserRowToProfileDto(row: schema.UserRow, maxAvatarBytes: number): UserProfileDto {
  const parsedAvatar = parseStoredUserAvatar(row.image);
  return {
    id: row.id,
    name: row.name,
    username: row.username ?? null,
    email: row.email,
    emailVerified: row.emailVerified,
    avatarType: parsedAvatar.avatarType,
    avatarPresetId: parsedAvatar.avatarPresetId,
    avatarUrl: parsedAvatar.avatarUrl,
    maxAvatarBytes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class UserProfileService {
  private readonly db: Database;
  private readonly storage: StorageProvider;
  private readonly auth?: AuthInstance;

  constructor(options: UserProfileServiceOptions = {}) {
    this.db = options.db ?? getDatabase();
    this.storage = options.storage ?? new LocalStorageProvider();
    this.auth = options.auth;
  }

  private assertSessionActor(actor: ActorContext): void {
    if (!actor.userId) {
      throw new ApiServiceError("UNAUTHORIZED", "Authentication required.");
    }
    if (actor.authMethod !== "session") {
      throw new ApiServiceError(
        "FORBIDDEN",
        "Account profile changes require an interactive web session.",
      );
    }
  }

  private async loadOwnedUserRow(userId: string): Promise<schema.UserRow> {
    const [row] = await this.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);

    if (!row) {
      throw new ApiServiceError("NOT_FOUND", "User account not found.");
    }
    return row;
  }

  private async deleteOldAvatarBestEffort(
    userId: string,
    previousImage: string | null | undefined,
    keepFileName?: string | null,
  ): Promise<void> {
    const parsed = parseStoredUserAvatar(previousImage);
    if (parsed.avatarType !== "upload" || !parsed.avatarFileName) {
      return;
    }
    if (keepFileName && parsed.avatarFileName === keepFileName) {
      return;
    }
    try {
      await this.storage.delete(buildAvatarStorageKey(userId, parsed.avatarFileName));
    } catch {
      // Best-effort cleanup so DB state never fails if the old file was already removed.
    }
  }

  async getProfile(actor: ActorContext): Promise<UserProfileDto> {
    if (!actor.userId) {
      throw new ApiServiceError("UNAUTHORIZED", "Authentication required.");
    }
    const row = await this.loadOwnedUserRow(actor.userId);
    return mapUserRowToProfileDto(row, getServerEnv().UPLOAD_MAX_AVATAR_BYTES);
  }

  async updateProfile(
    actor: ActorContext,
    rawInput: {
      readonly name?: string;
      readonly username?: string | null;
      readonly avatarPresetId?: BuiltInAvatarId | null;
    },
  ): Promise<UserProfileDto> {
    this.assertSessionActor(actor);

    const parsed = updateProfileSchema.parse(rawInput);
    const existing = await this.loadOwnedUserRow(actor.userId);

    const nextName = parsed.name ?? existing.name;
    let nextUsername = existing.username ?? null;
    if (parsed.username !== undefined) {
      if (parsed.username === null) {
        nextUsername = null;
      } else {
        const collision = await this.db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(
            and(
              sql`lower(${schema.users.username}) = ${parsed.username}`,
              sql`${schema.users.id} <> ${actor.userId}`,
            ),
          )
          .limit(1);
        if (collision.length > 0) {
          throw new ApiServiceError("CONFLICT", "That username is already taken.");
        }
        nextUsername = parsed.username;
      }
    }

    let nextImage = existing.image;
    let avatarAction: "preset" | "removed" | null = null;

    if (parsed.avatarPresetId !== undefined) {
      if (parsed.avatarPresetId === null) {
        nextImage = null;
        avatarAction = "removed";
      } else {
        nextImage = `${PRESET_PREFIX}${parsed.avatarPresetId}`;
        avatarAction = "preset";
      }
    }

    const now = new Date();
    const [updated] = await this.db
      .update(schema.users)
      .set({
        name: nextName,
        username: nextUsername,
        image: nextImage,
        updatedAt: now,
      })
      .where(eq(schema.users.id, actor.userId))
      .returning();

    if (!updated) {
      throw new ApiServiceError("NOT_FOUND", "User account not found.");
    }

    if (avatarAction !== null) {
      await this.deleteOldAvatarBestEffort(actor.userId, existing.image);
    }

    await recordAuditLog(this.db, actor, {
      workspaceId: null,
      action:
        avatarAction === "preset"
          ? "profile.avatar_preset_selected"
          : avatarAction === "removed"
            ? "profile.avatar_removed"
            : "profile.updated",
      entityType: "user",
      entityId: actor.userId,
      metadata: {
        nameChanged: nextName !== existing.name,
        usernameChanged: nextUsername !== (existing.username ?? null),
        avatarPresetId: parsed.avatarPresetId ?? null,
      },
    });

    return mapUserRowToProfileDto(updated, getServerEnv().UPLOAD_MAX_AVATAR_BYTES);
  }

  async uploadAvatar(actor: ActorContext, input: UploadAvatarInput): Promise<UserProfileDto> {
    this.assertSessionActor(actor);

    const maxBytes = getServerEnv().UPLOAD_MAX_AVATAR_BYTES;
    if (input.payload.byteLength === 0) {
      throw new ApiServiceError("VALIDATION_ERROR", "Avatar image file must not be empty.");
    }
    if (input.payload.byteLength > maxBytes) {
      throw new ApiServiceError(
        "PAYLOAD_TOO_LARGE",
        `Avatar image exceeds maximum allowed size of ${Math.round(maxBytes / 1024)} KB.`,
      );
    }

    let inspected;
    try {
      inspected = inspectAvatarImageMagicBytes(input.payload, input.filename, input.mimeType);
    } catch (error) {
      if (error instanceof StorageError) {
        throw new ApiServiceError("VALIDATION_ERROR", error.message);
      }
      throw error;
    }

    const existing = await this.loadOwnedUserRow(actor.userId);
    const randomName = `${randomBytes(16).toString("hex")}${inspected.extension}`;
    const storageKey = buildAvatarStorageKey(actor.userId, randomName);

    try {
      await this.storage.put({
        key: storageKey,
        body: input.payload,
        contentType: inspected.mimeType,
        sizeBytes: input.payload.byteLength,
      });
    } catch (error) {
      if (error instanceof StorageError) {
        throw new ApiServiceError("BAD_REQUEST", error.message);
      }
      throw error;
    }

    const now = new Date();
    let updated: schema.UserRow | undefined;
    try {
      [updated] = await this.db
        .update(schema.users)
        .set({
          image: `${AVATAR_PREFIX}${randomName}`,
          updatedAt: now,
        })
        .where(eq(schema.users.id, actor.userId))
        .returning();
    } catch (error) {
      // Roll back newly written blob if DB update fails
      await this.storage.delete(storageKey).catch(() => {});
      throw error;
    }

    if (!updated) {
      await this.storage.delete(storageKey).catch(() => {});
      throw new ApiServiceError("NOT_FOUND", "User account not found.");
    }

    // Safely delete any replaced previous custom avatar file
    await this.deleteOldAvatarBestEffort(actor.userId, existing.image, randomName);

    await recordAuditLog(this.db, actor, {
      workspaceId: null,
      action: "profile.avatar_uploaded",
      entityType: "user",
      entityId: actor.userId,
      metadata: {
        mimeType: inspected.mimeType,
        sizeBytes: input.payload.byteLength,
      },
    });

    return mapUserRowToProfileDto(updated, maxBytes);
  }

  async removeAvatar(actor: ActorContext): Promise<UserProfileDto> {
    return this.updateProfile(actor, { avatarPresetId: null });
  }

  async getOwnedAvatar(actor: ActorContext): Promise<OwnedAvatarResult> {
    if (!actor.userId) {
      throw new ApiServiceError("UNAUTHORIZED", "Authentication required.");
    }

    const user = await this.loadOwnedUserRow(actor.userId);
    const parsed = parseStoredUserAvatar(user.image);
    if (parsed.avatarType !== "upload" || !parsed.avatarFileName) {
      throw new ApiServiceError("NOT_FOUND", "No custom avatar uploaded.");
    }

    const storageKey = buildAvatarStorageKey(actor.userId, parsed.avatarFileName);
    let object: StorageObject;
    try {
      object = await this.storage.get(storageKey);
    } catch (error) {
      if (error instanceof StorageError && error.code === "NOT_FOUND") {
        throw new ApiServiceError("NOT_FOUND", "Avatar image file not found.");
      }
      throw error;
    }

    const { mimeType, extension } = mimeAndExtFromFileName(parsed.avatarFileName);
    const headers = buildAvatarResponseHeaders({
      mimeType,
      extension,
      sizeBytes: object.sizeBytes,
      etag: parsed.avatarFileName.slice(0, 16),
    });

    return { object, headers };
  }

  async requestEmailChange(
    actor: ActorContext,
    rawInput: { readonly newEmail: string },
    requestHeaders: Headers,
  ): Promise<EmailChangeRequestResultDto> {
    this.assertSessionActor(actor);

    const { newEmail } = changeEmailRequestSchema.parse(rawInput);
    const existing = await this.loadOwnedUserRow(actor.userId);

    if (existing.email.toLowerCase() === newEmail.toLowerCase()) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        "New email address must be different from your current email address.",
      );
    }

    const [conflict] = await this.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, newEmail))
      .limit(1);

    if (conflict && conflict.id !== actor.userId) {
      throw new ApiServiceError("CONFLICT", "That email address is already registered.");
    }

    const auth = this.auth ?? getAuth();
    try {
      await auth.api.changeEmail({
        body: {
          newEmail,
          callbackURL: "/profile?emailChanged=1",
        },
        headers: requestHeaders,
      });
    } catch (error) {
      const msg =
        error instanceof Error && error.message
          ? error.message
          : "Unable to initiate email change verification.";
      throw new ApiServiceError("BAD_REQUEST", msg);
    }

    await recordAuditLog(this.db, actor, {
      workspaceId: null,
      action: "profile.email_change_requested",
      entityType: "user",
      entityId: actor.userId,
      metadata: {
        currentEmailVerified: existing.emailVerified,
      },
    });

    return {
      requestedEmail: newEmail,
      verificationSent: true,
      message: existing.emailVerified
        ? "Confirmation email sent. Please confirm from your current email address and verify your new email to complete the change."
        : "Verification link sent. Open the verification link to confirm and activate your new email address.",
    };
  }
}
