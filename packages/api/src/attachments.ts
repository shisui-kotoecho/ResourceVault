import { createHash } from "node:crypto";
import { WorkspaceAuthorizationService } from "@rv/auth";
import { getServerEnv } from "@rv/config";
import { and, desc, eq, generateId, getDatabase, schema, type Database } from "@rv/database";
import {
  buildAttachmentDownloadHeaders,
  inspectFileMagicBytes,
  LocalStorageProvider,
  sanitizeAttachmentFilename,
  StorageError,
  type StorageObject,
  type StorageProvider,
} from "@rv/storage";
import type { ActorContext, AttachmentDto, AttachmentKind } from "@rv/types";
import { ApiServiceError } from "./errors";
import { recordAuditLog } from "./workspaces";

export interface AttachmentServiceOptions {
  readonly db?: Database;
  readonly authz?: WorkspaceAuthorizationService;
  readonly storage?: StorageProvider;
}

export interface UploadAttachmentInput {
  readonly filename: string;
  readonly payload: Buffer;
  readonly kind?: AttachmentKind;
}

export interface AttachmentDownloadResult {
  readonly attachment: AttachmentDto;
  readonly object: StorageObject;
  readonly headers: Record<string, string>;
}

function mapAttachmentRow(row: typeof schema.attachments.$inferSelect): AttachmentDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    resourceId: row.resourceId,
    uploadedById: row.uploadedById,
    originalFilename: row.originalFilename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    kind: row.kind,
    downloadUrl: `/api/v1/workspaces/${row.workspaceId}/attachments/${row.id}/download`,
    createdAt: row.createdAt.toISOString(),
  };
}

export class AttachmentService {
  private readonly db: Database;
  private readonly authz: WorkspaceAuthorizationService;
  private readonly storage: StorageProvider;

  constructor(options: AttachmentServiceOptions = {}) {
    this.db = options.db ?? getDatabase();
    this.authz = options.authz ?? new WorkspaceAuthorizationService(this.db);
    this.storage = options.storage ?? new LocalStorageProvider();
  }

  async listForResource(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
  ): Promise<AttachmentDto[]> {
    await this.authz.assertCan(actor, "resources:read", workspaceId);

    const [resource] = await this.db
      .select({ id: schema.resources.id })
      .from(schema.resources)
      .where(
        and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
      )
      .limit(1);

    if (!resource) {
      throw new ApiServiceError("NOT_FOUND", "Resource not found.");
    }

    const rows = await this.db
      .select()
      .from(schema.attachments)
      .where(
        and(
          eq(schema.attachments.workspaceId, workspaceId),
          eq(schema.attachments.resourceId, resourceId),
        ),
      )
      .orderBy(desc(schema.attachments.createdAt));

    return rows.map(mapAttachmentRow);
  }

  async upload(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
    input: UploadAttachmentInput,
  ): Promise<AttachmentDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const [resource] = await this.db
      .select({ id: schema.resources.id })
      .from(schema.resources)
      .where(
        and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
      )
      .limit(1);

    if (!resource) {
      throw new ApiServiceError("NOT_FOUND", "Resource not found.");
    }

    const env = getServerEnv();
    const kind: AttachmentKind = input.kind ?? "file";
    const maxBytes =
      kind === "thumbnail" || kind === "favicon"
        ? env.UPLOAD_MAX_THUMBNAIL_BYTES
        : env.UPLOAD_MAX_FILE_BYTES;

    if (input.payload.byteLength === 0) {
      throw new ApiServiceError("VALIDATION_ERROR", "Uploaded file must not be empty.");
    }
    if (input.payload.byteLength > maxBytes) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        `Uploaded file exceeds maximum allowed size of ${maxBytes} bytes.`,
      );
    }

    const safeFilename = sanitizeAttachmentFilename(input.filename);
    let inspected;
    try {
      inspected = inspectFileMagicBytes(input.payload, safeFilename);
    } catch (error) {
      if (error instanceof StorageError) {
        throw new ApiServiceError("VALIDATION_ERROR", error.message);
      }
      throw error;
    }

    if ((kind === "thumbnail" || kind === "favicon") && !inspected.isSafeInlineImage) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        "Thumbnails and favicons must be valid PNG, JPEG, GIF, or WebP images.",
      );
    }

    const attachmentId = generateId();
    const storageKey = `workspaces/${workspaceId}/resources/${resourceId}/${attachmentId}${inspected.extension}`;
    const sha256 = createHash("sha256").update(input.payload).digest("hex");

    try {
      await this.storage.put({
        key: storageKey,
        body: input.payload,
        contentType: inspected.mimeType,
        sizeBytes: input.payload.byteLength,
      });
    } catch (error) {
      if (error instanceof StorageError) {
        const code = error.code === "SIZE_LIMIT_EXCEEDED" ? "VALIDATION_ERROR" : "INTERNAL_ERROR";
        throw new ApiServiceError(code, error.message);
      }
      throw error;
    }

    try {
      const inserted = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(schema.attachments)
          .values({
            id: attachmentId,
            workspaceId,
            resourceId,
            uploadedById: actor.userId,
            storageProvider: this.storage.name,
            storageKey,
            originalFilename: safeFilename,
            mimeType: inspected.mimeType,
            sizeBytes: input.payload.byteLength,
            sha256,
            kind,
          })
          .returning();

        if (!row) {
          throw new ApiServiceError("INTERNAL_ERROR", "Failed to save attachment metadata.");
        }

        await recordAuditLog(tx, actor, {
          workspaceId,
          action: "attachment.upload",
          entityType: "attachment",
          entityId: row.id,
          metadata: {
            resourceId,
            originalFilename: safeFilename,
            mimeType: inspected.mimeType,
            sizeBytes: input.payload.byteLength,
            kind,
          },
        });

        return row;
      });

      return mapAttachmentRow(inserted);
    } catch (error) {
      // Clean up orphaned blob if DB insert fails
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  async getDownload(
    actor: ActorContext,
    workspaceId: string,
    attachmentId: string,
    options: { readonly inline?: boolean } = {},
  ): Promise<AttachmentDownloadResult> {
    await this.authz.assertCan(actor, "resources:read", workspaceId);

    const [row] = await this.db
      .select()
      .from(schema.attachments)
      .where(
        and(
          eq(schema.attachments.id, attachmentId),
          eq(schema.attachments.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    if (!row) {
      throw new ApiServiceError("NOT_FOUND", "Attachment not found.");
    }

    let object: StorageObject;
    try {
      object = await this.storage.get(row.storageKey);
    } catch (error) {
      if (error instanceof StorageError && error.code === "NOT_FOUND") {
        throw new ApiServiceError("NOT_FOUND", "Attachment file content is missing from storage.");
      }
      throw error;
    }

    const headers = buildAttachmentDownloadHeaders({
      mimeType: row.mimeType,
      filename: row.originalFilename,
      sizeBytes: object.sizeBytes ?? row.sizeBytes,
      inline: options.inline,
    });

    return {
      attachment: mapAttachmentRow(row),
      object,
      headers,
    };
  }

  async delete(
    actor: ActorContext,
    workspaceId: string,
    attachmentId: string,
  ): Promise<{ readonly deletedId: string }> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const deleted = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .delete(schema.attachments)
        .where(
          and(
            eq(schema.attachments.id, attachmentId),
            eq(schema.attachments.workspaceId, workspaceId),
          ),
        )
        .returning();

      if (!row) {
        throw new ApiServiceError("NOT_FOUND", "Attachment not found.");
      }

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: "attachment.delete",
        entityType: "attachment",
        entityId: row.id,
        metadata: {
          resourceId: row.resourceId,
          originalFilename: row.originalFilename,
        },
      });

      return row;
    });

    await this.storage.delete(deleted.storageKey).catch(() => undefined);
    return { deletedId: deleted.id };
  }
}
