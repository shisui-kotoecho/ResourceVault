import { CollectionService } from "@rv/api";
import { updateCollectionSchema } from "@rv/validation";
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

type CollectionRouteContext = {
  params: Promise<{ wsId: string; id: string }>;
};

export async function GET(request: NextRequest, context: CollectionRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const collectionId = parseUuidParam(id, "id");

    const service = new CollectionService();
    const collection = await service.getById(actor, workspaceId, collectionId);
    return jsonOk(collection);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function PATCH(request: NextRequest, context: CollectionRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const collectionId = parseUuidParam(id, "id");

    const body = await parseJsonBody(request);
    const input = updateCollectionSchema.parse(body);

    const service = new CollectionService();
    const collection = await service.update(actor, workspaceId, collectionId, input);
    return jsonOk(collection);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function DELETE(request: NextRequest, context: CollectionRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const collectionId = parseUuidParam(id, "id");

    const service = new CollectionService();
    const result = await service.delete(actor, workspaceId, collectionId);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
