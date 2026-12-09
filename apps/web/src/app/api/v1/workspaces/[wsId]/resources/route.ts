import { ResourceService, SearchService } from "@rv/api";
import { createResourceSchema, resourceListQuerySchema } from "@rv/validation";
import type { NextRequest } from "next/server";
import {
  assertSameOriginMutation,
  createRequestId,
  extractQueryParams,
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

export async function GET(request: NextRequest, context: WorkspaceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const { wsId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");

    const rawQuery = extractQueryParams(request.nextUrl.searchParams, ["tagIds", "resourceTypes"]);
    const query = resourceListQuerySchema.parse(rawQuery);

    const service = new SearchService();
    const result = await service.searchResources(actor, workspaceId, query);
    return jsonOk(result.items, {
      meta: {
        nextCursor: result.nextCursor,
        totalCount: result.totalCount,
      },
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function POST(request: NextRequest, context: WorkspaceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");

    const body = await parseJsonBody(request);
    const input = createResourceSchema.parse(body);

    const service = new ResourceService();
    const resource = await service.create(actor, workspaceId, input);
    return jsonOk(resource, { status: 201 });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
