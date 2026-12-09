import type { ApiErrorEnvelope, ApiPaginationMeta, ApiSuccessEnvelope } from "@rv/types";

export function ok<T>(data: T, meta?: ApiPaginationMeta): ApiSuccessEnvelope<T> {
  return meta ? { data, meta } : { data };
}

export function fail(
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
): ApiErrorEnvelope {
  return {
    error: {
      code,
      message,
      requestId,
      ...(details !== undefined ? { details } : {}),
    },
  };
}
