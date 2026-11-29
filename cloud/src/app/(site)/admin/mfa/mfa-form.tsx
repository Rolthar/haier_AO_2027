"use client";

import { createBrowserClient } from "@supabase/ssr";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useMemo, useState } from "react";

type Step =
  | { kind: "loading" }
  | { kind: "enrol"; factorId: string; qr: string; secret: string }
  | { kind: "verify"; factorId: string }
  | { kind: "error"; message: string };

export function MfaForm({ supabaseUrl, anonKey }: { supabaseUrl: string; anonKey: string }) {
  const supabase = useMemo(() => createBrowserClient(supabaseUrl, anonKey), [supabaseUrl, anonKey]);
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error: listError } = await supabase.auth.mfa.listFactors();
      if (cancelled) return;
      if (listError) return setStep({ kind: "error", message: listError.message });
      const verified = data.totp[0];
      if (verified) return setStep({ kind: "verify", factorId: verified.id });
      // Remove half-finished enrolments so a fresh QR code can be made.
      for (const factor of data.all) {
        if (factor.factor_type === "totp" && factor.status !== "verified") {
          await supabase.auth.mfa.unenroll({ factorId: factor.id });
        }
      }
      const { data: enrolled, error: enrolError } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "Haier Performance Lab admin",
      });
      if (cancelled) return;
      if (enrolError) return setStep({ kind: "error", message: enrolError.message });
      setStep({
        kind: "enrol",
        factorId: enrolled.id,
        qr: enrolled.totp.qr_code,
        secret: enrolled.totp.secret,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (step.kind !== "enrol" && step.kind !== "verify") return;
    setBusy(true);
    setError(null);
    const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
      factorId: step.factorId,
      code: code.trim(),
    });
    setBusy(false);
    if (verifyError) return setError("That code didn't work. Try the current one.");
    router.replace("/admin");
    router.refresh();
  }

  if (step.kind === "loading") return <p className="muted">Loading…</p>;
  if (step.kind === "error") return <p className="error">{step.message}</p>;

  return (
    <form onSubmit={submit} className="stack">
      {step.kind === "enrol" && (
        <>
          <p>Scan this with your authenticator app, then enter the 6-digit code.</p>
          {/* biome-ignore lint/performance/noImgElement: an inline SVG data URL from Supabase */}
          <img src={step.qr} alt="Authenticator QR code" width={200} height={200} />
          <p className="muted">
            Or enter this key: <code>{step.secret}</code>
          </p>
        </>
      )}
      {step.kind === "verify" && <p>Enter the 6-digit code from your authenticator app.</p>}
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        required
        aria-label="Authenticator code"
      />
      <button type="submit" disabled={busy}>
        {busy ? "Checking…" : "Continue"}
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
