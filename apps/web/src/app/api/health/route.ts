import { getHealthReport, ok } from "@rv/api";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const strict = request.nextUrl.searchParams.get("strict") === "true";
  const report = await getHealthReport();
  const statusCode = strict && report.status !== "ok" ? 503 : 200;

  return NextResponse.json(ok(report), {
    status: statusCode,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
