import { TokenService } from "@rv/api";
import type { NextRequest } from "next/server";
import {
  assertSameOriginMutation,
  createRequestId,
  handleApiError,
  jsonOk,
  parseUuidParam,
  requireAuthenticatedActor,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

type TokenRouteContext = {
  params: Promise<{ wsId: string; id: string }>;
};

export async function DELETE(request: NextRequest, context: TokenRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const { wsId, id } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");
    const tokenId = parseUuidParam(id, "id");

    const service = new TokenService();
    const result = await service.revoke(actor, workspaceId, tokenId);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
