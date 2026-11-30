/**
 * ClickSend REST API v3, sending from the dedicated ClickSend number (`CLICKSEND_FROM`).
 * Only used when `SMS_PROVIDER=clicksend` in production (see `createSmsProvider`).
 *
 * Each attempt carries its own `custom_string` (`<message id>.<attempt>`), so:
 * - a lost response (timeout, abort, 5xx) is looked up in the SMS history before resending;
 * - a deliberate Resend is a new message with a new link, so its body differs from the first
 *   and ClickSend's duplicate check does not block it.
 * `DUPLICATE_MESSAGE` therefore means ClickSend already accepted this very message, and is treated
 * as sent. Check this reading against ClickSend support before go-live (see cloud/README.md).
 */
import type { SmsLookupResult, SmsProvider, SmsSendRequest, SmsSendResult } from "./types.ts";

export const CLICKSEND_API = "https://rest.clicksend.com/v3";
export const CLICKSEND_SEND_URL = `${CLICKSEND_API}/sms/send`;
export const CLICKSEND_HISTORY_URL = `${CLICKSEND_API}/sms/history`;

/** Per-message statuses that will never succeed on retry. */
const PERMANENT_STATUSES = new Set([
  "INVALID_RECIPIENT",
  "INVALID_SENDER_ID",
  "COUNTRY_NOT_ENABLED",
  "BLOCKED",
  "BLOCKED_SENDER_ID",
  "INVALID_REQUEST",
]);

/** Connection errors that happen before any byte reaches ClickSend: safe to retry blindly. */
const NOT_SENT_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "EHOSTUNREACH"]);

export interface ClickSendOptions {
  username: string;
  apiKey: string;
  from: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface ClickSendResponse {
  response_code?: string;
  response_msg?: string;
  data?: { messages?: { message_id?: string; status?: string }[] };
}

interface ClickSendHistory {
  data?: { data?: { message_id?: string; custom_string?: string }[] };
}

function errorCode(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: unknown } }).cause;
  return typeof cause?.code === "string" ? cause.code : undefined;
}

export class ClickSendProvider implements SmsProvider {
  readonly name = "clicksend" as const;
  private readonly options: ClickSendOptions;
  private readonly fetchFn: typeof fetch;

  constructor(options: ClickSendOptions) {
    this.options = options;
    this.fetchFn = options.fetch ?? fetch;
  }

  private authHeader(): string {
    return `Basic ${Buffer.from(`${this.options.username}:${this.options.apiKey}`).toString("base64")}`;
  }

  /** The request ClickSend is sent, exposed so tests can check it without any network call. */
  buildRequest(request: SmsSendRequest): { url: string; init: RequestInit } {
    return {
      url: CLICKSEND_SEND_URL,
      init: {
        method: "POST",
        headers: { Authorization: this.authHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [
            {
              source: "haier-cloud",
              from: this.options.from,
              to: request.to,
              body: request.body,
              custom_string: request.reference,
            },
          ],
        }),
      },
    };
  }

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    const { url, init } = this.buildRequest(request);
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        ...init,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      });
    } catch (error) {
      const code = errorCode(error);
      if (code && NOT_SENT_CODES.has(code)) {
        return { ok: false, kind: "retry", error: `network: ${code}` };
      }
      // A timeout or reset may come after ClickSend accepted the message.
      return { ok: false, kind: "unknown", error: `network: ${(error as Error).name}` };
    }
    let payload: ClickSendResponse = {};
    try {
      payload = (await response.json()) as ClickSendResponse;
    } catch {
      // Keep the HTTP status as the error.
    }
    const detail = `${payload.response_code ?? ""}`.trim();
    if (response.status === 401) return { ok: false, kind: "auth", error: "http 401" };
    if (response.status === 429) return { ok: false, kind: "retry", error: "http 429" };
    if (response.status >= 500) {
      return { ok: false, kind: "unknown", error: `http ${response.status}` };
    }
    if (!response.ok) {
      return { ok: false, kind: "permanent", error: `http ${response.status} ${detail}`.trim() };
    }
    const message = payload.data?.messages?.[0];
    const status = message?.status ?? "UNKNOWN";
    if (status === "SUCCESS" && message?.message_id) {
      return { ok: true, providerMessageId: message.message_id };
    }
    if (status === "DUPLICATE_MESSAGE") {
      return { ok: false, kind: "duplicate", error: "clicksend: DUPLICATE_MESSAGE" };
    }
    if (status === "INSUFFICIENT_CREDIT") {
      return { ok: false, kind: "retry", error: "clicksend: INSUFFICIENT_CREDIT" };
    }
    return {
      ok: false,
      kind: PERMANENT_STATUSES.has(status) ? "permanent" : "retry",
      error: `clicksend: ${status}`,
    };
  }

  /** The history request for a reference, exposed for tests. */
  buildLookupUrl(reference: string, since: Date, now = new Date()): string {
    const params = new URLSearchParams({
      date_from: String(Math.floor(since.getTime() / 1000) - 300),
      date_to: String(Math.floor(now.getTime() / 1000) + 300),
      q: `custom_string:${reference}`,
      limit: "100",
    });
    return `${CLICKSEND_HISTORY_URL}?${params}`;
  }

  /**
   * Looks a reference up in ClickSend's SMS history. Only an exact `custom_string` match counts,
   * whatever the search returns.
   */
  async lookup(reference: string, since: Date): Promise<SmsLookupResult> {
    try {
      const response = await this.fetchFn(this.buildLookupUrl(reference, since), {
        headers: { Authorization: this.authHeader() },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      });
      if (!response.ok) return { error: `history http ${response.status}` };
      const payload = (await response.json()) as ClickSendHistory;
      const match = payload.data?.data?.find((m) => m.custom_string === reference);
      return match?.message_id
        ? { found: true, providerMessageId: match.message_id }
        : { found: false };
    } catch (error) {
      return { error: `history: ${(error as Error).name}` };
    }
  }
}
