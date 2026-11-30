import type { ApiErrorCode } from "@haier/shared";

const STATUS: Record<ApiErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  internal: 500,
};

/** An error with an API error code. Route handlers turn it into an `ApiError` response. */
export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;

  /** `status` overrides the code's usual one, e.g. 413 for a `bad_request` that is too large. */
  constructor(code: ApiErrorCode, message: string, status?: number) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status ?? STATUS[code];
  }
}
