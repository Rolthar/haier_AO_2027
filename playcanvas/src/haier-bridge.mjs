/**
 * Haier Performance Lab wrapper bridge: posts the postMessage contract v1
 * (shared/src/tennis-contract.ts in the wrapper repo) to the kiosk page that frames this game.
 *
 *   game:ready     once, when the PlayCanvas app starts
 *   game:activity  on touch, pointer or key input, at most every 10 s
 *   game:over      once, when the game leaves its results screen after a round (or after
 *                  RESULTS_FALLBACK_MS if it never does)
 *   game:error     when the canvas loses its WebGL context
 *
 * It is a plain module, not a PlayCanvas script asset, so a fresh export from the PlayCanvas
 * editor keeps working without it: re-add `import './haier-bridge.mjs';` to src/main.mjs.
 * It reads the game only through the tennis game manager's documented app events: "Round ended"
 * (`tennis:round:end`, with the score) and "Title" (the game is back on its start screen). If
 * those are renamed without the `tennisGameManager` script's eventNames attribute, game:over is
 * no longer sent and the kiosk falls back to its own timers.
 *
 * Nothing is posted unless the page is framed by an allowed origin with `?session=<uuid>`.
 */

// The kiosk shows "thank you" and reloads as soon as game:over arrives, so game:over waits for
// the game to leave its own results screen. This is only the longest it waits if that never
// happens; keep it above the game's "result seconds" setting.
const RESULTS_FALLBACK_MS = 20000;

// Wrapper origins besides this build's own origin (the build is served from the kiosk's /game/).
const ALLOWED_PARENT_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

const ACTIVITY_EVERY_MS = 10000;
const INPUT_EVENTS = ['pointerdown', 'touchstart', 'keydown'];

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
    return candidates.find(origin => allowed.includes(origin)) || null;
}

/** A non-negative safe integer (what the wrapper accepts), or 0. */
function count(value) {
    return Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), Number.MAX_SAFE_INTEGER) : 0;
}

/** The tennis game manager's event names (its attribute, so the editor can rename them). */
function eventNames(app) {
    const entity = app.root.findOne(node => node.script && node.script.tennisGameManager);
    const names = (entity && entity.script.tennisGameManager.eventNames) || {};
    return { roundEnd: names.roundEnd || 'tennis:round:end', title: names.title || 'tennis:title' };
}

function start(app, sessionId, targetOrigin) {
    const post = (type, payload) => {
        window.parent.postMessage(
            { proto: 'haier-ao', v: 1, type, sessionId, ts: Date.now(), payload },
            targetOrigin
        );
    };

    let playStartedAt = performance.now();
    let overSent = false;
    let lastActivity = -Infinity;

    const over = (result, durationMs) => {
        if (overSent) return;
        overSent = true;
        post('game:over', { score: count(result && result.score), durationMs, outcome: 'finished' });
    };

    const ready = () => {
        playStartedAt = performance.now();
        // performance.now() counts from the start of navigation, so this is the load time.
        post('game:ready', { loadMs: count(playStartedAt) });

        const names = eventNames(app);
        app.on(names.roundEnd, (result) => {
            const durationMs = count(performance.now() - playStartedAt);
            const send = () => over(result, durationMs);
            app.once(names.title, send);
            setTimeout(send, RESULTS_FALLBACK_MS);
        });
    };
    // `start` fires once, after preload and the first scene. If it already has, say so now.
    if (app.root.children.length > 0) ready();
    else app.once('start', ready);

    for (const type of INPUT_EVENTS) {
        window.addEventListener(type, () => {
            const now = performance.now();
            if (overSent || now - lastActivity < ACTIVITY_EVERY_MS) return;
            lastActivity = now;
            post('game:activity', {});
        }, { capture: true, passive: true });
    }

    app.graphicsDevice.canvas.addEventListener('webglcontextlost', () => {
        post('game:error', { code: 'WEBGL_CONTEXT_LOST' });
    });
}

const sessionId = new URLSearchParams(window.location.search).get('session');
const targetOrigin = parentOrigin();
if (sessionId && targetOrigin) {
    // The app is created by bootstrap/start.js, which main.mjs loads after this module.
    const waitForApp = setInterval(() => {
        const app = window.pc && window.pc.AppBase.getApplication();
        if (!app) return;
        clearInterval(waitForApp);
        start(app, sessionId, targetOrigin);
    }, 50);
}
