import { ImportExportService } from "@rv/api";
import { exportQuerySchema } from "@rv/validation";
import { NextResponse, type NextRequest } from "next/server";
import {
  createRequestId,
  extractQueryParams,
  handleApiError,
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
    const actor = await requireAuthenticatedActor(request, { rateLimitPolicy: "importExport" });
    const { wsId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");

    const rawQuery = extractQueryParams(request.nextUrl.searchParams, ["tagIds"]);
    const query = exportQuerySchema.parse(rawQuery);

    const service = new ImportExportService();
    const exported = await service.exportWorkspace(actor, workspaceId, {
      format: query.format,
      ...(query.view !== undefined ? { view: query.view } : {}),
      ...(query.collectionId !== undefined ? { collectionId: query.collectionId } : {}),
      ...(query.tagIds.length > 0 ? { tagIds: query.tagIds } : {}),
      ...(query.q !== undefined ? { q: query.q } : {}),
    });

    const headers: Record<string, string> = {
      "Content-Type": exported.contentType,
      "Content-Disposition": `attachment; filename="${exported.filename}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "X-Resource-Count": String(exported.resourceCount),
    };

    if (query.format === "html") {
      headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
    }

    return new NextResponse(exported.content, {
      status: 200,
      headers,
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
