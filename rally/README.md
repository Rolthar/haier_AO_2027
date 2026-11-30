# Rally station

The Rally station server for the Haier Performance Lab: the generic station server
(`@haier/station-server`, `createStation({ station: "rally" })`) with Rally's settings, packaged as a Windows service for the
mini PC. Unity, on the same PC, polls the station's local game API; the docent drives it from
the ambassador iPad page.

| Folder | What |
|---|---|
| `src/` | `app.ts`, `serve.ts` and `main.ts` (start the generic server for Rally; `main.ts` is the packaged entry), `demo.ts` (the same plus the mock game), and `rules.ts` (a TypeScript copy of the Unity step and difficulty rules) |
| `mock/` | a mock Unity game (Node) that uses the game API and plays simulated rallies |
| `scripts/package.ts` | the esbuild package for Windows |
| `service/rally-station.xml` | the WinSW service config |
| `test/` | Vitest tests; `test/vectors/rules.json` is shared with the C# tests |
| `unity/` | C# for Neon Badger's Unity project, see [`unity/README.md`](unity/README.md) |
| `ops/windows/` | kiosk hardening, the Unity watchdog and the runbook, see [`ops/windows/README.md`](ops/windows/README.md) |

## Demo on Linux or a Mac (no Unity)

```sh
pnpm install
pnpm --filter @haier/rally demo        # builds the iPad page, starts the station and a mock game
```

Open <http://localhost:8080/> (the ambassador page), enter a name and press Play. The mock game
picks the session up, plays a simulated rally (the player tires after 20 to 40 s) and posts the
result; the page shows the rank and the leaderboard. Settings are at `/#/settings`.

To run the mock game on its own, against a station already running:

```sh
pnpm --filter @haier/rally start                        # terminal 1
pnpm --filter @haier/rally mock-unity --speed 4         # terminal 2: c = crash, q = quit
```

`--pending data/pending.json` keeps unsaved results in a file, like Unity does.

The game API (`gameApiPaths` in `@haier/shared`: `GET /game/session`, `POST .../start`,
`POST .../result`) is served by the generic station server; the Rally package is only its
settings, the UI location and the Windows packaging.

## Settings

`RALLY_DEFAULTS` in `station/server/src/defaults.ts` (stored as settings version 1 on first run). Every number is live-editable on the iPad settings page:

| Setting | Default | |
|---|---|---|
| `startRequiredHz` | 2.5 | required steps per second at the start |
| `rampHzPerS` | 0.125 | rise per second: 5 at 20 s, 7.5 at 40 s |
| `staminaMs` | 1500 | time allowed under the required rate |
| `maxDurationMs` | 90 000 | hard cap |
| `panelLockoutMs` | 60 | same-panel bounce lockout |
| `minStepGapMs` | 75 | steps closer than this do not count (hand drumming) |
| `rateWindowMs` | 2000 | sliding window for the step rate |
| `countdownMs`, `resultMs`, `leaderboardMs` | 3000, 6000, 10 000 | screen times |

## Package for the mini PC

```sh
pnpm --filter @haier/rally package                     # or: ... package --node-exe /path/node.exe
```

This writes `rally/dist/rally-station/`: `server.mjs` (the whole server in one file, about 3 MB),
`ui/`, `node_modules/better-sqlite3` (its only native module, with the prebuilt Windows x64
binary), `rally-station.xml` and `VERSION`. Add `node.exe` (Node.js 22+, Windows x64 zip) and
WinSW v2.12.0 as `rally-station.exe`
([WinSW-x64.exe](https://github.com/winsw/winsw/releases/tag/v2.12.0)); neither is committed.
Install it as in [`ops/windows/README.md`](ops/windows/README.md).

The server reads `PORT`, `HOST`, `DATA_DIR`, `CLOUD_URL`, `DEVICE_TOKEN`, `LOG_LEVEL` and
`RALLY_UI_DIR` from the environment.

## Tests

```sh
pnpm --filter @haier/rally test
cd rally/unity/Tests/Rootech.Rally.Tests && dotnet test     # the C#, with the .NET 8 SDK
```

- `rules.test.ts`: step counting and difficulty, against `test/vectors/rules.json`.
- `mock-unity.test.ts`: the mock game against a fake game API: a full game, a result retried
  on 5xx until 200, a 409 on start, an abort mid-rally (the session leaves the poll), results
  dropped on 409, 404 and 400 (never retried), the same session played again after a crash, a
  result kept through a station outage and a Unity restart, and backoff while the station is down.
- `station.test.ts`: the real station server with an ambassador on `/ws`: a full game, a result
  retried across a station restart, a Unity crash followed by the docent's abort and Replay, a
  restart mid-game (the same session played again, the iPad showing it playing), an abort
  mid-rally, and a saved result sent after Unity restarts.
