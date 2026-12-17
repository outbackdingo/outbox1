import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** Errors use Resend's shape: { statusCode, name, message }. */
export class ApiError extends Error {
  constructor(
    public statusCode: ContentfulStatusCode,
    public name: string,
    message: string,
  ) {
    super(message);
  }
}

export const errorResponse = (c: Context, err: ApiError) =>
  c.json({ statusCode: err.statusCode, name: err.name, message: err.message }, err.statusCode);

/** Map Cloudflare Email Service error codes to HTTP errors. */
export function fromCloudflareError(e: unknown): ApiError {
  if (e instanceof TypeError) return new ApiError(422, "validation_error", e.message);
  const code = e instanceof Error && "code" in e ? String((e as { code: unknown }).code) : "";
  const message = e instanceof Error ? e.message : String(e);
  switch (code) {
    case "E_RATE_LIMIT_EXCEEDED":
      return new ApiError(429, "rate_limit_exceeded", message);
    case "E_DAILY_LIMIT_EXCEEDED":
      return new ApiError(429, "daily_quota_exceeded", message);
    case "E_SENDER_NOT_VERIFIED":
    case "E_SENDER_DOMAIN_NOT_AVAILABLE":
    case "E_SENDER_DOMAIN_NOT_CONFIGURED":
      return new ApiError(403, "invalid_from_address", `${message} (${code})`);
    case "E_EMAIL_SENDING_NOT_READY":
      return new ApiError(409, "domain_not_ready", message);
    case "E_ACCOUNT_SUSPENDED":
      return new ApiError(403, "account_suspended", message);
    case "E_INTERNAL_SERVER_ERROR":
    case "E_DELIVERY_FAILED":
    case "":
      return new ApiError(500, "application_error", message);
    default:
      // Validation, recipient, header, size and attachment errors.
      return new ApiError(422, "validation_error", `${message} (${code})`);
  }
}
