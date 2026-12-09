import { SyncService } from "@rv/api";
import type { NextRequest } from "next/server";
import {
  createRequestId,
  extractQueryParams,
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

    const query = extractQueryParams(request.nextUrl.searchParams);
    const service = new SyncService();
    const delta = await service.getChanges(actor, workspaceId, query);

    return jsonOk(delta, {
      meta: {
        latestSyncSeq: delta.latestSeq,
      },
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
