import { TokenService } from "@rv/api";
import { createApiTokenSchema } from "@rv/validation";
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

    const service = new TokenService();
    const tokens = await service.list(actor, workspaceId);
    return jsonOk(tokens);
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
    const input = createApiTokenSchema.parse(body);

    const service = new TokenService();
    const created = await service.create(actor, workspaceId, input);
    return jsonOk(created, { status: 201 });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
