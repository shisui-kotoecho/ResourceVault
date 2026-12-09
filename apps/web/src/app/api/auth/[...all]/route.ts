import { getAuth } from "@rv/auth";
import { toNextJsHandler } from "better-auth/next-js";
import type { NextRequest } from "next/server";
import { createRequestId, enforceRequestRateLimit, handleApiError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const handler = toNextJsHandler({
  handler: (request) => getAuth().handler(request),
});

async function withAuthRateLimit(
  request: NextRequest,
  policy: "auth" | "apiRead",
  delegate: (req: NextRequest) => Promise<Response>,
): Promise<Response> {
  const requestId = createRequestId();
  try {
    await enforceRequestRateLimit(request, policy);
  } catch (error) {
    return handleApiError(error, requestId);
  }
  return delegate(request);
}

export async function GET(request: NextRequest): Promise<Response> {
  return withAuthRateLimit(request, "apiRead", handler.GET);
}

export async function POST(request: NextRequest): Promise<Response> {
  return withAuthRateLimit(request, "auth", handler.POST);
}

export async function PATCH(request: NextRequest): Promise<Response> {
  return withAuthRateLimit(request, "auth", handler.PATCH);
}

export async function PUT(request: NextRequest): Promise<Response> {
  return withAuthRateLimit(request, "auth", handler.PUT);
}

export async function DELETE(request: NextRequest): Promise<Response> {
  return withAuthRateLimit(request, "auth", handler.DELETE);
}
