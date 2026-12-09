import { ApiServiceError, UserSettingsService, type UpdateUserSettingsInput } from "@rv/api";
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
    const service = new UserSettingsService();
    const settings = await service.getForActor(actor);
    return jsonOk(settings);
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
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiServiceError("VALIDATION_ERROR", "Settings payload must be a JSON object.");
    }

    const body = raw as Record<string, unknown>;
    const input: UpdateUserSettingsInput = {
      ...(typeof body.locale === "string" ? { locale: body.locale } : {}),
      ...(body.defaultView === "grid" || body.defaultView === "list"
        ? { defaultView: body.defaultView }
        : {}),
      ...(typeof body.defaultSort === "string"
        ? { defaultSort: body.defaultSort as UpdateUserSettingsInput["defaultSort"] }
        : {}),
      ...(typeof body.metadataFetchOptIn === "boolean"
        ? { metadataFetchOptIn: body.metadataFetchOptIn }
        : {}),
    };

    const service = new UserSettingsService();
    const updated = await service.updateForActor(actor, input);
    return jsonOk(updated);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
