/** Types and calls for the photo service on the Pi (photo/src/photo_station/app.py). */

export type Phase = "ready" | "countdown" | "capturing" | "review" | "saving" | "details" | "error";

export interface Session {
  id: string;
  minorInPhoto: boolean;
  phase: Phase;
  count: number | null;
  error: string | null;
  take: { photoId: string; previewUrl: string; width: number; height: number } | null;
}

export interface BoothState {
  seq: number;
  paused: boolean;
  pausedMessage: string | null;
  reloadSeq: number;
  session: Session | null;
}

export interface Config {
  consentText: string;
  consentVersion: string;
  defaultCountry: string;
  countries: { code: string; dial: string }[];
  countdownFrom: number;
  streamMaxS: number;
  version: string;
}

export interface PhoneCheck {
  e164: string;
  formatted: string;
  country: string | null;
}

export type PhotoState =
  | "saved"
  | "uploading"
  | "sent"
  | "sms_sent"
  | "delivered"
  | "sms_failed"
  | "deleted"
  | "attention";

export interface RecentPhoto {
  photoId: string;
  capturedAt: string;
  phoneMasked: string | null;
  state: PhotoState;
  label: string;
  linkActive: boolean | null;
  error: string | null;
  canResend: boolean;
  canFixNumber: boolean;
  canRetry: boolean;
}

export interface Recent {
  online: boolean;
  tokenRejected: boolean;
  waiting: number;
  oldestPendingAgeS: number | null;
  attention: number;
  banner: { level: "info" | "warning" | "error"; text: string } | null;
  photos: RecentPhoto[];
}

/** An error the docent should read: the Pi's own message, or a network failure. */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new ApiError("Can't reach the photo booth. Check the iPad is on the booth Wi-Fi.");
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    throw new ApiError(data.error ?? `Something went wrong (${response.status}).`, response.status);
  }
  return data as T;
}

export const api = {
  config: () => call<Config>("GET", "/api/config"),
  state: () => call<BoothState>("GET", "/api/state"),
  start: (minorInPhoto: boolean, discardCurrent = false) =>
    call<BoothState>("POST", "/api/sessions", { minorInPhoto, discardCurrent }),
  shoot: (id: string) => call<BoothState>("POST", `/api/sessions/${id}/shoot`),
  retake: (id: string) => call<BoothState>("POST", `/api/sessions/${id}/retake`),
  use: (id: string) => call<BoothState>("POST", `/api/sessions/${id}/use`),
  discard: (id: string) => call<BoothState>("POST", `/api/sessions/${id}/discard`),
  checkPhone: (number: string, country: string) =>
    call<PhoneCheck>("POST", "/api/phone/check", { number, country }),
  finish: (
    photoId: string,
    phone: string,
    country: string,
    numberConfirmed: boolean,
    consent: boolean,
  ) =>
    call<{ photoId: string }>("POST", `/api/photos/${photoId}/finish`, {
      phone,
      country,
      numberConfirmed,
      consent,
    }),
  recent: () => call<Recent>("GET", "/api/photos/recent"),
  fixNumber: (photoId: string, number: string, country: string) =>
    call<{ result: string; phoneMasked: string | null }>(
      "POST",
      `/api/photos/${photoId}/fix-number`,
      { number, country },
    ),
  retry: (photoId: string) => call<{ photoId: string }>("POST", `/api/photos/${photoId}/retry`),
  resend: (photoId: string) =>
    call<{ result: string; sms: string }>("POST", `/api/photos/${photoId}/resend`),
};
