import { ResourceService } from "@rv/api";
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

type ResourceRouteContext = {
  params: Promise<{ wsId: string; id: string }>;
};

export async function POST(request: NextRequest, context: ResourceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const resourceId = parseUuidParam(id, "id");

    const service = new ResourceService();
    const resource = await service.restoreFromTrash(actor, workspaceId, resourceId);
    return jsonOk(resource);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
