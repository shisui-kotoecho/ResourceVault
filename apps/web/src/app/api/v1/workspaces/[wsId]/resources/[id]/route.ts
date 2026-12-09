import { ResourceService } from "@rv/api";
import { updateResourceSchema } from "@rv/validation";
import type { NextRequest } from "next/server";
import {
  assertSameOriginMutation,
  createRequestId,
  handleApiError,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
  requireAuthenticatedActor,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

type ResourceRouteContext = {
  params: Promise<{ wsId: string; id: string }>;
};

export async function GET(request: NextRequest, context: ResourceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const resourceId = parseUuidParam(id, "id");

    const service = new ResourceService();
    const resource = await service.getById(actor, workspaceId, resourceId);
    return jsonOk(resource);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function PATCH(request: NextRequest, context: ResourceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const resourceId = parseUuidParam(id, "id");

    const body = await parseJsonBody(request);
    const input = updateResourceSchema.parse(body);

    const service = new ResourceService();
    const resource = await service.update(actor, workspaceId, resourceId, input);
    return jsonOk(resource);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function DELETE(request: NextRequest, context: ResourceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const resourceId = parseUuidParam(id, "id");

    const service = new ResourceService();
    const result = await service.deletePermanently(actor, workspaceId, resourceId);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
