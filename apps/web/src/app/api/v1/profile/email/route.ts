import { UserProfileService } from "@rv/api";
import { changeEmailRequestSchema } from "@rv/validation";
import type { NextRequest } from "next/server";
import {
  assertSameOriginMutation,
  createRequestId,
  handleApiError,
  jsonOk,
  parseJsonBody,
  requireAuthenticatedActor,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request, { rateLimitPolicy: "auth" });
    assertSameOriginMutation(request, actor);

    const raw = await parseJsonBody(request);
    const input = changeEmailRequestSchema.parse(raw);

    const service = new UserProfileService();
    const result = await service.requestEmailChange(actor, input, request.headers);
    return jsonOk(result, { status: 200 });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
