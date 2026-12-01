/**
 * Resend's REST API (`POST https://api.resend.com/emails`), with plain `fetch`. Only used when
 * `EMAIL_PROVIDER=resend` in production (see `createEmailProvider`).
 *
 * Every request carries an `Idempotency-Key` that is the same on every attempt of a message
 * (`photo-email/<message id>`). Resend keeps keys for 24 hours, as long as the outbox retries, so
 * a lost response (timeout, reset, 5xx) is simply retried: Resend answers the repeat with the
 * first result instead of sending a second copy.
 *
 * Error answers are `{statusCode, name, message}`. Only the status and `name` are kept: the
 * `message` can quote the recipient's address.
 */
import { logError } from "../log.ts";
import type { EmailProvider, EmailSendRequest, EmailSendResult } from "./types.ts";

export const RESEND_SEND_URL = "https://api.resend.com/emails";

export interface ResendOptions {
  apiKey: string;
  /** `Haier Performance Lab <photos@example.com.au>`. */
  from: string;
  replyTo?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface ResendBody {
  id?: unknown;
  name?: unknown;
}

function base64(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

export class ResendProvider implements EmailProvider {
  readonly name = "resend" as const;
  private readonly options: ResendOptions;
  private readonly fetchFn: typeof fetch;

  constructor(options: ResendOptions) {
    this.options = options;
    this.fetchFn = options.fetch ?? fetch;
  }

  /** The request Resend is sent, exposed so tests can check it without any network call. */
  buildRequest(request: EmailSendRequest): { url: string; init: RequestInit } {
    const body: Record<string, unknown> = {
      from: this.options.from,
      to: [request.to],
      subject: request.subject,
      html: request.html,
      text: request.text,
    };
    if (this.options.replyTo) body.reply_to = this.options.replyTo;
    if (request.attachments?.length) {
      body.attachments = request.attachments.map((a) => ({
        filename: a.filename,
        content: base64(a.content),
      }));
    }
    if (request.tags?.length) body.tags = request.tags;
    return {
      url: RESEND_SEND_URL,
      init: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": request.idempotencyKey,
        },
        body: JSON.stringify(body),
      },
    };
  }

  async send(request: EmailSendRequest): Promise<EmailSendResult> {
    const { url, init } = this.buildRequest(request);
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        ...init,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
      });
    } catch (error) {
      // Before a response: DNS, refused, reset, timeout or abort. Resend may have accepted it,
      // but the idempotency key makes the retry safe either way.
      return { ok: false, kind: "retry", error: `network: ${(error as Error).name}` };
    }
    let payload: ResendBody = {};
    try {
      payload = (await response.json()) as ResendBody;
    } catch {
      // Keep the HTTP status as the error.
    }
    const name = typeof payload.name === "string" ? payload.name.slice(0, 60) : "";
    const error = `http ${response.status}${name ? ` ${name}` : ""}`;
    if (response.ok) {
      if (typeof payload.id === "string" && payload.id) {
        return { ok: true, providerMessageId: payload.id };
      }
      return { ok: false, kind: "retry", error: `http ${response.status} no id` };
    }
    const status = response.status;
    if (status === 401 || status === 403) return { ok: false, kind: "auth", error };
    if (status === 429 || status >= 500) return { ok: false, kind: "retry", error };
    if (status === 409) {
      if (name === "invalid_idempotent_request") {
        // Same key, different body: a bug on our side (the email must be the same every attempt).
        logError("Resend refused an idempotency key reused with a different body", error);
        return { ok: false, kind: "permanent", error };
      }
      // `concurrent_idempotent_requests`: the first request with this key is still running.
      return { ok: false, kind: "retry", error };
    }
    return { ok: false, kind: "permanent", error };
  }
}
