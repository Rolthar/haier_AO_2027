/**
 * Parses a ClickSend delivery receipt push. ClickSend posts either a form
 * (`application/x-www-form-urlencoded`) or JSON, with the fields `message_id`, `status`,
 * `status_code`, `status_text`, `error_code`, `error_text`, `custom_string`, `timestamp`,
 * `timestamp_send`, `user_id`, `subaccount_id` and `message_type`. Before go-live, check the
 * mapping against a receipt from ClickSend's "Create Test SMS Receipt" (see cloud/README.md).
 */
import type { DeliveryReceipt } from "./outbox.ts";

export const RECEIPT_MAX_BYTES = 64 * 1024;

function pick(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text === "" ? undefined : text;
}

/** Returns null when the body can't be read as a receipt. */
export function parseClickSendReceipt(
  contentType: string | null,
  body: string,
): DeliveryReceipt | null {
  if (body.length > RECEIPT_MAX_BYTES) return null;
  let record: Record<string, unknown>;
  if ((contentType ?? "").includes("application/json")) {
    try {
      const data = JSON.parse(body) as unknown;
      if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
      record = data as Record<string, unknown>;
    } catch {
      return null;
    }
  } else {
    record = Object.fromEntries(new URLSearchParams(body));
  }
  return {
    providerMessageId: pick(record, "message_id"),
    reference: pick(record, "custom_string"),
    status: pick(record, "status"),
    statusCode: pick(record, "status_code"),
    statusText: pick(record, "status_text"),
    errorText: pick(record, "error_text"),
  };
}
