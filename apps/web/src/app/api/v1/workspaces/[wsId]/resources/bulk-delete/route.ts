import { ResourceService } from "@rv/api";
import { bulkDeleteResourcesSchema } from "@rv/validation";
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

type WorkspaceRouteContext = {
  params: Promise<{ wsId: string }>;
};

export async function POST(request: NextRequest, context: WorkspaceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");

    const body = await parseJsonBody(request);
    const input = bulkDeleteResourcesSchema.parse(body);

    const service = new ResourceService();
    const result = await service.bulkDelete(actor, workspaceId, input);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
