import { Readable } from "node:stream";
import { AttachmentService } from "@rv/api";
import { NextResponse, type NextRequest } from "next/server";
import {
  createRequestId,
  handleApiError,
  parseUuidParam,
  requireAuthenticatedActor,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

type AttachmentDownloadContext = {
  params: Promise<{ wsId: string; attachmentId: string }>;
};

export async function GET(request: NextRequest, context: AttachmentDownloadContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const { wsId, attachmentId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const parsedAttachmentId = parseUuidParam(attachmentId, "attachmentId");

    const inline = request.nextUrl.searchParams.get("inline") === "1";
    const service = new AttachmentService();
    const download = await service.getDownload(actor, workspaceId, parsedAttachmentId, { inline });

    const webStream = Readable.toWeb(download.object.stream) as ReadableStream<Uint8Array>;
    return new NextResponse(webStream, {
      status: 200,
      headers: download.headers,
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
