import { getHealthReport, ok } from "@rv/api";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const report = await getHealthReport();
  const statusCode = report.status === "ok" ? 200 : 503;

  return NextResponse.json(ok(report), {
    status: statusCode,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
