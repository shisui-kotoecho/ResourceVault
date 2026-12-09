import { CollectionService } from "@rv/api";
import { createCollectionSchema } from "@rv/validation";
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

export async function GET(request: NextRequest, context: WorkspaceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const { wsId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");

    const service = new CollectionService();
    const collections = await service.list(actor, workspaceId);
    return jsonOk(collections);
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
    const input = createCollectionSchema.parse(body);

    const service = new CollectionService();
    const collection = await service.create(actor, workspaceId, input);
    return jsonOk(collection, { status: 201 });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
