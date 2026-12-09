import { Readable } from "node:stream";
import { ApiServiceError, UserProfileService } from "@rv/api";
import { getServerEnv } from "@rv/config";
import { NextResponse, type NextRequest } from "next/server";
import {
  assertSameOriginMutation,
  createRequestId,
  handleApiError,
  jsonOk,
  requireAuthenticatedActor,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const service = new UserProfileService();
    const { object, headers } = await service.getOwnedAvatar(actor);

    const ifNoneMatch = request.headers.get("if-none-match");
    if (ifNoneMatch && headers.ETag && ifNoneMatch.trim() === headers.ETag) {
      object.stream.destroy();
      return new NextResponse(null, {
        status: 304,
        headers: {
          "Cache-Control": headers["Cache-Control"] ?? "private, max-age=300, must-revalidate",
          ETag: headers.ETag,
        },
      });
    }

    const webStream = Readable.toWeb(object.stream) as ReadableStream<Uint8Array>;
    return new NextResponse(webStream, {
      status: 200,
      headers,
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request, { rateLimitPolicy: "upload" });
    assertSameOriginMutation(request, actor);

    const maxBytes = getServerEnv().UPLOAD_MAX_AVATAR_BYTES;
    const multipartOverheadBytes = 64 * 1024;
    const declaredLengthRaw = request.headers.get("content-length");
    if (declaredLengthRaw !== null) {
      const declaredLength = Number.parseInt(declaredLengthRaw, 10);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes + multipartOverheadBytes) {
        throw new ApiServiceError(
          "PAYLOAD_TOO_LARGE",
          `Avatar image exceeds maximum allowed size of ${Math.round(maxBytes / 1024)} KB.`,
        );
      }
    }

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      throw new ApiServiceError("VALIDATION_ERROR", "Avatar upload must use multipart/form-data.");
    }

    const formData = await request.formData();
    const fileEntry = formData.get("file");
    if (!fileEntry || typeof fileEntry === "string") {
      throw new ApiServiceError("VALIDATION_ERROR", "Missing uploaded avatar file field ('file').");
    }

    if (fileEntry.size === 0) {
      throw new ApiServiceError("VALIDATION_ERROR", "Avatar image file must not be empty.");
    }
    if (fileEntry.size > maxBytes) {
      throw new ApiServiceError(
        "PAYLOAD_TOO_LARGE",
        `Avatar image exceeds maximum allowed size of ${Math.round(maxBytes / 1024)} KB.`,
      );
    }

    const arrayBuffer = await fileEntry.arrayBuffer();
    const payload = Buffer.from(arrayBuffer);

    const service = new UserProfileService();
    const updated = await service.uploadAvatar(actor, {
      filename: fileEntry.name || "avatar.png",
      mimeType: fileEntry.type || null,
      payload,
    });

    return jsonOk(updated, { status: 200 });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function DELETE(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const service = new UserProfileService();
    const updated = await service.removeAvatar(actor);
    return jsonOk(updated);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
