# @haier/tennis-wrapper

The bench iPad host for Neon Badger's PlayCanvas tennis game (docs/PLAN.md, "4. iPad tennis
wrapper"). A thin kiosk page: it shows the game and resets itself for the next guest. It collects
nothing: no questions, no form, no consent, no entries, no device id, no heartbeat.

A React 19 client component, `<TennisKiosk config={...} />`, mounted by the cloud app at `/play`
(`https://play.<domain>/`) and runnable on its own through Vite.

Flow: attract ("Tap to play", optional muted looping video) → game in a sandboxed iframe → on
`game:over`, the "Still playing?" timeout or the hard cap, a short thank-you → probe the internet →
`location.reload()` (or "Game back in a moment" until the link returns). The full reload is the
reset: it drops the game's WebGL context and memory, which iPad Safari does not reliably free for
an iframe removed from a page that stays open.

## Run it

```sh
pnpm install
pnpm --filter @haier/tennis-wrapper dev
```

The harness (`dev/harness.ts`) starts two servers on two origins, so the iframe, the
`postMessage` origin check and the `event.source` check really run:

| URL | What |
|---|---|
| http://localhost:5173/ | The kiosk (Vite), with the mock game on the other origin |
| http://localhost:5173/?game=same-origin | The kiosk with the mock game on its own origin at `/game/index.html`, as a self-hosted PlayCanvas export would be. A dev switch only; the cloud's `/play` reads no query parameters |
| http://localhost:5174/ | The mock game (`mock-game/`, served as plain static files) |
| http://localhost:5173/api/v1/health | The health endpoint the reload probe needs (200) |

`VITE_ATTRACT_VIDEO_URL=/some.mp4` adds an attract video. The mock game's bridge only posts to
its own origin and the origins in its `ALLOWED_PARENT_ORIGINS` (`localhost:5173` and
`127.0.0.1:5173`), so keep `KIOSK_PORT` at 5173 or edit that list too.

## Scripts

| Script | What |
|---|---|
| `dev` | The two-origin harness above |
| `test` | Vitest (jsdom), including the bridge script on the engine stand-in |
| `e2e` | Playwright against the harness: attract → game → thank you → probe → reload with the cross-origin and the same-origin mock game, and a stock build that posts nothing. Uses the pre-installed Chromium; `playwright test --trace off` |
| `typecheck` | `tsc` |
| `build` | `vite build` of the standalone kiosk into `dist/` (a bundling check; the cloud app builds the source itself) |

## In the cloud app

- `cloud/src/app/play/page.tsx` mounts `<TennisKiosk>` with the config from
  `cloud/src/lib/tennis.ts`, which reads env only: `TENNIS_GAME_URL` (required) and
  `TENNIS_ATTRACT_VIDEO_URL` (optional). No database, no query parameters. An unset or unusable
  `TENNIS_GAME_URL` shows `KioskSetupNeeded` with the reason, never a half-working kiosk.
- On the play host (`PLAY_BASE_URL`), `src/proxy.ts` serves `/play` at `/`, so the Home Screen
  URL is just `https://play.<domain>/`.
- `/play` headers (set in `src/proxy.ts` at request time, so a new `TENNIS_GAME_URL` needs no
  rebuild):
  - `Content-Security-Policy: frame-src <game>; connect-src 'self' <game>`, where `<game>` is the
    game's origin, or `'self'` when `TENNIS_GAME_URL` is a path. `connect-src` covers the reload
    probe.
  - `Cache-Control: no-store`, so every reload after a game fetches the page fresh and a new
    deploy or game URL reaches the iPads at the next guest.
  - `X-Robots-Tag: noindex, nofollow`.
  - The site-wide `Referrer-Policy: no-referrer` applies. The iframe overrides it with
    `referrerpolicy="strict-origin"`, so the game host sees our origin (which the bridge script can
    use to find its parent) and nothing more.
- `GET /api/v1/health` (no auth, 200, `no-store`) must answer for the reload probe.
- `next.config.ts` sends `X-Frame-Options: SAMEORIGIN` and `frame-ancestors 'self'` for
  `/game/*` instead of the site-wide `DENY`, for a self-hosted build.

No CSS import is needed: the component renders its own `<style>` (classes start with `hk-`) and
sets the kiosk `html, body` rules.

### Config

| Field | Meaning |
|---|---|
| `gameUrl` | The PlayCanvas build: an absolute http(s) URL, or a path on this site such as `/game/index.html`. The wrapper adds `?session=<uuid>` only. Its origin is the only one whose messages count |
| `attractVideoUrl` | Optional muted looping attract video (absolute URL or path) |
| `healthPath` | Same-origin health endpoint for the reload probe. Default `/api/v1/health` |
| `staffCorner` | `top-right` (default), `top-left`, `bottom-right` or `bottom-left` |
| `timers` | Any of `readyTimeoutMs` (25 s), `gameIdleMs` (60 s), `idleCountdownMs` (10 s), `maxGameMs` (6 min), `thankYouMs` (5 s), `probeTimeoutMs` (4 s), `probeIntervalMs` (5 s) |

## Hosting the game

Either way the iframe has `sandbox="allow-scripts allow-same-origin"`, `allow="autoplay"` and
`referrerpolicy="strict-origin"`. `allow-same-origin` is needed: without it the game runs on an
opaque `null` origin, so PlayCanvas's asset and WebAssembly `fetch`es become CORS requests that a
static host refuses, storage throws, and messages arrive with origin `null`.

**On another origin** (`TENNIS_GAME_URL=https://game.example.com/tennis/index.html`, PlayCanvas-
or Neon Badger-hosted). The sandbox keeps the game on its own origin, so it cannot touch the
wrapper page. The host must send `Content-Security-Policy: frame-ancestors https://play.<domain>
<staging origins>` and no `X-Frame-Options`. The reload probe sends a `no-cors` `HEAD`; any answer
counts.

PlayCanvas's own hosting (`playcanv.as`) has not been checked for this. If the published URL wraps
the build in a page of its own (for example its own iframe), the game's `window.parent` is not our
page and its messages are dropped; and we do not know which `frame-ancestors` or `X-Frame-Options`
it sends. Open the URL, check the canvas is in the top document, and try it in the harness
(`VITE_GAME_URL=<url> pnpm --filter @haier/tennis-wrapper dev`) before relying on it.

**On our origin** (`TENNIS_GAME_URL=/game/index.html`, a PlayCanvas export zip unpacked into
`cloud/public/game/`). Simplest to run, and the reload probe can require a 2xx from the game URL.
The trade-off: with `allow-scripts allow-same-origin` on a same-origin document the sandbox
contains nothing. The game can reach `window.parent.document`, remove its own sandbox and call our
`/api` routes as this page. We accept that because the build is a static upload we review, the
page holds no secrets and no guest data, and the bench iPads have no admin session. If that ever
stops being true, host the export on a separate origin (its own subdomain or Vercel project) and
use its absolute URL. Check that the export runs from a sub-folder (`/game/`): we have not
verified how every PlayCanvas export version writes its asset paths.

## How it behaves

- **Messages:** one counts only if its origin is the game's origin, `event.source` is the iframe's
  window, and it parses as a v1 message for the current session. `game:over` is handled once.
- **Ready:** `game:ready` or the iframe's `load` event, whichever comes first. So a stock
  PlayCanvas build that posts nothing still lifts the loading cover. Neither within 25 s → a new
  iframe and session ("Game is warming up…"), then the offline screen. Note that `load` also
  fires for an error page the frame shows, so with a stock build a broken game is caught by the
  reset probe and the hard cap, not by the retry.
- **Ending a game:** `game:over` (with the score, if any), `game:error` after ready, "Still
  playing?" running out, or the hard cap (`maxGameMs` from ready) → thank-you screen for 5 s (or
  **Finish**) → reset.
- **"Still playing?"** Touches inside the game never reach the wrapper (a cross-origin frame keeps
  its events, and the wrapper does not reach into a same-origin one either), so this runs only
  once the game has sent a `game:activity`. Then 60 s without another one shows the prompt with a
  10 s countdown. A game that never sends `game:activity` gets no idle prompt; the hard cap and the
  game's own `game:over` (`outcome: "timeout"`) cover it.
- **Staff reset:** five taps within 3 s in an 80 × 80 px zone above the iframe (`staffCorner`,
  top-right by default). It always calls `location.reload()` straight away, with no probe, so it
  also gets staff out of the offline screen.
- **Reset:** probe `GET {healthPath}` (must be 2xx) and the game URL (cache-busted; a same-origin
  game must answer 2xx, another origin any answer to a `no-cors` `HEAD`), 4 s timeout. Both pass →
  `location.reload()`. Otherwise the iframe is removed, "Game back in a moment" shows, and it
  probes every 5 s and reloads when both pass. `navigator.onLine` is never read.
- **Storage:** none. Nothing in localStorage, sessionStorage, IndexedDB or cookies.

## iPad set-up checklist

From docs/PLAN.md, plus what the wrapper needs:

- [ ] Passcode set, and a Guided Access passcode set (Face ID / Touch ID exit off).
- [ ] Auto-Lock off (Settings › Display & Brightness), and Guided Access display auto-lock Never.
- [ ] Automatic iPadOS updates off.
- [ ] Do Not Disturb (Focus) always on.
- [ ] Kept out of direct sun, and on power.
- [ ] Rotation lock on in landscape; Settings › Multitasking & Gestures › **Full Screen Apps**.
- [ ] Open `https://play.<domain>/` in Safari, Share › **Add to Home Screen**, launch from the
      Home Screen icon (it opens full screen as a web app).
- [ ] Play one game on the icon to warm the cache, then start Guided Access (triple-click) with
      hardware buttons, Motion and Keyboards off.
- [ ] Test the staff reset (five quick taps in the staff corner, top-right by default).

## Contract note for Neon Badger (one page)

**Embedding.** We load your PlayCanvas build in an iframe at `<your URL>?session=<uuid>`, with
`sandbox="allow-scripts allow-same-origin"` and `allow="autoplay"`. No top navigation, popups,
forms or modals are allowed. If you host it, your host must send
`Content-Security-Policy: frame-ancestors https://play.<our domain> <our staging origins>` and no
`X-Frame-Options`. If we self-host your export zip at `https://play.<our domain>/game/`, it must
run from that sub-folder. Do not rely on cookies; storage in the frame may be partitioned. Before
each reload we fetch your game URL (with a `_probe` parameter).

**Session.** The only thing we pass is the opaque `session` query parameter (a lowercase UUID).
You never receive personal data, and we collect none. Put the same id in every message.

**Messages** (`window.parent.postMessage(msg, "<our exact origin>")`, never `"*"`):

```json
{ "proto": "haier-ao", "v": 1, "type": "game:ready", "sessionId": "<uuid>", "ts": 1768200000000,
  "payload": { "buildVersion": "1.4.0", "loadMs": 5200 } }
{ "proto": "haier-ao", "v": 1, "type": "game:activity", "sessionId": "<uuid>", "payload": {} }
{ "proto": "haier-ao", "v": 1, "type": "game:over", "sessionId": "<uuid>",
  "payload": { "score": 1200, "appliance": "fridge", "durationMs": 95000, "outcome": "finished" } }
{ "proto": "haier-ao", "v": 1, "type": "game:error", "sessionId": "<uuid>",
  "payload": { "code": "WEBGL_CONTEXT_LOST", "message": "optional, max 500 chars" } }
```

| Type | When | Rules |
|---|---|---|
| `game:ready` | The app has started and the title screen is interactive | Optional (the iframe's `load` also counts), but send it |
| `game:activity` | While the guest is touching the screen | At most once every 10 s, payload `{}`. Once we have seen one, 60 s without another shows "Still playing?" over your game. If you never send it we never show that prompt, so end an abandoned match yourself with `game:over` and `outcome: "timeout"` |
| `game:over` | Match finished, guest quit, or your own idle timeout | Exactly once. `score` and `durationMs` non-negative integers; `appliance` `[a-z0-9_-]{1,32}`; `outcome` `finished`, `quit` or `timeout`. Without it the game runs until our 6-minute cap |
| `game:error` | Fatal error (load failed, WebGL context lost, out of memory) | Post it and do not reload yourself; codes `LOAD_FAILED`, `WEBGL_CONTEXT_LOST`, `OOM`, `OTHER` |

The schemas are in `shared/src/tennis-contract.ts`, with JSON Schema in `shared/json-schema/` and
samples in `shared/fixtures/tennis-contract/`.

**The bridge script.** `mock-game/haier-bridge.mjs` does all of the above. It is an ESM script
(`import { Script } from 'playcanvas'`, a class with `static scriptName = 'haierBridge'`), the
scripting system the PlayCanvas manual recommends for new projects; a project on classic scripts
(`pc.createScript`) needs the same logic ported. Set our production origin in its
`ALLOWED_PARENT_ORIGINS` (it also accepts its own origin, for the self-hosted case), add the file
to the project and the `haierBridge` script to an entity in the first scene. It uses only:

- `initialize()` to post `game:ready` (PlayCanvas runs it once the app has started and the
  scene's preloaded assets are loaded), and the script's `destroy` event to remove its listeners;
- the app event `haier:over`, which your game code fires once at the end:
  `this.app.fire('haier:over', { score, appliance, outcome, durationMs })` (`durationMs` optional;
  the bridge falls back to the time since ready);
- DOM listeners: `pointerdown`, `touchstart` and `keydown` on `window` (capture phase) for
  `game:activity`, and `webglcontextlost` on `this.app.graphicsDevice.canvas` for `game:error`.
  We used DOM events rather than the engine's input devices and device-lost events so the script
  depends on as little engine API as possible.

**Keep the staff zone clear.** An invisible 80 × 80 px zone in the **top-right** corner (we will
tell you if we move it) sits above your game and takes taps for the staff reset. Put no UI there.

**Also:**

- Audio: a tap in our page does not unlock audio in your frame. Check that sound starts after the
  guest's first tap inside the game on an iPad; we have not verified PlayCanvas's own unlock
  behaviour for an iframe.
- Apply `touch-action: manipulation`, no pinch zoom and no text selection inside the game.
- No links, no `alert()`, no per-guest persistence, no runtime third-party requests.
- We reload the whole page after every game, so cope with being unloaded at any moment.
- Keep the render resolution modest on the iPad (a device pixel ratio of about 1.5 at most). The
  PlayCanvas project settings have a device pixel ratio option; check the current engine docs for
  the exact setting or API rather than taking a name from us.

**Mock.** `mock-game/index.html` runs `haier-bridge.mjs` on `mock-game/fake-playcanvas.mjs`, a
tiny stand-in for the engine (not PlayCanvas; never ship it). Its **Stock build** toggle stops the
bridge, to see how the wrapper behaves with a build that posts nothing.

## Known limitations

- **In-game idle depends on the game.** Without `game:activity` there is no "Still playing?"
  during play; an abandoned game ends at the game's own timeout or our 6-minute cap.
- **A stock build is only as good as `load`.** Without `game:ready` the wrapper cannot tell a
  game that loaded from a frame that shows an error page.
- **The staff reset reloads without a probe.** If the internet is down, Safari may show its error
  page; staff relaunch from the Home Screen icon.
- **A same-origin build is not isolated** from the wrapper page (see "Hosting the game").
