import { type Ref, useEffect, useRef, useState } from "react";

export function AttractScreen(props: {
  videoUrl?: string;
  deviceId: string;
  outboxDepth: number;
  /** Last send failure or lost-entry warning, for staff. */
  lastError: string | null;
  onStart: () => void;
}) {
  const dot = props.lastError ? "error" : props.outboxDepth > 0 ? "queued" : "clear";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the whole screen is a tap target; the real button inside is the accessible control.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the button inside handles keyboard activation.
    <div className="hk-screen hk-attract" onClick={props.onStart}>
      {props.videoUrl ? (
        <video src={props.videoUrl} autoPlay muted loop playsInline preload="auto" />
      ) : null}
      <div className="hk-attract-content">
        <p className="hk-attract-title">Haier Performance Lab</p>
        <button
          type="button"
          className="hk-btn hk-btn-huge"
          onClick={(e) => {
            e.stopPropagation();
            props.onStart();
          }}
        >
          Tap to play
        </button>
      </div>
      <div className="hk-status" aria-hidden="true" data-testid="staff-status">
        <span className="hk-dot" data-state={dot} />
        <span>
          {props.deviceId}
          {props.outboxDepth > 0 ? ` · ${props.outboxDepth} queued` : ""}
          {props.lastError ? ` · ${props.lastError}` : ""}
        </span>
      </div>
    </div>
  );
}

export function AgeGateScreen(props: { onAnswer: (adult: boolean) => void }) {
  const firstRef = useRef<HTMLButtonElement>(null);
  useEffect(() => firstRef.current?.focus(), []);
  return (
    <section className="hk-screen" aria-labelledby="hk-age-title">
      <h1 id="hk-age-title">Are you 18 or over?</h1>
      <div className="hk-btn-row">
        <button
          ref={firstRef}
          type="button"
          className="hk-btn hk-btn-huge"
          onClick={() => props.onAnswer(true)}
        >
          Yes, I'm 18 or over
        </button>
        <button
          type="button"
          className="hk-btn hk-btn-huge hk-btn-secondary"
          onClick={() => props.onAnswer(false)}
        >
          No, I'm under 18
        </button>
      </div>
    </section>
  );
}

export function GameFrame(props: {
  src: string;
  frameRef: Ref<HTMLIFrameElement>;
  ready: boolean;
  attempt: number;
}) {
  return (
    <>
      <iframe
        ref={props.frameRef}
        className="hk-game"
        title="Tennis game"
        src={props.src}
        sandbox="allow-scripts allow-same-origin"
        allow="autoplay"
        referrerPolicy="strict-origin"
      />
      {props.ready ? null : (
        <div className="hk-screen hk-loading" role="status">
          <h1>{props.attempt > 1 ? "Game is warming up…" : "Loading the game…"}</h1>
        </div>
      )}
    </>
  );
}

export function ThankYouScreen(props: {
  score: number | null;
  entryKept: boolean;
  onDone: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the button inside handles keyboard activation.
    <section className="hk-screen" aria-labelledby="hk-thanks-title" onClick={props.onDone}>
      <h1 id="hk-thanks-title">Thanks for playing!</h1>
      {props.score !== null ? <p className="hk-score">You scored {props.score}</p> : null}
      {props.entryKept ? <p>Thanks, you're in!</p> : null}
      <button type="button" className="hk-btn hk-btn-light">
        Finish
      </button>
    </section>
  );
}

export function MessageScreen(props: { title: string; body?: string }) {
  return (
    <section className="hk-screen" role="status">
      <h1>{props.title}</h1>
      {props.body ? <p>{props.body}</p> : null}
    </section>
  );
}

/** "Still playing?" / "Need more time?" with a visible countdown. */
export function IdleOverlay(props: {
  title: string;
  deadline: number;
  continueLabel: string;
  onContinue: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    buttonRef.current?.focus();
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const seconds = Math.max(0, Math.ceil((props.deadline - now) / 1000));
  return (
    <div className="hk-overlay">
      <div
        className="hk-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="hk-idle-title"
        aria-describedby="hk-idle-body"
      >
        <h2 id="hk-idle-title">{props.title}</h2>
        <p id="hk-idle-body">Starting again in {seconds} s</p>
        <button ref={buttonRef} type="button" className="hk-btn" onClick={props.onContinue}>
          {props.continueLabel}
        </button>
      </div>
    </div>
  );
}
