/**
 * ClickSend REST API v3, sending from the dedicated ClickSend number (`CLICKSEND_FROM`).
 * Only used when `SMS_PROVIDER=clicksend` in production (see `createSmsProvider`).
 */
import type { SmsProvider, SmsSendRequest, SmsSendResult } from "./types.ts";

export const CLICKSEND_SEND_URL = "https://rest.clicksend.com/v3/sms/send";

/** Per-message statuses that will never succeed on retry. */
const PERMANENT_STATUSES = new Set([
  "INVALID_RECIPIENT",
  "INVALID_SENDER_ID",
  "COUNTRY_NOT_ENABLED",
  "BLOCKED",
  "BLOCKED_SENDER_ID",
  "DUPLICATE_MESSAGE",
  "INVALID_REQUEST",
]);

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

export class ClickSendProvider implements SmsProvider {
  readonly name = "clicksend" as const;
  private readonly options: ClickSendOptions;
  private readonly fetchFn: typeof fetch;

  constructor(options: ClickSendOptions) {
    this.options = options;
    this.fetchFn = options.fetch ?? fetch;
  }

  /** The request ClickSend is sent, exposed so tests can check it without any network call. */
  buildRequest(request: SmsSendRequest): { url: string; init: RequestInit } {
    const auth = Buffer.from(`${this.options.username}:${this.options.apiKey}`).toString("base64");
    return {
      url: CLICKSEND_SEND_URL,
      init: {
        method: "POST",
        headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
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
      return { ok: false, retryable: true, error: `network: ${(error as Error).message}` };
    }
    let payload: ClickSendResponse = {};
    try {
      payload = (await response.json()) as ClickSendResponse;
    } catch {
      // Keep the HTTP status as the error.
    }
    if (!response.ok) {
      const retryable =
        response.status === 429 || response.status >= 500 || response.status === 401;
      return {
        ok: false,
        retryable,
        error:
          `http ${response.status}: ${payload.response_code ?? ""} ${payload.response_msg ?? ""}`.trim(),
      };
    }
    const message = payload.data?.messages?.[0];
    const status = message?.status ?? "UNKNOWN";
    if (status === "SUCCESS" && message?.message_id) {
      return { ok: true, providerMessageId: message.message_id };
    }
    return { ok: false, retryable: !PERMANENT_STATUSES.has(status), error: `clicksend: ${status}` };
  }
}
