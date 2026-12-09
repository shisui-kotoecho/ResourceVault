import { randomUUID } from "node:crypto";
import { fail, getCurrentActorProfile, ok } from "@rv/api";
import { AuthError, requireActorFromHeaders } from "@rv/auth";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const requestId = randomUUID();
  try {
    const actor = await requireActorFromHeaders(request.headers);
    const profile = await getCurrentActorProfile(actor);
    return NextResponse.json(ok(profile), {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json(fail(error.code, error.message, requestId), {
        status: error.statusCode,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return NextResponse.json(
      fail("INTERNAL_ERROR", "Unable to resolve authenticated identity.", requestId),
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
