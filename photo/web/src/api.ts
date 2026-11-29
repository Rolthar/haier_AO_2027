/** Types and calls for the photo service on the Pi (photo/src/photo_station/app.py). */

export type Phase = "ready" | "countdown" | "capturing" | "review" | "details" | "error";

export interface Session {
  id: string;
  adult: boolean;
  minorInPhoto: boolean;
  phase: Phase;
  count: number | null;
  error: string | null;
  take: { photoId: string; previewUrl: string; width: number; height: number } | null;
  link: { linkToken: string; qrUrl: string; downloadUrl: string } | null;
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
  hasPhone: boolean;
  adult: boolean;
  state: PhotoState;
  label: string;
  linkActive: boolean | null;
  qrRevoked: boolean;
  error: string | null;
  canResend: boolean;
  canFixNumber: boolean;
}

export interface Recent {
  online: boolean;
  waiting: number;
  oldestPendingAgeS: number | null;
  attention: number;
  banner: { level: "info" | "warning" | "error"; text: string } | null;
  photos: RecentPhoto[];
}

/** An error the ambassador should read: the Pi's own message, or a network failure. */
export class ApiError extends Error {}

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
    throw new ApiError(data.error ?? `Something went wrong (${response.status}).`);
  }
  return data as T;
}

export const api = {
  config: () => call<Config>("GET", "/api/config"),
  state: () => call<BoothState>("GET", "/api/state"),
  start: (adult: boolean, minorInPhoto: boolean) =>
    call<BoothState>("POST", "/api/sessions", { adult, minorInPhoto }),
  shoot: (id: string) => call<BoothState>("POST", `/api/sessions/${id}/shoot`),
  retake: (id: string) => call<BoothState>("POST", `/api/sessions/${id}/retake`),
  use: (id: string) => call<BoothState>("POST", `/api/sessions/${id}/use`),
  discard: (id: string) => call<BoothState>("POST", `/api/sessions/${id}/discard`),
  checkPhone: (number: string, country: string) =>
    call<PhoneCheck>("POST", "/api/phone/check", { number, country }),
  finish: (photoId: string, consent: boolean, phone: string | null, country: string) =>
    call<{ photoId: string; sms: boolean }>("POST", `/api/photos/${photoId}/finish`, {
      consent,
      phone,
      country,
    }),
  recent: () => call<Recent>("GET", "/api/photos/recent"),
  fixNumber: (photoId: string, number: string, country: string) =>
    call<{ result: string; phoneMasked: string | null }>(
      "POST",
      `/api/photos/${photoId}/fix-number`,
      { number, country },
    ),
  resend: (photoId: string) =>
    call<{ result: string; sms: string }>("POST", `/api/photos/${photoId}/resend`),
};
