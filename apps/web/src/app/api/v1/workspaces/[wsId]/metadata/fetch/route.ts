import { ApiServiceError, MetadataService } from "@rv/api";
import { safeHttpUrlSchema } from "@rv/validation";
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
    const actor = await requireAuthenticatedActor(request, { rateLimitPolicy: "metadataFetch" });
    assertSameOriginMutation(request, actor);

    const { wsId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");

    const body = await parseJsonBody(request);
    if (!body || typeof body !== "object" || !("url" in body)) {
      throw new ApiServiceError("VALIDATION_ERROR", "Request body must include a valid 'url'.");
    }
    const url = safeHttpUrlSchema.parse((body as { readonly url: unknown }).url);

    const service = new MetadataService();
    const metadata = await service.fetchMetadata(actor, workspaceId, url);
    return jsonOk(metadata);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
