# Haier Performance Lab, Australian Open 2027

Software for the Haier Performance Lab booth: two game stations (Precision, which guests see as "Heat Zone", and Rally), the photo moment that emails each guest a download link to their photo, the bench iPad wrapper that hosts the PlayCanvas tennis game, and the cloud app with admin and data export. Only the photo moment sends or stores guest information in the cloud, and the game stations never talk to the cloud: each keeps its leaderboard and play counts on its own machine.

The plan is in [docs/PLAN.md](docs/PLAN.md). The architecture diagrams in [docs/ARCHITECTURE.pdf](docs/ARCHITECTURE.pdf) predate the switch from SMS to email (30 November 2026) and the 2 December 2026 changes that left the photo moment as the only activation collecting guest data and cut the game stations off from the cloud, so they still show SMS delivery, a tennis lead form with entries and a heartbeat from the game stations; where they differ, PLAN.md is current. The guest experience is in [docs/ACTIVATIONS.md](docs/ACTIVATIONS.md) and the hardware in [docs/HARDWARE.md](docs/HARDWARE.md).

## Folders

| Folder | What it is |
|---|---|
| `shared/` | `@haier/shared`: zod schemas for the device API (Photo Pi only), station WebSocket and tennis `postMessage` contracts, plus display name, email and ranking helpers. JSON Schema export and sample messages for Python and C# |
| `station/server/` | `@haier/station-server`: Fastify, WebSocket and SQLite station server for Precision and Rally. Local only: it never calls the cloud |
| `station/ui/` | `@haier/station-ui`: React ambassador page, leaderboard and settings page |
| `precision/` | `@haier/precision`: Precision station (guest-facing name: "Heat Zone") config, button reader, Plasma link and TV page. `precision/firmware/` is the MicroPython LED firmware |
| `rally/` | `@haier/rally`: Rally station config and Windows service files. `rally/unity/` is the C# client for Unity |
| `photo/` | Photo station service in Python (uv). `photo/web/` is `@haier/photo-web`, the photo iPad page in React (it also works on a phone). Building a Photo Pi from a blank SD card: [docs/PHOTO_PI_SETUP.md](docs/PHOTO_PI_SETUP.md) |
| `tennis-wrapper/` | `@haier/tennis-wrapper`: the bench iPad kiosk page that hosts Neon Badger's PlayCanvas tennis game and resets for the next guest. It collects no data |
| `cloud/` | `@haier/cloud`: Next.js 16 app (device API, photo download page, `/play` tennis wrapper, admin, cron). `cloud/migrations/` holds the database migrations (Neon Postgres) |
| `docs/` | Plan, activations, hardware, the Photo Pi setup guide and planning notes |

## What is running (7 December 2026)

- **Cloud:** live at https://haier-ao-2027.vercel.app. Details and the admin sign-in are in [cloud/README.md](cloud/README.md) under "The live deployment".
- **Photo Pi:** built and running on the bench, with the real camera, starting by itself at power-on. It is connected to the cloud and has uploaded a test photo. The camera's focus and brightness can be locked and unlocked from the page's Status tab; it has not been locked under the booth lights yet. A photo light (the "flash") is switched from the Pi for each photo and has an on/off button on the Take photo screen; the software is done, the light itself is not wired yet. See [docs/PHOTO_PI_SETUP.md](docs/PHOTO_PI_SETUP.md).
- **Precision and Rally stations:** not built yet.

## Set up

You need Node 22 or 24 (`.nvmrc` says 24) and pnpm 10 (`corepack enable` picks up the pinned version).

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
```

The photo service uses [uv](https://docs.astral.sh/uv/): `cd photo && uv sync && uv run pytest`.

## Shared contracts

Import from `@haier/shared` or a subpath such as `@haier/shared/station-protocol`. The package ships TypeScript source, so consumers build it with their bundler (Next.js needs `transpilePackages: ["@haier/shared"]`).

After changing a schema, regenerate the JSON Schema files and commit them:

```sh
pnpm --filter @haier/shared export-json-schema
```

A test fails if `shared/json-schema/` is out of date. `shared/fixtures/` holds a valid sample of every message; Python and C# tests should parse the same files. CI also validates the fixtures against the JSON Schema from Python:

```sh
uv run --no-project --with jsonschema --with regex python shared/scripts/validate_fixtures.py
```

The JSON Schema files allow unknown properties, so receivers keep working when a new optional field is added. Patterns use ECMA-262 syntax such as `\p{L}`: in Python, validate them with the `regex` module (pydantic's default engine handles them).
