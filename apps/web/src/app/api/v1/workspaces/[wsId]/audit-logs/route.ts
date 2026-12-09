import { AuditLogService } from "@rv/api";
import type { NextRequest } from "next/server";
import {
  createRequestId,
  handleApiError,
  jsonOk,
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

    const limitParam = request.nextUrl.searchParams.get("limit");
    const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : undefined;
    const action = request.nextUrl.searchParams.get("action") ?? undefined;

    const service = new AuditLogService();
    const entries = await service.listForWorkspace(actor, workspaceId, {
      ...(parsedLimit !== undefined && Number.isFinite(parsedLimit) ? { limit: parsedLimit } : {}),
      ...(action ? { action } : {}),
    });

    return jsonOk(entries);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
