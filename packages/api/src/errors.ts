import type { ApiErrorCode } from "@rv/types";

const HTTP_STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  VALIDATION_ERROR: 400,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  INVALID_TOKEN: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VERSION_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNPROCESSABLE_ENTITY: 422,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export class ApiServiceError extends Error {
  readonly code: ApiErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ApiServiceError";
    this.code = code;
    this.statusCode = HTTP_STATUS_BY_CODE[code];
    this.details = details;
  }
}

export function getPgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string" && /^[0-9A-Z]{5}$/.test(record.code)) {
      return record.code;
    }
    current = record.cause;
  }
  return undefined;
}

export function isPgUniqueViolation(error: unknown): boolean {
  return getPgErrorCode(error) === "23505";
}

export function isPgForeignKeyViolation(error: unknown): boolean {
  return getPgErrorCode(error) === "23503";
}

export function isPgCheckViolation(error: unknown): boolean {
  return getPgErrorCode(error) === "23514";
}
