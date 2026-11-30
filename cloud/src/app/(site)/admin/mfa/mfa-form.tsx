"use client";

import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { type FormEvent, useState } from "react";
import { authClient } from "../auth-client.ts";

function CodeInput() {
  return (
    <input
      name="code"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={6}
      required
      aria-label="Authenticator code"
    />
  );
}

/** Enter the code at sign-in, once two-factor is set up. */
export function MfaVerifyForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
    setBusy(true);
    setError(null);
    const { error: verifyError } = await authClient.twoFactor.verifyTotp({ code });
    setBusy(false);
    if (verifyError) {
      setError("That code didn't work. Try the current one, or sign in again.");
      return;
    }
    router.replace("/admin");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="stack">
      <p>Enter the 6-digit code from your authenticator app.</p>
      <CodeInput />
      <button type="submit" disabled={busy}>
        {busy ? "Checking…" : "Continue"}
      </button>
      {error && <p className="error">{error}</p>}
      <p className="muted">
        <a href="/admin/login">Back to sign in</a>
      </p>
    </form>
  );
}

type Enrolment = { qr: string; uri: string; backupCodes: string[] };

/**
 * First sign-in: confirm the password, scan the QR code into an authenticator app, then enter a
 * code to switch two-factor on. Backup codes are shown once.
 */
export function MfaSetupForm() {
  const router = useRouter();
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setBusy(true);
    setError(null);
    const { data, error: enableError } = await authClient.twoFactor.enable({ password });
    setBusy(false);
    if (enableError || !data || !("totpURI" in data)) {
      setError("That password isn't right.");
      return;
    }
    setEnrolment({
      uri: data.totpURI,
      qr: await QRCode.toDataURL(data.totpURI, { margin: 1, width: 220 }),
      backupCodes: data.backupCodes,
    });
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
    setBusy(true);
    setError(null);
    const { error: verifyError } = await authClient.twoFactor.verifyTotp({ code });
    setBusy(false);
    if (verifyError) {
      setError("That code didn't work. Check the time on your phone and try the current one.");
      return;
    }
    router.replace("/admin");
    router.refresh();
  }

  if (!enrolment) {
    return (
      <form onSubmit={start} className="stack">
        <p>Two-step sign in is required. Confirm your password to set up an authenticator app.</p>
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-label="Password"
        />
        <button type="submit" disabled={busy}>
          {busy ? "Checking…" : "Continue"}
        </button>
        {error && <p className="error">{error}</p>}
      </form>
    );
  }

  return (
    <form onSubmit={confirm} className="stack">
      <p>Scan this with your authenticator app, then enter the 6-digit code it shows.</p>
      {/* biome-ignore lint/performance/noImgElement: a generated data URL */}
      <img src={enrolment.qr} alt="Authenticator QR code" width={220} height={220} />
      <details>
        <summary>Can't scan it?</summary>
        <code style={{ wordBreak: "break-all" }}>{enrolment.uri}</code>
      </details>
      <p className="muted">
        Backup codes (each works once if you lose your phone). Keep them somewhere safe:
      </p>
      <code className="token">{enrolment.backupCodes.join("  ")}</code>
      <CodeInput />
      <button type="submit" disabled={busy}>
        {busy ? "Checking…" : "Turn on and continue"}
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
