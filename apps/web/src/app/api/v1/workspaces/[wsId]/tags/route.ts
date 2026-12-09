import { TagService } from "@rv/api";
import { createTagSchema } from "@rv/validation";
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

    const service = new TagService();
    const tags = await service.list(actor, workspaceId);
    return jsonOk(tags);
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
    const input = createTagSchema.parse(body);

    const service = new TagService();
    const tag = await service.create(actor, workspaceId, input);
    return jsonOk(tag, { status: 201 });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
