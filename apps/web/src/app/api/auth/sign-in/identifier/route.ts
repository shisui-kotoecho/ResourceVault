import { signInWithIdentifier } from "@rv/auth";
import { signInIdentifierSchema } from "@rv/validation";
import type { NextRequest } from "next/server";
import {
  createRequestId,
  enforceRequestRateLimit,
  handleApiError,
  parseJsonBody,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  const requestId = createRequestId();
  try {
    await enforceRequestRateLimit(request, "auth");

    const body = await parseJsonBody(request);
    const parsed = signInIdentifierSchema.parse(body);

    return await signInWithIdentifier({
      identifier: parsed.identifier,
      password: parsed.password,
      rememberMe: parsed.rememberMe,
      requestUrl: request.url,
      headers: request.headers,
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
