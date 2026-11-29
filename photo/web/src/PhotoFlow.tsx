import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, api, type BoothState, type Config } from "./api.ts";
import { beep, unlockAudio } from "./beep.ts";
import { Details } from "./Details.tsx";
import { LivePreview } from "./LivePreview.tsx";

/** The guest flow. Which screen shows is decided by the Pi's state, not by this page. */
export function PhotoFlow({ state, config }: { state: BoothState; config: Config }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneSms, setDoneSms] = useState<boolean | null>(null);
  const session = state.session;

  // Beep on every countdown step the Pi sends.
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    const count = session?.phase === "countdown" ? session.count : null;
    if (count !== null && count !== lastCount.current) beep(false);
    if (session?.phase === "capturing" && lastCount.current !== 0) beep(true);
    lastCount.current = session?.phase === "capturing" ? 0 : count;
  }, [session?.phase, session?.count]);

  // The "Done" message clears itself, leaving a blank start screen for the next guest.
  useEffect(() => {
    if (doneSms === null) return;
    const timer = window.setTimeout(() => setDoneSms(null), 4000);
    return () => window.clearTimeout(timer);
  }, [doneSms]);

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
    if (doneSms !== null) {
      return (
        <div className="screen centered">
          <h1>All done!</h1>
          <p>{doneSms ? "The link is on its way by SMS." : "Scan the QR code any time today."}</p>
        </div>
      );
    }
    return (
      <AgeQuestion busy={busy} error={errorBox} onStart={(a, m) => run(() => api.start(a, m))} />
    );
  }

  switch (session.phase) {
    case "ready":
    case "error":
      return (
        <div className="screen">
          <LivePreview />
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
          <LivePreview />
          <div className="countdown">
            {session.phase === "countdown" ? session.count : "Smile!"}
          </div>
        </div>
      );
    case "review":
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
              disabled={busy}
              onClick={() => run(() => api.retake(session.id))}
            >
              Retake
            </button>
            <button
              type="button"
              className="primary big"
              disabled={busy}
              onClick={() => run(() => api.use(session.id))}
            >
              Use this one
            </button>
          </div>
        </div>
      );
    case "details":
      return (
        <div className="screen">
          <Details session={session} config={config} onDone={setDoneSms} />
        </div>
      );
  }
}

function AgeQuestion({
  busy,
  error,
  onStart,
}: {
  busy: boolean;
  error: ReactNode;
  onStart: (adult: boolean, minorInPhoto: boolean) => void;
}) {
  const [adult, setAdult] = useState<boolean | null>(null);
  if (adult === null) {
    return (
      <div className="screen centered">
        <h1>Are you 18 or over?</h1>
        <p>Ask the guest who will get the photo.</p>
        {error}
        <div className="actions">
          <button type="button" className="primary big" onClick={() => setAdult(true)}>
            Yes
          </button>
          <button
            type="button"
            className="secondary big"
            disabled={busy}
            onClick={() => onStart(false, true)}
          >
            No
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="screen centered">
      <h1>Is anyone in the photo under 18?</h1>
      <p>If so, the adult responsible for them must be here, and it's their details we use.</p>
      {error}
      <div className="actions">
        <button
          type="button"
          className="secondary big"
          disabled={busy}
          onClick={() => onStart(true, true)}
        >
          Yes
        </button>
        <button
          type="button"
          className="primary big"
          disabled={busy}
          onClick={() => onStart(true, false)}
        >
          No
        </button>
      </div>
      <button type="button" className="link" onClick={() => setAdult(null)}>
        Back
      </button>
    </div>
  );
}
