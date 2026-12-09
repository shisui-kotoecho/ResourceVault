import { WorkspaceService } from "@rv/api";
import type { NextRequest } from "next/server";
import {
  createRequestId,
  handleApiError,
  jsonOk,
  parseUuidParam,
  requireAuthenticatedActor,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

type WorkspaceRouteContext = {
  params: Promise<{ wsId: string }>;
};

export async function GET(request: NextRequest, context: WorkspaceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const { wsId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");

    const service = new WorkspaceService();
    const resourceTypes = await service.listResourceTypes(actor, workspaceId);
    return jsonOk(resourceTypes);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
