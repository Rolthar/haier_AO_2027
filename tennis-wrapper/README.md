# @haier/tennis-wrapper

The bench iPad wrapper around Neon Badger's tennis game (docs/PLAN.md, "4. iPad tennis wrapper").
A React 19 client component, `<TennisKiosk config={...} />`, mounted by the cloud app at `/play`
and runnable on its own through Vite.

Flow: attract → "Are you 18 or over?" → (No: game; Yes: form or **Skip and play**) → game in a
sandboxed cross-origin iframe → thank you → probe the internet → `location.reload()` (or "Game back
in a moment" until it is reachable).

An entry is created only with a marketing opt-in, or a prize draw entry when `prizeDraw` is set.
Under-18s, Skip, and a form with neither box ticked store nothing.

## Run it

```sh
pnpm install
pnpm --filter @haier/tennis-wrapper dev
```

The harness (`dev/harness.ts`) starts two servers on two origins, so the iframe, the
`postMessage` origin check and the `event.source` check really run:

| URL | What |
|---|---|
| http://localhost:5173/?device=bench-dev&k=dev-token-123456 | The kiosk (Vite), with a mock device API |
| http://localhost:5174/ | The mock game (`mock-game/index.html`, served as a plain static file) |
| http://localhost:5173/__mock/state | What the mock API received: entries, heartbeat count, last heartbeat |
| `POST` http://localhost:5173/__mock/entries-fail?on=1 | Make the entries endpoint answer 503 (`?on=0` to undo), to watch the outbox retry |

`VITE_PRIZE_DRAW=1 pnpm --filter @haier/tennis-wrapper dev` shows the prize draw tick box. The
mock game only posts to the origins in its `ALLOWED_PARENT_ORIGINS` (`localhost:5173` and
`127.0.0.1:5173`), so keep `KIOSK_PORT` at 5173 or edit that list too.

To try the 25 s retry and the offline screen, open http://localhost:5174/ directly, tap **Never
send ready** (it is kept in localStorage for the next loads), then play from the kiosk.

## Scripts

| Script | What |
|---|---|
| `dev` | The two-origin harness above |
| `test` | Vitest (jsdom + fake-indexeddb) |
| `e2e` | Playwright against the harness: a full adult flow with the cross-origin mock game. Uses the pre-installed Chromium; `playwright test --trace off` |
| `typecheck` | `tsc` |
| `build` | `vite build` of the standalone kiosk into `dist/` (a bundling check; the cloud app builds the source itself) |

## Mount in Next.js 16 (`cloud/app/play/page.tsx`)

1. Add the dependency to `cloud/package.json`: `"@haier/tennis-wrapper": "workspace:*"`.
2. In `cloud/next.config.ts`:

   ```ts
   transpilePackages: ["@haier/shared", "@haier/tennis-wrapper"],
   ```

3. The page (a server component; `TennisKiosk` is the `"use client"` boundary and all its props
   are plain data):

   ```tsx
   import {
     type KioskBaseConfig,
     KioskSetupNeeded,
     kioskConfigFromParams,
     TennisKiosk,
   } from "@haier/tennis-wrapper";
   import type { Metadata, Viewport } from "next";

   export const dynamic = "force-dynamic";
   export const metadata: Metadata = {
     title: "Haier Performance Lab",
     appleWebApp: { capable: true, statusBarStyle: "black-translucent" },
     referrer: "strict-origin",
     robots: { index: false, follow: false },
   };
   export const viewport: Viewport = {
     width: "device-width",
     initialScale: 1,
     maximumScale: 1,
     userScalable: false,
     viewportFit: "cover",
   };

   const base: KioskBaseConfig = {
     apiBaseUrl: "", // same origin: /api/v1/device/*
     gameUrl: process.env.TENNIS_GAME_URL ?? "",
     allowedGameOrigins: [new URL(process.env.TENNIS_GAME_URL ?? "https://invalid").origin],
     prizeDraw: process.env.TENNIS_PRIZE_DRAW === "1",
     appVersion: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "dev",
     consent: {
       version: "tennis-2027-01", // must match a consent_texts row
       notice: "…Haier's short collection notice…",
       marketingLabel: "Yes, Haier Australia can email me news and offers. Unsubscribe anytime.",
       fullText: "…full privacy and terms text, paragraphs separated by blank lines…",
       privacyPolicyUrl: "https://www.haier.com.au/privacy-policy/",
     },
     // attractVideoUrl: "/play/attract.mp4",
   };

   export default async function PlayPage(props: {
     searchParams: Promise<Record<string, string | string[] | undefined>>;
   }) {
     const config = kioskConfigFromParams(await props.searchParams, base);
     return config ? <TennisKiosk config={config} /> : <KioskSetupNeeded />;
   }
   ```

4. No CSS import is needed: the component renders its own `<style>` (classes start with `hk-`)
   and sets the kiosk `html, body` rules. Keep the page free of other layout chrome.
5. Headers for `/play`: `Content-Security-Policy: frame-src <Neon Badger origin>` and a
   `connect-src` that allows the same origin and the game origin (the reload probe fetches the
   game URL in `no-cors` mode). Neon Badger's host must send `frame-ancestors https://play.<domain>`.
6. The cloud's `POST /api/v1/device/entries` and `/heartbeat` use the shared schemas; entries come
   from the outbox in batches of up to 50 and are resent until they appear in `stored` or
   `rejected`.

`readKioskConfigFromLocation(base)` does the same as `kioskConfigFromParams` from
`window.location`, for a client-only mount (the Vite harness uses it).

### Config

| Field | Meaning |
|---|---|
| `deviceId`, `deviceToken` | From the Home Screen URL `?device=bench-1&k=<token>` |
| `apiBaseUrl` | Cloud origin, or `""` for the page's own |
| `gameUrl` | Neon Badger's game; the wrapper adds `?session=<uuid>` only |
| `allowedGameOrigins` | Exact origins the game may post from |
| `consent` | `version`, `notice`, `marketingLabel`, `fullText`, optional `prizeDrawLabel`, `privacyPolicyUrl` (QR code in the modal) |
| `prizeDraw` | Shows the draw tick box; a draw entry is then kept without marketing consent |
| `timers` | Any of `readyTimeoutMs` (25 s), `gameIdleMs` (60 s), `formIdleMs` (45 s), `idleCountdownMs` (10 s), `maxGameMs` (6 min), `thankYouMs` (8 s), `flushIntervalMs` (30 s), `maxBackoffMs` (2 min), `heartbeatIntervalMs` (30 s), `probeTimeoutMs` (4 s), `probeIntervalMs` (5 s) |
| `probeUrls` | What must answer before a reload. Default: the page's own URL and `gameUrl` |
| `attractVideoUrl`, `appVersion` | Optional |

## How it behaves

- **Game iframe:** `sandbox="allow-scripts allow-same-origin"`, `allow="autoplay"`,
  `referrerpolicy="strict-origin"` (so the device token in our URL never reaches the game host).
  A message counts only if its origin is allowlisted, `event.source` is the iframe's window, and it
  parses as a v1 message for the current session. `game:over` is handled once.
- **Timers:** no `game:ready` in 25 s → a new iframe and session ("Game is warming up…"), then the
  offline screen. "Still playing?" after 60 s with no touch, 10 s countdown, then reset. Hard cap
  `maxGameMs` from `game:ready`. "Need more time?" after 45 s on the age gate or form.
- **Staff reset:** five taps within 3 s in the top-right 80 × 80 px corner (above the iframe).
- **Outbox:** IndexedDB (`idb-keyval`, database `haier-tennis-outbox`). Written before anything is
  sent; flushed on enqueue, page load, `visibilitychange` and a 30 s timer; exponential backoff from
  2 s to 2 min after failures; a record is deleted only when a 2xx response lists it in `stored` or
  `rejected`. `navigator.onLine` is never read. Logs carry counts and status codes only.
- **Reset:** probe (`HEAD`, `no-cors`, cache-busted, 4 s timeout). Reachable → `location.reload()`.
  Not → iframe removed, "Game back in a moment", probe every 5 s, reload when it answers.
- **Heartbeat:** every 30 s while visible, the shared bench heartbeat (`state`, `outboxDepth`,
  `gameReachable`, `lastGameAt`, `uptimeS`). Response commands are ignored (cut in PLAN.md).
- **Personal data** lives only in React state and the outbox record. Nothing personal goes to
  localStorage, sessionStorage, the URL or logs. localStorage holds one timestamp (`lastGameAt`).

## iPad set-up checklist

From docs/PLAN.md, plus what the wrapper needs:

- [ ] Passcode set, and a Guided Access passcode set (Face ID / Touch ID exit off).
- [ ] Auto-Lock off (Settings › Display & Brightness), and Guided Access display auto-lock Never.
- [ ] Settings › General › Keyboard: **Predictive**, **Auto-Correction** off; Safari **AutoFill** off;
      no "My Card" contact. So the next guest is never shown the last guest's email.
- [ ] Automatic iPadOS updates off.
- [ ] Do Not Disturb (Focus) always on.
- [ ] Kept out of direct sun, and on power.
- [ ] Rotation lock on in landscape; Settings › Multitasking & Gestures › **Full Screen Apps**.
- [ ] Open `https://play.<domain>/?device=bench-N&k=<token>` in Safari, Share › **Add to Home
      Screen**, launch from the Home Screen icon (it opens full screen as a web app).
- [ ] Play one game on the icon to warm the cache, then start Guided Access (triple-click) with
      hardware buttons and Motion off, Keyboards on.
- [ ] Check the admin Devices screen shows `bench-N` green (heartbeat) with outbox depth 0.
- [ ] Test the staff reset (five quick taps top-right).

## Contract note for Neon Badger (one page)

**Embedding.** We load your game in an iframe at `<your URL>?session=<uuid>`, with
`sandbox="allow-scripts allow-same-origin"` and `allow="autoplay"`. No top navigation, popups,
forms or modals are allowed. Your host must send
`Content-Security-Policy: frame-ancestors https://play.<our domain> <our staging origins>` and no
`X-Frame-Options`. Do not rely on cookies; storage in the frame is partitioned.

**Session.** The only thing we pass is the opaque `session` query parameter (a lowercase UUID).
You never receive personal data. Put the same id in every message.

**Messages** (`window.parent.postMessage(msg, "<our exact origin>")`, never `"*"`; keep an
allowlist of our production, staging and preview origins):

```json
{ "proto": "haier-ao", "v": 1, "type": "game:ready", "sessionId": "<uuid>", "ts": 1768200000000,
  "payload": { "buildVersion": "1.4.0", "loadMs": 5200 } }
{ "proto": "haier-ao", "v": 1, "type": "game:over", "sessionId": "<uuid>",
  "payload": { "score": 1200, "appliance": "fridge", "durationMs": 95000, "outcome": "finished" } }
{ "proto": "haier-ao", "v": 1, "type": "game:error", "sessionId": "<uuid>",
  "payload": { "code": "WEBGL_CONTEXT_LOST", "message": "optional, max 500 chars" } }
```

| Type | When | Rules |
|---|---|---|
| `game:ready` | Assets loaded, title screen interactive | Within 25 s of the iframe loading, or we retry once and then show an offline screen |
| `game:over` | Match finished or guest quit | Exactly once. `score` and `durationMs` non-negative integers; `appliance` `[a-z0-9_-]{1,32}`; `outcome` `finished`, `quit` or `timeout` |
| `game:error` | Fatal error (load failed, WebGL context lost, OOM) | Post it and do not reload yourself; codes `LOAD_FAILED`, `WEBGL_CONTEXT_LOST`, `OOM`, `OTHER` |

The schemas are in `shared/src/tennis-contract.ts`, with JSON Schema in `shared/json-schema/` and
samples in `shared/fixtures/tennis-contract/`.

**Also:** show your own first-tap screen to unlock audio (a tap in our page does not unlock audio
in your frame). Keep the top-right 80 px corner free of UI (staff gesture). Apply
`touch-action: manipulation`, no pinch zoom and no text selection inside the game. No links, no
`alert()`, no per-guest persistence, no runtime third-party requests. We reload the whole page after
every game, so cope with being unloaded at any moment. Cap `devicePixelRatio` at about 1.5.

**Mock.** `mock-game/index.html` is a working reference: copy it, change
`ALLOWED_PARENT_ORIGINS`, and compare its messages with yours.

## Known limitations

- **Idle detection inside the game is approximate.** Touches in a cross-origin iframe never reach
  our page. The wrapper treats each tap that moves focus into the frame (a `blur` of our window) as
  activity and then takes focus back, so the next tap counts too. Whether WebKit fires that on every
  tap needs checking on a real iPad; a guest who keeps playing may see "Still playing?" and has to
  tap **Keep playing**. A `game:activity` message (in the research draft, not in contract v1) would
  make this exact.
- **No pairing, PIN pad or remote commands** (cut in PLAN.md). The token lives in the Home Screen URL.
- **The probe proves reachability, not health.** A 5xx from the game host still counts as up; the
  25 s ready timeout then catches a broken game.
- **The overseas chip** only clears the postcode; the entry schema has no "overseas" field.
- **The consent text** comes from page config. The cloud must keep a `consent_texts` row for each
  `version` the iPads send.
- The mock game's **Never send ready** toggle cannot be reached while the kiosk's loading cover is
  up; open the mock game directly to switch it.
