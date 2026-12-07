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
  /** The docent's Flash toggle: whether the photo light fires for the next photo. */
  flash: boolean;
  session: Session | null;
}

export interface Config {
  consentText: string;
  consentVersion: string;
  countdownFrom: number;
  streamMaxS: number;
  version: string;
}

/** The Pi's check of a typed address (photo_station/email_address.py). */
export interface EmailCheck {
  /** Normalised: trimmed, lower case. */
  email: string;
  masked: string;
  /** A likely intended address when the domain looks like a typo, e.g. gmial.com. */
  suggestion: string | null;
}

export type PhotoState =
  | "saved"
  | "uploading"
  | "uploaded"
  | "queued"
  | "email_sent"
  | "delivered"
  | "bounced"
  | "email_failed"
  | "deleted"
  | "attention";

export interface RecentPhoto {
  photoId: string;
  capturedAt: string;
  emailMasked: string | null;
  state: PhotoState;
  label: string;
  linkActive: boolean | null;
  error: string | null;
  canResend: boolean;
  canFixEmail: boolean;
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

/** Whether focus, brightness and colour are locked (photo_station/app.py, /api/camera). */
export interface CameraSettings {
  locked: boolean;
  /** False when the camera is missing: nothing can be changed. */
  open: boolean;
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
  checkEmail: (email: string) => call<EmailCheck>("POST", "/api/email/check", { email }),
  finish: (photoId: string, email: string, emailConfirmed: boolean, consent: boolean) =>
    call<{ photoId: string }>("POST", `/api/photos/${photoId}/finish`, {
      email,
      emailConfirmed,
      consent,
    }),
  recent: () => call<Recent>("GET", "/api/photos/recent"),
  setFlash: (on: boolean) => call<BoothState>("POST", "/api/flash", { on }),
  camera: () => call<CameraSettings>("GET", "/api/camera"),
  setCameraLock: (lock: boolean) =>
    call<CameraSettings>("POST", `/api/camera/${lock ? "lock" : "unlock"}`),
  fixEmail: (photoId: string, email: string) =>
    call<{ result: string; emailMasked: string | null }>(
      "POST",
      `/api/photos/${photoId}/fix-email`,
      { email },
    ),
  retry: (photoId: string) => call<{ photoId: string }>("POST", `/api/photos/${photoId}/retry`),
  resend: (photoId: string) =>
    call<{ result: string; delivery: string }>("POST", `/api/photos/${photoId}/resend`),
};
