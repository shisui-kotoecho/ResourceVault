import { WorkspaceService } from "@rv/api";
import { createWorkspaceSchema } from "@rv/validation";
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
    const service = new WorkspaceService();
    const workspaces = await service.listForActor(actor);
    return jsonOk(workspaces);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request);
    assertSameOriginMutation(request, actor);

    const body = await parseJsonBody(request);
    const input = createWorkspaceSchema.parse(body);

    const service = new WorkspaceService();
    const workspace = await service.createTeamWorkspace(actor, input);
    return jsonOk(workspace, { status: 201 });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
