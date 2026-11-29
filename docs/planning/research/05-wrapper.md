# 05 - Lead-gen web wrapper on the 3 bench iPads

Research slice for the iPad tennis game (ACTIVATIONS.md section 4). Status: recommendation, no code. Written 29 Nov 2026.

## Recommendation (summary)

1. **Build the wrapper as a `/kiosk` route in the Next.js app**, rendered as a static client shell (no per-request server rendering) so a service worker can precache it. The game loads in a **cross-origin iframe** on Neon Badger's origin (or on a dedicated `play.` subdomain we control if NB hands over build files; see section 1). Never put the game on the wrapper's own origin.
2. **Run it as a Home Screen web app (iPadOS 26 opens every Home Screen site as a web app by default)**, which gives true full screen with no Fullscreen API, no address bar, and no tabs. Lock it with **Guided Access** as the baseline. If Haier allows the iPads to be wiped, move up to **Apple Configurator supervision + Single App Mode on a full-screen web clip**, which survives reboots.
3. **Game hand-off over a versioned `postMessage` contract** (`game:ready`, `session:start`, `game:start`, `game:activity`, `game:over`, `game:error`) with strict origin and `event.source` checks on both sides, backed by timeouts and a hidden staff gesture.
4. **Full page reload after every game** (`location.reload()` from the thank-you screen). That frees the WebGL context and memory, clears all guest state, and lets queued shell updates apply. The shell comes from the SW cache, so the reload costs almost nothing.
5. **Entries go into an IndexedDB outbox** first, each with a client UUID used as the idempotency key. The outbox is flushed straight away, on `online`, on a 20-30 s timer, on page load and on `visibilitychange`. Server upsert is `ON CONFLICT (id) DO NOTHING`.
6. **Adults-only data capture.** The first screen asks "Are you 18 or over?". Under-18s play straight away and nothing about them is collected (only an anonymous counter event). Adults fill in five fields with a separate, unticked marketing opt-in.
7. **Per-device pairing** is done inside the web app, with a server-set long-lived cookie plus a localStorage copy. A 30 s heartbeat carries state and outbox depth, and its response can carry remote commands (`reload`, `pause`).

## 1. Embedding the game

**iframe on NB's origin (default).** Wrapper at `https://<ours>/kiosk`, game at `https://<nb-host>/haier-ao/`.

```html
<iframe id="game"
  src="https://<nb-host>/haier-ao/?embed=1&v=1&session=<uuid>"
  allow="autoplay; fullscreen; accelerometer 'none'; camera 'none'; microphone 'none'; geolocation 'none'"
  sandbox="allow-scripts allow-same-origin"
  referrerpolicy="strict-origin"
  style="position:fixed; inset:0; width:100%; height:100dvh; border:0">
</iframe>
```

- `sandbox="allow-scripts allow-same-origin"` is safe only because the game's origin differs from ours. Unity needs `allow-same-origin` for its IndexedDB data cache and for `fetch` of its own files. Leave out `allow-top-navigation*`, `allow-popups` and `allow-forms`, so the game cannot navigate the kiosk away, open Safari, or show a "visit haier.com.au" link that escapes. Leave out `allow-modals` so a stray Unity `alert()` cannot freeze the screen behind a dialog.
- Our CSP: `frame-src https://<nb-host>`. NB's CSP: `frame-ancestors https://<ours> https://<our-preview-domains>`, and no `X-Frame-Options: DENY`.
- Safari blocks third-party cookies and partitions iframe storage. The game must not depend on cookies, and anything it writes to IndexedDB or localStorage sits in a partition keyed to our top-level site. That is fine, but NB must not persist anything per guest.

**Hosting NB's build files on our own origin.** Only worth it if NB will hand over a static build (Unity WebGL `Build/` folder, or an HTML5 bundle). If they do, serve it from a **separate subdomain** (`play.<ours>`) rather than the wrapper's origin. That keeps the sandbox meaningful and still lets *our* service worker on that subdomain precache the build, which is the only route to a game that plays fully offline. Ask for it, but do not depend on it.

**Full screen.** The iPadOS Fullscreen API exists (prefixed and unprefixed since about Safari 16.4) but is flaky. There are reports of it exiting immediately, and of a mis-scaled viewport when a cross-origin iframe goes full screen. Avoid it completely: a Home Screen web app is already full screen. Use `viewport-fit=cover` and a `100dvh` fixed iframe, and set iPadOS 26 multitasking to **Full Screen Apps** (Settings > Multitasking & Gestures) so the windowing controls and resize handles do not appear.

**Audio unlock.** iOS Safari never lets Web Audio start without a user gesture, and a tap in the parent page does **not** reliably unlock an `AudioContext` inside a cross-origin iframe. So the game must show its own first tap screen (the appliance picker is ideal), call `audioContext.resume()` in that `touchend`, and only then send `game:start`. `allow="autoplay"` is harmless but cannot be relied on in WebKit.

**WebGL memory.** Unity WebGL on iOS/iPadOS has a well-documented failure mode. Safari's memory watchdog silently reloads the page when the WebContent process grows past an undocumented limit. WebKit bug 300782 (Oct 2025) describes endless reload loops on iPad. Bug 291677 covers reloads during WASM compile on iOS 18.4+, and bug 286297 covers "WebGL: context lost" on iPads. Mitigations:
- Reload the whole document after each game (recommendation 4). Merely swapping the iframe `src` leaves memory to the GC.
- Ask NB to cap `devicePixelRatio` at about 1.5 (the 11 inch iPad panel is 2360x1640), use a modest Unity `INITIAL_MEMORY` with growth enabled, use compressed textures (ASTC), use WebGL2 only if tested, and use Unity 2022.3 LTS or later (text rendering leak fixes).
- **Acceptance test:** 100 consecutive games on an actual bench iPad without a reload loop, before 5 Jan.
- If Safari kills the page, the wrapper reboots to the attract screen by design, because nothing is lost from memory: entries are already in the outbox.

**Orientation.** `screen.orientation.lock()` does not work in iPadOS Safari or web apps, and the manifest `orientation` is not reliably honoured. Lock it physically and in software. The bench mount fixes landscape, the Control Centre rotation lock is on, and Guided Access has "Motion" off. Show a "rotate" overlay as a guard if `matchMedia('(orientation: portrait)')` ever matches.

## 2. Game-over hand-off: postMessage contract draft (v1)

**Transport.** `window.postMessage(message, targetOrigin)`. The game posts to `window.parent` with `targetOrigin` set to the exact wrapper origin, taken from an allowlist NB configures: production, staging and Vercel preview. Never use `"*"`. The wrapper posts to `iframe.contentWindow` with `targetOrigin` set to the NB origin.

**Receiver checks (both sides).** `event.origin` is in the allowlist. `event.source` is the expected window (`iframe.contentWindow`, or `window.parent`). `data.proto === 'haier-ao'`, `data.v === 1`, and `data.sessionId` matches the current session. Drop anything else silently.

**Envelope.**
```json
{ "proto": "haier-ao", "v": 1, "type": "game:over", "sessionId": "6f1c...uuid", "ts": 1768200000000, "payload": { } }
```

| Direction | type | When | payload |
|---|---|---|---|
| game > wrapper | `game:ready` | Assets loaded, title screen interactive | `{ buildVersion, loadMs }` |
| wrapper > game | `session:start` | Reply to `game:ready` (and re-sent once after 2 s with no `game:start`) | `{ maxDurationSec: 300, locale: "en-AU", muted: false }`. The session id is also in the `?session=` query string as a fallback |
| game > wrapper | `game:start` | Guest taps to play (audio unlocked) | `{ appliance? }` |
| game > wrapper | `game:activity` | Throttled, at most once every 10 s while the guest is touching the screen | `{}` |
| game > wrapper | `game:over` | Match ends or the guest quits | `{ score: int, appliance: "fridge" \| "washer" \| ..., durationMs: int, outcome: "finished" \| "quit" \| "timeout", specialMovesUsed?: int }` |
| game > wrapper | `game:error` | Fatal load or runtime error | `{ code: "LOAD_FAILED" \| "WEBGL_CONTEXT_LOST" \| "OOM" \| "OTHER", message }` |
| wrapper > game | `session:end` | Wrapper is force-resetting (timeout or staff) | `{ reason }`. The game should stop audio, nothing more |

Rules for NB:
- No personal data is ever passed to the game. It gets only the opaque `sessionId`.
- `game:over` is sent exactly once per session. The wrapper ignores duplicates.
- The game must not navigate itself, open links or windows, or persist anything per guest.
- The game must cope with the document being reloaded at any moment.
- In Unity, implement through a `.jslib` plugin that calls `window.parent.postMessage`.
- We will supply a **mock game page** that emits this sequence, plus a test harness page that logs messages, so both sides can build in parallel.

**Wrapper timers (fallbacks).**
- No `game:ready` 25 s after the iframe is inserted: show "Game is warming up", retry once, then go to the offline screen.
- No `game:start` 90 s after `ready`: reset.
- No `game:activity` or `game:over` for 60 s: show a "Still playing?" overlay with a 10 s countdown, then reset.
- Hard cap at `maxDurationSec + 60`.

**Staff reset.** Five taps within 3 s in the **top-right** 80x80 px corner (top-left is near iPadOS window controls) opens a PIN pad. The PIN pad offers Reset, Reload, Show device info, and Flush outbox now. The corner layer sits above the iframe but is transparent and only 80 px. Make sure the game puts no UI there.

## 3. Offline resilience

- **Service worker** (Serwist for Next.js, or a ~100-line hand-written `sw.js`). Precache the `/kiosk` shell, JS/CSS chunks, fonts, attract video, the privacy and terms text, and the offline screens. The navigation route is cache-first with a background revalidate. Install updates with `skipWaiting` but only *activate them on the post-game reload*, never mid-guest. Freeze production deploys during session hours. A `/api/kiosk/config` response carries `minShellVersion` to force an update if needed.
- **Outbox.** IndexedDB store `outbox` holding `{ id (uuid = idempotency key), kind: "entry" | "events", body, createdAt, attempts }`. The flush loop:
  - runs immediately after enqueue, on `online`, every 20-30 s, on load and on `visibilitychange`
  - uses exponential backoff with a 2 min cap
  - deletes a record only on 2xx or 409
  - POSTs to `/api/kiosk/entries` with an `Idempotency-Key` header. The server does `INSERT ... ON CONFLICT (id) DO NOTHING`, and `entries.id` is a client-generated `crypto.randomUUID()`.

  Do not trust `navigator.onLine`. It reports true while the Wi-Fi is up and the 5G is down. Judge connectivity by fetch results. Background Sync is not available in Safari, so the timer is what runs the flush.
- **Storage durability.** Home Screen web apps have their own usage clock and are exempt from Safari's 7-day script-storage cap. Call `navigator.storage.persist()` anyway. Because the outbox drains within seconds when online, eviction risk is small. Show the outbox depth on the staff screen and the dashboard.
- **Can the game be cached?** Only if it is on a subdomain we control (precached by our SW), or NB ships a build that loads all assets up front and serves them with `Cache-Control: public, max-age=31536000, immutable` on content-hashed filenames, or uses Unity's data caching. Even then, *first* load needs the network. So do a warm load at bump-in, and require NB not to fetch anything at runtime (no remote config, analytics or fonts).
- **What the guest sees offline.**
  - Form still works: "Thanks, you're in!" is shown whatever the network state, because the entry is queued.
  - If the game is unreachable (an HTTP probe to NB's loader every 15 s, plus the `game:ready` timeout): the attract screen shows "Game back in a moment" and *still offers registration* only if there is a prize draw or entry incentive. Otherwise registration pauses, because an entry with no game is a disappointing experience.
  - Never show a Safari error page. The iframe is created only after a probe succeeds.
- **Bandwidth.** Three iPads reloading the game for every guest over 5G means build size matters. HTTP caching must work; check this with Safari Web Inspector at bump-in.

## 4. The form

**Flow.** Attract > "Play" > **"Are you 18 or over?" (two large buttons)**.
- **No:** straight to the game, with no data collected. Log an anonymous `minor_play` event.
- **Yes:** one screen with these fields:

| Field | Required | Input details |
|---|---|---|
| First name | Yes | `autocomplete="off"`, `autocapitalize="words"`, max 40 characters |
| Email | Yes | `type="email"`, `inputmode="email"`, `autocapitalize="off"`, `autocorrect="off"`, `spellcheck="false"`, `enterkeyhint="next"`, plus one-tap domain chips (@gmail.com, @outlook.com, @hotmail.com, @icloud.com, @bigpond.com) and a typo hint ("Did you mean gmail.com?") |
| Postcode | Optional | `inputmode="numeric"`, `pattern="\d{4}"`, plus an "I'm visiting from overseas" chip, because the AO draws international visitors |
| Appliance interest | Optional | Single-select chips: Fridge, Laundry, Dishwasher, Cooking, Air con, Just here to play |
| Entry terms | Required only if there is a prize | Checkbox |
| Marketing opt-in | Optional | **Unticked** checkbox: "Yes, Haier Australia can email me news and offers. Unsubscribe anytime." |

Mobile is not collected, as part of data minimisation. If Haier insists on SMS, that needs its own separate opt-in.

**Validation.**
- Validate inline on blur, with a summary on submit.
- Errors appear in an `aria-live="polite"` region and are linked to the field with `aria-describedby`.
- The server re-validates and normalises (lowercase and trim the email). No MX lookups, because the form must work offline.

**iPad keyboard UX.**
- Inputs use ≥16 px font, otherwise Safari zooms on focus.
- In landscape the keyboard covers about half the screen. Keep fields in the top 45 % of the layout, and use `visualViewport` resize events to keep the focused field and the Next button visible.
- Turn off **Settings > General > Keyboard > Predictive, Auto-Correction, and Safari AutoFill**, and keep no "My Card" contact on the device. Otherwise QuickType can suggest one guest's name or email to the next guest. This is a real privacy leak on shared iPads, and `autocomplete="off"` alone is not reliable in Safari.

**Accessibility and touch.**
- Targets are at least 64 px, well above Apple's 44 pt.
- Labels are visible (not placeholders), contrast is 4.5:1, and the layout reflows with no horizontal scroll.
- The idle timeout warns with "Need more time?" before resetting (WCAG 2.2.1).
- The form works with VoiceOver.
- Physical note: the bench height should suit a seated or wheelchair user on at least one iPad.

**Collection notice (APP 5) slot.** A short notice sits directly above the submit button and must cover:
- who is collecting: Haier Australia as the APP entity, with Rootech and NB as service providers
- why: entry and, only if opted in, marketing
- what happens if the guest does not provide it: they can still play
- who it is disclosed to: agencies and hosting providers, plus any overseas disclosure (host Supabase and Vercel functions in Sydney so there is none)
- that the privacy policy explains access, correction and complaints.

It is a layered notice: short text, then a **"Privacy & terms" button that opens an in-wrapper modal** with the full text, bundled and precached, with no external links. The modal also shows a **QR code** of the public privacy policy URL for guests to read on their own phone. Store the consent text version hash, timestamp and device id with each entry, as Spam Act evidence of consent.

**Spam Act (high level).**
- Express consent only: a separate, unticked, unbundled box that is not a condition of entry.
- Name Haier as the sender.
- Every message needs a working unsubscribe.
- The burden of proving consent is on the sender.

**Children.**
- The OAIC's Children's Online Privacy Code (exposure draft March 2026, due to be registered by 10 Dec 2026, commencement uncertain) points toward:
  - no valid consent from under-15s without a parent
  - tight limits on direct marketing to under-18s
  - high-privacy defaults.
- Whether a booth kiosk page is a covered "designated internet service" is a legal question for Haier or Taboo. The "under-18s play with no data collected" design sidesteps it.
- The self-declared age gate is honest-effort. Record only the answer, never a date of birth.
- If there is a prize, the competition terms (and any permits needed by states such as SA/ACT) are Haier's to settle.

## 5. Kiosk lock-down on iPad

| Option | Survives reboot | Needs | Verdict |
|---|---|---|---|
| Guided Access on the Home Screen web app | **No**. Staff must relaunch and triple-click | Nothing | **Baseline**. Works on Haier-owned iPads unchanged |
| Single App Mode (Apple Configurator, supervised) on a full-screen web clip | Yes, relaunches the app lock | A Mac, **erasing the iPad** to supervise, and Haier's consent | **Preferred if Haier agrees** |
| MDM App Lock (Jamf, Mosyle, Haier's own MDM) | Yes | Enrolment, or Haier IT pushing a profile | Ask Haier whether the iPads are already managed |
| Autonomous Single App Mode | n/a | A native app that calls the API | Not applicable to a web app |

Community reports say web-clip Single App Mode works best with a single web clip payload, launched once before the lock is applied. Test early.

**Guided Access setup.**
- Passcode set, and Face ID or Touch ID exit off.
- Hardware buttons off, Motion off, Keyboards on.
- Guided Access Display Auto-Lock set to Never.
- System Auto-Lock set to Never.
- Low Power Mode off.
- Notifications and Focus: Do Not Disturb always on.
- Software updates off.
- Signed out of the Apple ID, or no iCloud sync.

**CSS and JS in the wrapper.**
- `html, body { overscroll-behavior: none; touch-action: manipulation; -webkit-user-select: none; -webkit-touch-callout: none; }` (re-enable selection inside inputs).
- `preventDefault` on `gesturestart` stops pinch.
- There is no swipe-back gesture in a standalone web app with no history. Use `history.replaceState` only, never `pushState`.
- Pull-to-refresh does not exist in standalone mode.
- NB must apply the same rules inside the iframe, because parent CSS does not reach it.

**After a crash or reboot.**
- Safari WebContent crash: the page reloads, the SW serves the shell, and the attract screen appears. The outbox survives.
- iPad reboot: Single App Mode relaunches automatically. Under Guided Access, the heartbeat goes stale on the dashboard and staff relaunch.
- Daily checklist: open-of-day reboot, relaunch, Guided Access on, test game.

**Power.** HARDWARE.md has no outlet or charger listed for the bench iPads. Three iPads running WebGL all day need permanent power. Flag this to Taboo.

## 6. Per-device identity and analytics

**Pairing.**
- On first launch of the web app, an unpaired device shows "Pair this kiosk".
- Staff enter a 6-digit one-time code generated in the admin dashboard and pick bench-1, bench-2 or bench-3.
- The server returns a device token, set as a `Secure; HttpOnly; SameSite=Strict` cookie with a 1-year expiry. Server-set first-party cookies are not capped by ITP. The device id is also copied into localStorage for the UI.

Pairing happens *inside* the standalone app, because Home Screen web apps have storage separate from Safari. A setup URL opened in Safari would store its token in the wrong place.

**Events.** These go through the same outbox (`kind: "events"`), batched, carrying ids and counts only, no PII.
- `kiosk_boot`
- `attract_shown`
- `age_gate` {adult: bool}
- `form_started`
- `form_submitted`
- `form_abandoned` {lastField}
- `game_load_started`
- `game_ready` {loadMs}
- `game_started`
- `game_over` {score, appliance, durationMs, outcome}
- `game_abandoned` {reason}
- `game_error` {code}
- `session_reset` {reason: completed | idle | staff | error}
- `outbox_flushed` {count}

**Heartbeat.** Sent every 30 s while the page is visible, to `POST /api/kiosk/heartbeat`:
```
{ deviceId, shellVersion, state: attract|form|loading|playing|thanks|offline, outboxDepth, lastGameAt, gameReachable, uptimeSec }
```
- The response can return `{ command: "reload" | "pause" | "resume", message? }` for remote control from the admin dashboard.
- The dashboard flags a device as stale after 90 s.

## 7. Attract screen and reset

- **Attract screen:** a muted, looping `<video playsinline muted autoplay loop>`, which autoplays fine on iOS, with a big "Tap to play" button. Also show a small status dot that staff can read: game reachable, outbox empty.
- **Idle reset:**
  - Form: 45 s of no input brings up a "Need more time?" overlay with a 10 s countdown, then reset.
  - Game: the timers in section 2.
  - Thank-you screen: 8 s, then reset.
- **Reset is always `location.reload()` to `/kiosk`.**
- Form state lives only in React memory. Never put PII in localStorage, sessionStorage, the URL or the analytics payload.
- The only PII on the device is the outbox record, deleted once the server acknowledges it.
- The game only ever holds the opaque `sessionId`.

## Alternatives rejected and why

- **Game in a plain Safari tab, or the game page with our form injected:** the address bar, tabs and swipe gestures let guests escape. We cannot inject into NB's origin anyway.
- **Same-origin game (copying the build into the wrapper's origin):** `allow-scripts allow-same-origin` on a same-origin frame cancels the sandbox, and a game bug could read the outbox. Use a subdomain instead.
- **Fullscreen API on the iframe:** unreliable on iPadOS 18 and 26 and unnecessary in a standalone web app.
- **Native iOS wrapper app (WKWebView), or a paid kiosk browser such as Kiosk Pro:** better lock-down, but it needs signing and installation on Haier-owned devices, and adds App Store or ad-hoc distribution risk in 6 weeks. Keep a kiosk browser app as Plan B if Guided Access proves unworkable at bump-in.
- **localStorage outbox:** synchronous, small quota, string-only. IndexedDB is the right store.
- **Relying on Background Sync, or on `navigator.onLine`:** the first is unsupported in Safari and the second is misleading behind a router.
- **Collecting both email and mobile, or a date of birth:** more friction and more risk for little gain. It conflicts with data minimisation and with the children's code direction.
- **Swapping only the iframe `src` between guests:** this does not reliably release WebGL memory.

## Risks

1. **NB build behaviour is unknown.** That covers whether it is Unity or Phaser, its size, its memory use, and whether it will implement the contract. *Mitigation:* send the contract and the mock harness this week, and set acceptance tests (100-game soak, offline-after-load, cold-load time on 5G).
2. **Safari memory watchdog reload loops** on iPadOS 18 and 26 with Unity. *Mitigation:* reload per game, cap DPR and memory, soak-test on the actual Haier iPad model.
3. **5G outage:** the form still works but the game does not. Asking Taboo about the venue line fallback is critical for this activation too.
4. **Haier iPads can't be wiped or supervised**, so Guided Access must be re-armed by hand after any reboot. *Mitigation:* stale-heartbeat alerts and a staff checklist.
5. **Shared-device leaks.** QuickType or AutoFill could suggest a previous guest's details. *Mitigation:* device settings checklist and a test.
6. **Consent wording arrives late** from Taboo or Haier. *Mitigation:* ship a consent slot driven by `/api/kiosk/config`, store the version hash, and get it approved by about 5 Jan.
7. **A deploy mid-event breaks the kiosks.** *Mitigation:* SW updates activate only on reload, plus a deploy freeze and a `minShellVersion` gate.
8. **Bench power is not in the power plan.**

## Things to agree with Neon Badger

1. The hosting URL(s) for production and staging, `frame-ancestors` allowing our origins, and no `X-Frame-Options`.
2. Implementing the postMessage contract v1 above: `game:ready` / `game:start` / `game:activity` / `game:over` / `game:error`, and handling `session:start` / `session:end`, with origin allowlists.
3. Engine and version, build size, and a cold-load time target over 5G (for example under 8 s). Content-hashed files with `immutable` caching. No runtime third-party requests.
4. Whether they can supply a static build for us to host on `play.<ours>`, which enables fully offline play.
5. Memory budget: DPR cap, ASTC textures, `INITIAL_MEMORY`. Pass a 100-consecutive-games soak on the bench iPad model.
6. An in-game first-tap screen that unlocks audio. No links, popups or alerts, no per-guest persistence, and no PII.
7. Max game length (to set `maxDurationSec`), the appliance enum values, and the score range.
8. Keep the top-right 80 px corner free of UI (staff gesture), and apply the touch and zoom CSS inside the game.
9. Behaviour on WebGL context loss: post `game:error` and do not self-reload.
10. Test dates: contract working with the mock by about 15 Dec, the real build on the bench iPads by about 5 Jan.

## Sources

- [iOS 26 / iPadOS 26: Home Screen sites open as web apps (heise)](https://heise.de/-10749652), [WebKit WWDC25 notes](https://webkit.org/?p=16993)
- [Apple forums: Fullscreen API on non-video elements](https://developer.apple.com/forums/thread/133248), [WebKit bug 240312 (iframe fullscreen viewport on iPad)](https://bugs.webkit.org/show_bug.cgi?id=240312), [Fullscreen unreliable on iPadOS 18](https://developer.apple.com/forums/thread/766736)
- [WebKit bug 300782 (WebGL reload loop)](https://bugs.webkit.org/show_bug.cgi?id=300782), [WebKit bug 291677](https://bugs.webkit.org/show_bug.cgi?id=291677), [WebKit bug 286297](https://bugs.webkit.org/show_bug.cgi?id=286297), [Unity: WebGL crashes on iOS 18](https://discussions.unity.com/t/webgl-random-crashes-on-ios-18-works-fine-on-ios-18/1627624), [Unity: memory increment crash on iOS](https://discussions.unity.com/t/webgl-memory-increment-issue-and-crash-on-ios/894771)
- [Chrome: Web Audio autoplay and games](https://developer.chrome.com/blog/web-audio-autoplay?hl=en), [Unity: AudioContext resume on WebKit](https://discussions.unity.com/t/unable-to-resume-audiocontext-on-webkit-browsers-with-unity-webgl/1504200)
- [WebKit storage policy](https://webkit.org/?p=14403), [WebKit bug 237350 (Home Screen app cookies)](https://bugs.webkit.org/show_bug.cgi?id=237350)
- [Hexnode: Single App Mode vs ASAM vs Guided Access](https://www.hexnode.com/blogs/single-app-mode-vs-autonomous-single-app-mode-vs-guided-access-mode-vs-automatic-assessment-configuration/), [Jamf: web clip in Single App Mode](https://community.jamf.com/general-discussions-2/configuring-single-app-mode-for-web-clips-in-jamf-pro-58443)
- [OAIC Children's Online Privacy Code](https://www.oaic.gov.au/privacy/privacy-registers/privacy-codes/childrens-online-privacy-code), [Baker McKenzie summary of the exposure draft](https://www.bakermckenzie.com/en/insight/publications/2026/05/australia-childrens-online-privacy-code-exposure-draft)
- [ACMA: Avoid sending spam](https://www.acma.gov.au/avoid-sending-spam), [DLA Piper on ACMA e-marketing expectations](https://privacymatters.dlapiper.com/2024/08/australias-e-marketing-expectations-when-customers-dont-give-a-spam/)
