import { AttachmentService } from "@rv/api";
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

type AttachmentRouteContext = {
  params: Promise<{ wsId: string; attachmentId: string }>;
};

export async function DELETE(request: NextRequest, context: AttachmentRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, attachmentId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const parsedAttachmentId = parseUuidParam(attachmentId, "attachmentId");

    const service = new AttachmentService();
    const result = await service.delete(actor, workspaceId, parsedAttachmentId);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
