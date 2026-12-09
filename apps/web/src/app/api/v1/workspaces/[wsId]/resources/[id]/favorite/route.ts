import { ResourceService } from "@rv/api";
import { toggleFavoriteSchema } from "@rv/validation";
import type { NextRequest } from "next/server";
import {
  assertSameOriginMutation,
  createRequestId,
  handleApiError,
  jsonOk,
  parseOptionalJsonBody,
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

    const body = await parseOptionalJsonBody(request);
    const input = toggleFavoriteSchema.parse(body);

    const service = new ResourceService();
    const resource = await service.toggleFavorite(actor, workspaceId, resourceId, input);
    return jsonOk(resource);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
