/**
 * haier-bridge.mjs: the PlayCanvas side of the Haier Performance Lab wrapper's postMessage
 * contract v1 (tennis-wrapper/README.md, "Contract note for Neon Badger").
 *
 * An ESM script (the scripting system the PlayCanvas manual recommends for new projects). Add this
 * file to the project and the `haierBridge` script to one entity in the first scene that loads.
 * It:
 *   - posts `game:ready` from `initialize()`, which the PlayCanvas manual says runs once per script
 *     instance, after the application has loaded and the entity hierarchy is built;
 *   - posts `game:activity` on any pointer, touch or key input, at most once every 10 s;
 *   - posts `game:over` once, when the game fires the app event `haier:over`:
 *       this.app.fire('haier:over', { score: 1200, appliance: 'fridge', outcome: 'finished' });
 *   - posts `game:error` with code `WEBGL_CONTEXT_LOST` when the canvas loses its WebGL context.
 *
 * Every message goes to `window.parent` with `targetOrigin` set to the wrapper's exact origin,
 * never "*". The wrapper's origin is the game's own origin (when the build is hosted at
 * play.<domain>/game/) or one of ALLOWED_PARENT_ORIGINS. Nothing is posted when the page is not
 * framed by an allowed origin, or has no `?session=` parameter.
 */
import { Script } from "playcanvas";

// The wrapper origins that may embed this build, besides the build's own origin. Production,
// staging and preview origins go here and in the host's `Content-Security-Policy: frame-ancestors`.
// The localhost entries are the wrapper's dev harness.
const ALLOWED_PARENT_ORIGINS = [
  "https://play.example.com.au",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

const PROTO = "haier-ao";
const VERSION = 1;
const ACTIVITY_EVERY_MS = 10000;
const INPUT_EVENTS = ["pointerdown", "touchstart", "keydown"];

/** The framing page's origin, if it is allowed: `ancestorOrigins` (Safari, Chrome), else the referrer. */
function parentOrigin() {
  if (window.parent === window) return null;
  const allowed = ALLOWED_PARENT_ORIGINS.concat(window.location.origin);
  const candidates = [];
  if (window.location.ancestorOrigins && window.location.ancestorOrigins.length > 0) {
    candidates.push(window.location.ancestorOrigins[0]);
  }
  if (document.referrer) {
    try {
      candidates.push(new URL(document.referrer).origin);
    } catch {
      // Not a URL: ignore it.
    }
  }
  return candidates.find((origin) => allowed.includes(origin)) || null;
}

// What the wrapper accepts. A `game:over` that breaks any of these is dropped whole, and the game
// would then run on to the wrapper's hard cap, so a bad optional field is left out instead.
const APPLIANCE = /^[a-z0-9_-]{1,32}$/;
const OUTCOMES = ["finished", "quit", "timeout"];

/** A non-negative safe integer, or the fallback. */
function count(value, fallback) {
  return Number.isFinite(value) && value >= 0
    ? Math.min(Math.round(value), Number.MAX_SAFE_INTEGER)
    : fallback;
}

export class HaierBridge extends Script {
  static scriptName = "haierBridge";

  initialize() {
    this.sessionId = new URLSearchParams(window.location.search).get("session");
    this.targetOrigin = parentOrigin();
    this.readyAt = performance.now();
    this.lastActivity = -Infinity;
    this.overSent = false;

    this.onOver = (result) => this.over(result || {});
    this.onInput = () => this.activity();
    this.onContextLost = () => {
      this.post("game:error", { code: "WEBGL_CONTEXT_LOST" });
    };

    const canvas = this.app.graphicsDevice.canvas;
    this.app.on("haier:over", this.onOver);
    for (const type of INPUT_EVENTS) {
      window.addEventListener(type, this.onInput, { capture: true, passive: true });
    }
    canvas.addEventListener("webglcontextlost", this.onContextLost);

    this.once("destroy", () => {
      this.app.off("haier:over", this.onOver);
      for (const type of INPUT_EVENTS) {
        window.removeEventListener(type, this.onInput, { capture: true });
      }
      canvas.removeEventListener("webglcontextlost", this.onContextLost);
    });

    // performance.now() counts from the start of navigation, so this is the load time.
    this.post("game:ready", { loadMs: count(this.readyAt, 0) });
  }

  activity() {
    const now = performance.now();
    if (this.overSent || now - this.lastActivity < ACTIVITY_EVERY_MS) return;
    this.lastActivity = now;
    this.post("game:activity", {});
  }

  over(result) {
    if (this.overSent) return;
    this.overSent = true;
    const payload = {
      score: count(result.score, 0),
      durationMs: count(result.durationMs, count(performance.now() - this.readyAt, 0)),
    };
    if (typeof result.appliance === "string" && APPLIANCE.test(result.appliance)) {
      payload.appliance = result.appliance;
    }
    if (OUTCOMES.includes(result.outcome)) payload.outcome = result.outcome;
    this.post("game:over", payload);
  }

  post(type, payload) {
    if (!this.targetOrigin || !this.sessionId) return;
    const message = {
      proto: PROTO,
      v: VERSION,
      type,
      sessionId: this.sessionId,
      ts: Date.now(),
      payload,
    };
    window.parent.postMessage(message, this.targetOrigin);
  }
}
