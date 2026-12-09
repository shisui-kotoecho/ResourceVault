import { UserProfileService } from "@rv/api";
import { updateProfileSchema } from "@rv/validation";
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

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    const service = new UserProfileService();
    const profile = await service.getProfile(actor);
    return jsonOk(profile);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function PATCH(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const raw = await parseJsonBody(request);
    const input = updateProfileSchema.parse(raw);

    const service = new UserProfileService();
    const updated = await service.updateProfile(actor, input);
    return jsonOk(updated);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
