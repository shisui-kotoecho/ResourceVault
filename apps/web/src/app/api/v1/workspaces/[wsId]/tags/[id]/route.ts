import { TagService } from "@rv/api";
import { updateTagSchema } from "@rv/validation";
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

type TagRouteContext = {
  params: Promise<{ wsId: string; id: string }>;
};

export async function GET(request: NextRequest, context: TagRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const tagId = parseUuidParam(id, "id");

    const service = new TagService();
    const tag = await service.getById(actor, workspaceId, tagId);
    return jsonOk(tag);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function PATCH(request: NextRequest, context: TagRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const tagId = parseUuidParam(id, "id");

    const body = await parseJsonBody(request);
    const input = updateTagSchema.parse(body);

    const service = new TagService();
    const tag = await service.update(actor, workspaceId, tagId, input);
    return jsonOk(tag);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function DELETE(request: NextRequest, context: TagRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const tagId = parseUuidParam(id, "id");

    const service = new TagService();
    const result = await service.delete(actor, workspaceId, tagId);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
