import { ApiServiceError, AttachmentService } from "@rv/api";
import { getServerEnv } from "@rv/config";
import type { AttachmentKind } from "@rv/types";
import type { NextRequest } from "next/server";
import {
  assertSameOriginMutation,
  createRequestId,
  handleApiError,
  jsonOk,
  parseUuidParam,
  requireAuthenticatedActor,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const MULTIPART_OVERHEAD_BYTES = 131_072; // 128 KiB multipart framing allowance

type ResourceAttachmentsContext = {
  params: Promise<{ wsId: string; id: string }>;
};

export async function GET(request: NextRequest, context: ResourceAttachmentsContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const resourceId = parseUuidParam(id, "id");

    const service = new AttachmentService();
    const attachments = await service.listForResource(actor, workspaceId, resourceId);
    return jsonOk(attachments);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function POST(request: NextRequest, context: ResourceAttachmentsContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request, { rateLimitPolicy: "upload" });
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const resourceId = parseUuidParam(id, "id");

    const env = getServerEnv();
    const maxAllowedBytes = env.UPLOAD_MAX_FILE_BYTES;
    const declaredLengthRaw = request.headers.get("content-length");
    if (declaredLengthRaw && /^\d+$/.test(declaredLengthRaw.trim())) {
      const declaredLength = Number.parseInt(declaredLengthRaw.trim(), 10);
      if (declaredLength > maxAllowedBytes + MULTIPART_OVERHEAD_BYTES) {
        throw new ApiServiceError(
          "VALIDATION_ERROR",
          `Upload payload exceeds maximum allowed size of ${maxAllowedBytes} bytes.`,
        );
      }
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new ApiServiceError("VALIDATION_ERROR", "Request must be multipart/form-data.");
    }

    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      throw new ApiServiceError("VALIDATION_ERROR", "Missing 'file' field in multipart upload.");
    }

    const rawKind = formData.get("kind");
    const kind: AttachmentKind =
      rawKind === "thumbnail" || rawKind === "favicon" ? rawKind : "file";
    const kindMaxBytes =
      kind === "thumbnail" || kind === "favicon"
        ? env.UPLOAD_MAX_THUMBNAIL_BYTES
        : env.UPLOAD_MAX_FILE_BYTES;

    if (fileEntry.size === 0) {
      throw new ApiServiceError("VALIDATION_ERROR", "Uploaded file must not be empty.");
    }
    if (fileEntry.size > kindMaxBytes) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        `Uploaded file exceeds maximum allowed size of ${kindMaxBytes} bytes.`,
      );
    }

    const arrayBuffer = await fileEntry.arrayBuffer();
    const payload = Buffer.from(arrayBuffer);

    const service = new AttachmentService();
    const uploaded = await service.upload(actor, workspaceId, resourceId, {
      filename: fileEntry.name || "attachment",
      payload,
      kind,
    });

    return jsonOk(uploaded, { status: 201 });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
