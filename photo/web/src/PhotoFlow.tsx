import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, api, type BoothState, type Config } from "./api.ts";
import { beep, unlockAudio } from "./beep.ts";
import { Details } from "./Details.tsx";
import { LivePreview } from "./LivePreview.tsx";

/** The guest flow. Which screen shows is decided by the Pi's state, not by this page. */
export function PhotoFlow({ state, config }: { state: BoothState; config: Config }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const session = state.session;

  // Beep on every countdown step the Pi sends.
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    const count = session?.phase === "countdown" ? session.count : null;
    if (count !== null && count !== lastCount.current) beep(false);
    if (session?.phase === "capturing" && lastCount.current !== 0) beep(true);
    lastCount.current = session?.phase === "capturing" ? 0 : count;
  }, [session?.phase, session?.count]);

  // The "sent" message clears itself, leaving a blank start screen for the next guest.
  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => setSent(false), 4000);
    return () => window.clearTimeout(timer);
  }, [sent]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** Starts a guest. If another guest's photo is still in progress, ask before deleting it. */
  const start = (minorInPhoto: boolean) =>
    run(async () => {
      try {
        await api.start(minorInPhoto);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 409) throw e;
        const ok = window.confirm(
          "Another guest's photo hasn't been sent yet. Delete it and start a new guest?",
        );
        if (ok) await api.start(minorInPhoto, true);
      }
    });

  const errorBox = error && <p className="error banner-error">{error}</p>;

  if (state.paused) {
    return (
      <div className="screen centered">
        <h1>Photos are paused</h1>
        <p>{state.pausedMessage ?? "Back in a moment."}</p>
      </div>
    );
  }

  if (!session) {
    if (sent) {
      return (
        <div className="screen centered">
          <h1>All done!</h1>
          <p>Your photo is on its way by email. It may take a minute or two.</p>
        </div>
      );
    }
    return <AgeQuestion busy={busy} error={errorBox} onStart={start} />;
  }

  switch (session.phase) {
    case "ready":
    case "error":
      return (
        <div className="screen">
          <LivePreview streamMaxS={config.streamMaxS} />
          {session.error && <p className="error">{session.error}</p>}
          {errorBox}
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => run(() => api.discard(session.id))}
            >
              Cancel
            </button>
            <button
              type="button"
              className="primary big"
              disabled={busy}
              onClick={() => {
                unlockAudio();
                void run(() => api.shoot(session.id));
              }}
            >
              Take photo
            </button>
          </div>
        </div>
      );
    case "countdown":
    case "capturing":
      return (
        <div className="screen">
          <LivePreview streamMaxS={config.streamMaxS} />
          <div className="countdown">
            {session.phase === "countdown" ? session.count : "Smile!"}
          </div>
        </div>
      );
    case "review":
    case "saving":
      return (
        <div className="screen">
          {session.take && (
            <img className="review" src={session.take.previewUrl} alt="Just taken, framed" />
          )}
          {errorBox}
          <div className="actions">
            <button
              type="button"
              className="secondary big"
              disabled={busy || session.phase === "saving"}
              onClick={() => run(() => api.retake(session.id))}
            >
              Retake
            </button>
            <button
              type="button"
              className="primary big"
              disabled={busy || session.phase === "saving"}
              onClick={() => run(() => api.use(session.id))}
            >
              {session.phase === "saving" ? "Saving…" : "Use this one"}
            </button>
          </div>
        </div>
      );
    case "details":
      return (
        <div className="screen">
          <Details session={session} config={config} onSent={() => setSent(true)} />
        </div>
      );
  }
}

/**
 * Only an adult gives an email address. An under-18 guest is asked to fetch the adult responsible for
 * them, who answers for the photo; there is no dead end.
 */
function AgeQuestion({
  busy,
  error,
  onStart,
}: {
  busy: boolean;
  error: ReactNode;
  onStart: (minorInPhoto: boolean) => void;
}) {
  const [step, setStep] = useState<"age" | "minor" | "fetch-adult">("age");

  if (step === "age") {
    return (
      <div className="screen centered">
        <h1>Are you 18 or over?</h1>
        <p>Ask the guest who will get the photo by email.</p>
        {error}
        <div className="actions">
          <button type="button" className="primary big" onClick={() => setStep("minor")}>
            Yes
          </button>
          <button type="button" className="secondary big" onClick={() => setStep("fetch-adult")}>
            No
          </button>
        </div>
      </div>
    );
  }
  if (step === "fetch-adult") {
    return (
      <div className="screen centered">
        <h1>We need a parent or guardian</h1>
        <p>
          Under 18s can be in the photo, but the adult responsible for them gets it by email. Ask
          them to come over.
        </p>
        {error}
        <div className="actions">
          <button
            type="button"
            className="primary big"
            disabled={busy}
            onClick={() => onStart(true)}
          >
            The adult is here
          </button>
        </div>
        <button type="button" className="link" onClick={() => setStep("age")}>
          Back
        </button>
      </div>
    );
  }
  return (
    <div className="screen centered">
      <h1>Is anyone in the photo under 18?</h1>
      <p>If so, it's your email we use, as the adult responsible for them.</p>
      {error}
      <div className="actions">
        <button
          type="button"
          className="secondary big"
          disabled={busy}
          onClick={() => onStart(true)}
        >
          Yes
        </button>
        <button
          type="button"
          className="primary big"
          disabled={busy}
          onClick={() => onStart(false)}
        >
          No
        </button>
      </div>
      <button type="button" className="link" onClick={() => setStep("age")}>
        Back
      </button>
    </div>
  );
}
