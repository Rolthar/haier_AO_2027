import { type Ref, useEffect, useRef, useState } from "react";

export function AttractScreen(props: { videoUrl?: string; onStart: () => void }) {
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
    </div>
  );
}

/**
 * The game iframe. `allow-same-origin` keeps the game on its real origin: a PlayCanvas build loads
 * its assets and WebAssembly with `fetch`, which an opaque (`null`) origin would turn into CORS
 * requests that a static host refuses, and its messages would arrive with origin `null`. For a game
 * on another origin that is still isolated from this page. For a game served from this origin
 * (`/game/index.html`) the sandbox then contains nothing: the build can reach this page's DOM. That
 * is accepted because the build is our own static upload and this page holds no secrets and no
 * guest data (tennis-wrapper/README.md, "Same-origin hosting").
 */
export function GameFrame(props: {
  src: string;
  frameRef: Ref<HTMLIFrameElement>;
  ready: boolean;
  attempt: number;
  onLoad: () => void;
  /** Preloading behind the attract screen: loaded but not shown, and no loading cover. */
  hidden?: boolean;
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
        onLoad={props.onLoad}
        style={props.hidden ? { visibility: "hidden" } : undefined}
      />
      {props.ready || props.hidden ? null : (
        <div className="hk-screen hk-loading" role="status">
          <h1>{props.attempt > 1 ? "Game is warming up…" : "Loading the game…"}</h1>
        </div>
      )}
    </>
  );
}

export function ThankYouScreen(props: { score: number | null; onDone: () => void }) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the button inside handles keyboard activation.
    <section className="hk-screen" aria-labelledby="hk-thanks-title" onClick={props.onDone}>
      <h1 id="hk-thanks-title">Thanks for playing!</h1>
      {props.score !== null ? <p className="hk-score">You scored {props.score}</p> : null}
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

/** "Still playing?" with a visible countdown. */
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
