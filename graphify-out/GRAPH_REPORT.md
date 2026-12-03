# Graph Report - haier_AO_2027  (2026-12-04)

## Corpus Check
- 405 files · ~195,335 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 4008 nodes · 7559 edges · 227 communities (211 shown, 16 thin omitted)
- Extraction: 95% EXTRACTED · 5% INFERRED · 0% AMBIGUOUS · INFERRED: 342 edges (avg confidence: 0.64)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `64a2d9e4`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- CloudClient
- Renderer
- mock-unity.ts
- photos.ts
- Database
- Settings
- errors.ts
- app.py
- properties
- cloud/test/helpers.ts
- ui/src/index.ts
- enum
- shoot.py
- StationCore
- devDependencies
- FakeCloud
- enum
- accounts.ts
- dependencies
- compilerOptions
- email_address.py
- dependencies
- RulesTests
- properties
- shared/src/index.ts
- test_api.py
- properties
- properties
- AppContext
- server/src/index.ts
- station-protocol.ts
- PhotoFiles
- rally/package.json
- api.ts
- Hub
- tennis-contract.ts
- properties
- exports
- ui/package.json
- crypto.ts
- roles.ts
- game.test.ts
- biome.json
- download.ts
- FramePump
- actions.ts
- ShootFlow
- web/package.json
- tennis-wrapper/src/config.ts
- local.ts
- StationPollerTests
- FakeStation
- test_schema.py
- button.ts
- Rally: Rootech code for the Unity project
- enum
- session.ts
- precision/src/app.ts
- StationPoller
- game.ts
- TennisKiosk.tsx
- wait_for
- PrecisionGame
- game.abort.json
- game.play.json
- player.set.json
- client/pong.json
- server/pong.json
- devices.ts
- game-routes.ts
- settings.set.json
- compilerOptions
- cloud/test/email.test.ts
- Software plan
- heartbeat-response.json
- dependencies
- StationPollerBehaviour
- FakeCamera
- enum
- include
- properties
- context.ts
- 02 - Precision Game software (Pi 5 + Plasma 2350)
- StationJson
- station.test.ts
- include
- rally/src/index.ts
- enum
- game.replay.json
- client/ping.json
- server/ping.json
- devDependencies
- calibration.py
- event
- required
- StationConnection
- services.ts
- package.json
- Hardware
- DancePadInput
- GameApi.cs
- 20261130000000_init.sql
- photos/page.tsx
- exports.ts
- Recommendation
- web/tsconfig.json
- photo-complete-request.json
- properties
- kiosk.test.tsx
- queries.ts
- email.ts
- Activations
- 1. Keep / simplify / cut / defer
- Recommendation
- 05 - Lead-gen web wrapper on the 3 bench iPads
- FlakyClient
- ui/tsconfig.json
- HaierBridge
- users/page.tsx
- Recommendation
- PendingResultStore
- test_imaging.py
- test_queue.py
- start-response.json
- session-query.json
- display-name.ts
- ranking.ts
- mfa-form.tsx
- 1. Per activation
- test_backoff.py
- package.ts
- include
- game-messages.ts
- harness.ts
- scripts
- @haier/cloud
- proxy.ts
- required
- include
- @haier/tennis-wrapper
- Rootech.Rally.Tests.csproj
- fake_cloud.py
- properties
- server/tsconfig.json
- Events
- StationEvent
- Panel B: privacy, marketing and consumer compliance review
- properties
- properties
- enum
- required
- properties
- enum
- items
- HARDWARE.md
- Panel review D: application security and data architecture
- MockButton
- watchdog.ps1
- photo-command-response.json
- 20261204000000_email_delivery.sql
- Photo station
- Precision Pi: provisioning, deploys and runbook
- enum
- photo-status-response.json
- required
- 20261202000000_admin_auth.sql
- next.config.ts
- required
- enum
- properties
- enum
- validate_fixtures.py
- 20261201000000_review_fixes.sql
- cloud/package.json
- TestClock
- vercel.json
- 2. Rally
- 3. Photo moment
- 4. iPad tennis game
- Shared foundations
- Precision LED firmware (Plasma 2350, MicroPython)
- station
- 20261205000000_no_tennis_data.sql
- (site)/layout.tsx
- photo-command-request.json
- type
- photo-register-request.json
- bytes
- capturedAt
- consentVersion
- email
- frameVersion
- type
- updatedAt
- client-message.json
- server-message.json
- tennis-message.json
- opengraph-image.tsx
- adultConfirmed
- linkToken
- type
- CLAUDE.md
- 20261203000000_auth_rate_limits.sql
- 20261206000000_no_station_devices.sql
- @haier/tennis-wrapper
- kysely
- qrcode
- @vercel/blob
- provision.sh
- photo-station

## God Nodes (most connected - your core abstractions)
1. `Database` - 74 edges
2. `getAppContext()` - 54 edges
3. `AppContext` - 50 edges
4. `StationCore` - 46 edges
5. `PhotoFiles` - 43 edges
6. `FakeCloud` - 40 edges
7. `CloudClient` - 37 edges
8. `ShootFlow` - 35 edges
9. `Settings` - 31 edges
10. `StationPoller` - 31 edges

## Surprising Connections (you probably didn't know these)
- `parentOrigin()` --indirect_call--> `origin()`  [INFERRED]
  tennis-wrapper/mock-game/haier-bridge.mjs → cloud/src/proxy.ts
- `posted()` --indirect_call--> `origin()`  [INFERRED]
  tennis-wrapper/test/bridge.test.ts → cloud/src/proxy.ts
- `createBrowserServices()` --indirect_call--> `newUuid()`  [INFERRED]
  tennis-wrapper/src/services.ts → shared/src/common.ts
- `setup()` --indirect_call--> `newUuid()`  [INFERRED]
  tennis-wrapper/test/kiosk.test.tsx → shared/src/common.ts
- `fixPhotoEmail()` --calls--> `parseEmail()`  [EXTRACTED]
  cloud/src/app/(site)/admin/actions.ts → shared/src/email.ts

## Import Cycles
- None detected.

## Communities (227 total, 16 thin omitted)

### Community 0 - "CloudClient"
Cohesion: 0.06
Nodes (49): CloudClient, CloudError, Connectivity, Any, BaseModel, Exception, HeartbeatResponse, PhotoRegisterRequest (+41 more)

### Community 1 - "Renderer"
Cohesion: 0.05
Nodes (36): cap_scale(), current_ma(), light_index(), LineReader, LoopStats, parse_command(), Pure logic for the Precision LED firmware: command parsing, motion, the current, Microseconds for the light to move one LED (1e9 / (mm/s * LEDs per m)), at least (+28 more)

### Community 2 - "mock-unity.ts"
Cohesion: 0.06
Nodes (33): create(), log(), mock, speed, { values }, DEFAULT_BACKOFF_MS, MockPhase, MockUnity (+25 more)

### Community 3 - "photos.ts"
Cohesion: 0.06
Nodes (55): GET(), photoExpiry(), hashToken(), newLinkToken(), downloadUrl(), applyPhotoCommand(), CommandActor, CommandResult (+47 more)

### Community 4 - "Database"
Cohesion: 0.06
Nodes (17): Connection, Database, Any, Path, Row, Call only after web.jpg is durably on disk. Only adults give an address, so ever, The guest pressed Send: queue the photo for upload. False unless it was held., Changes the address on the Pi only if no register call can have reached the clou (+9 more)

### Community 5 - "Settings"
Cohesion: 0.07
Nodes (27): ABC, BaseSettings, create_app(), FastAPI, Camera, Any, Image, Rotates in software. libcamera can only flip, so a portrait mount needs this. (+19 more)

### Community 6 - "errors.ts"
Cohesion: 0.11
Nodes (36): GET(), GET(), POST(), POST(), POST(), PUT(), POST(), uploadSigningSecret() (+28 more)

### Community 7 - "app.py"
Cohesion: 0.09
Nodes (24): EmailBody, FinishBody, BaseModel, The FastAPI app: the iPad API, live preview, status and the built iPad page., Everything the process owns, wired together., StartBody, Station, CloudSync (+16 more)

### Community 8 - "properties"
Cohesion: 0.04
Nodes (48): appVersion, cameraOk, kind, lastCaptureAt, oldestPendingAgeS, queueDepth, sentAt, uptimeS (+40 more)

### Community 9 - "cloud/test/helpers.ts"
Cohesion: 0.12
Nodes (31): sql, { values }, GET(), sha256Hex(), ConsentTextSeed, DEV_CONSENT_TEXTS, insertConsentTexts(), completePhoto() (+23 more)

### Community 10 - "ui/src/index.ts"
Cohesion: 0.10
Nodes (31): Display(), Result(), useGameState(), useStageScale(), root, StationId, AmbassadorPage(), ConnectionBanner() (+23 more)

### Community 11 - "enum"
Cohesion: 0.04
Nodes (47): upload, enum, type, type, bounced, deleted, delivered, delivery (+39 more)

### Community 12 - "shoot.py"
Cohesion: 0.07
Nodes (33): cpu_temp_c(), disk_free_mb(), HeartbeatResponse, Heartbeat every 60 s, and the email status of the last hour's photos, on one thr, _definite(), Fix email and Resend. The cloud is the only writer of messages, so the Pi relays, The cloud answered and refused for good, so this intent is finished., NewPhoto (+25 more)

### Community 13 - "StationCore"
Cohesion: 0.10
Nodes (17): todayKey(), LastResult, Player, Session, StationSnapshotMessageSchema, StationState, CommandError, CommandResult (+9 more)

### Community 14 - "devDependencies"
Cohesion: 0.05
Nodes (45): jsdom, @playwright/test, dependencies, @haier/shared, devDependencies, jsdom, @playwright/test, react (+37 more)

### Community 15 - "FakeCloud"
Cohesion: 0.12
Nodes (43): Outcome, FakeCloud, The next `times` calls to `route` (register, put, complete, command, status,, drain(), MonkeyPatch, Path, Station, queue_photo() (+35 more)

### Community 16 - "enum"
Cohesion: 0.04
Nodes (44): enum, type, type, bounced, deleted, delivered, delivery, emailMasked (+36 more)

### Community 17 - "accounts.ts"
Cohesion: 0.09
Nodes (27): { port }, server, sql, sql, authUserId(), checkPassword(), createAdminAccount(), resetAdminTwoFactor() (+19 more)

### Community 18 - "dependencies"
Cohesion: 0.05
Nodes (43): dependencies, fastify, @fastify/static, @haier/shared, @haier/station-server, @haier/station-ui, pino, react (+35 more)

### Community 19 - "compilerOptions"
Cohesion: 0.05
Nodes (41): compilerOptions, allowImportingTsExtensions, allowJs, erasableSyntaxOnly, esModuleInterop, forceConsistentCasingInFileNames, incremental, isolatedModules (+33 more)

### Community 20 - "email_address.py"
Cohesion: 0.08
Nodes (36): edit_distance(), EmailError, EmailOk, is_email(), js_length(), mask_email(), parse_email(), Email address checks. Mirrors shared/src/email.ts exactly; both are tested again (+28 more)

### Community 21 - "dependencies"
Cohesion: 0.05
Nodes (39): better-sqlite3, @fastify/websocket, dependencies, better-sqlite3, fastify, @fastify/static, @fastify/websocket, @haier/shared (+31 more)

### Community 22 - "RulesTests"
Cohesion: 0.08
Nodes (18): Dictionary, JObject, JToken, Queue, double, RallyDifficulty, RallyEnd, RallyTick (+10 more)

### Community 23 - "properties"
Cohesion: 0.05
Nodes (38): allOf, type, pattern, type, properties, required, type, displayName (+30 more)

### Community 24 - "shared/src/index.ts"
Cohesion: 0.09
Nodes (18): newUuid(), StationSettings, StationSettingsSchema, StationCoreOptions, ResultOutcome, ResultRow, SessionRow, Store (+10 more)

### Community 25 - "test_api.py"
Cohesion: 0.13
Nodes (31): finish(), Runs the iPad flow up to the details screen and returns the session snapshot., Send: the address, its read-back confirmed, and the consent tick., shoot_and_use(), fix(), Station, The iPad API end to end with the fake camera and the fake cloud., Register attempts that never connected can't have reached the cloud, so the doce (+23 more)

### Community 26 - "properties"
Cohesion: 0.05
Nodes (37): ambassador, build, protocol, role, maxLength, minLength, type, pattern (+29 more)

### Community 27 - "properties"
Cohesion: 0.06
Nodes (37): allOf, type, anyOf, pattern, type, properties, required, type (+29 more)

### Community 28 - "AppContext"
Cohesion: 0.12
Nodes (34): AppContext, assertHttpUrl(), buildOpsEmail(), buildPhotoEmail(), escapeHtml(), formatExpiryDate(), PhotoEmail, PhotoEmailInput (+26 more)

### Community 29 - "server/src/index.ts"
Cohesion: 0.13
Nodes (20): createRallyStation(), findUiDir(), RallyOptions, serveRally(), silentLog, RallySettings, createLogger(), loadConfig() (+12 more)

### Community 30 - "station-protocol.ts"
Cohesion: 0.07
Nodes (32): ConsentVersionSchema, DisplayNameSchema, IsoDateTime, IsoDateTimeSchema, StationIdSchema, Uuid, ClientMessageOf, ClientMessageType (+24 more)

### Community 31 - "PhotoFiles"
Cohesion: 0.10
Nodes (19): dtime, Path, last_close_of_day(), datetime, Deletes personal data from the Pi (docs/PLAN.md, "Age, consent and data policy"), The most recent close-of-day time at or before `now`, in the booth's time zone., Returns (photos purged, originals deleted)., durable_write() (+11 more)

### Community 32 - "rally/package.json"
Cohesion: 0.06
Nodes (34): esbuild, dependencies, @haier/shared, @haier/station-server, @haier/station-ui, pino, zod, devDependencies (+26 more)

### Community 33 - "api.ts"
Cohesion: 0.13
Nodes (21): api, ApiError, BoothState, Config, EmailCheck, Phase, PhotoState, Recent (+13 more)

### Community 34 - "Hub"
Cohesion: 0.13
Nodes (11): ClientMessage, ClientRole, parseMessage(), ServerMessage, ServerMessageOf, ServerMessageType, Client, Hub (+3 more)

### Community 35 - "tennis-contract.ts"
Cohesion: 0.08
Nodes (24): buildJsonSchemas(), JSON_SCHEMA_DIR, main(), serialise(), toSchema(), deviceApiSchemas, gameApiSchemas, ClientMessageSchema (+16 more)

### Community 36 - "properties"
Cohesion: 0.06
Nodes (33): invalid_message, invalid_state, name_rejected, stale_session, enum, type, pattern, type (+25 more)

### Community 37 - "exports"
Cohesion: 0.06
Nodes (32): obscenity, dependencies, obscenity, zod, devDependencies, @types/node, typescript, vitest (+24 more)

### Community 38 - "ui/package.json"
Cohesion: 0.06
Nodes (31): dependencies, @haier/shared, react, react-dom, devDependencies, @types/node, @types/react, @types/react-dom (+23 more)

### Community 39 - "crypto.ts"
Cohesion: 0.12
Nodes (17): sql, { values }, newExportToken(), randomBase62(), FakeEmailOptions, FakeEmailProvider, FakeScript, FakeSentEmail (+9 more)

### Community 40 - "roles.ts"
Cohesion: 0.12
Nodes (21): ExportState, AutoRefresh(), CreateDeviceForm(), initial, RotateTokenForm(), DevicesPage(), ExportForm(), ExportOption (+13 more)

### Community 41 - "game.test.ts"
Cohesion: 0.10
Nodes (10): serialport, encodeCommand(), MockPlasmaLink, PlasmaCommand, SerialPlasmaLink, clients, log, nextLine() (+2 more)

### Community 42 - "biome.json"
Cohesion: 0.07
Nodes (28): source, assist, actions, enabled, files, ignoreUnknown, includes, formatter (+20 more)

### Community 43 - "download.ts"
Cohesion: 0.14
Nodes (21): GET(), PRIVATE_HEADERS, DownloadPage(), metadata, PhotoActions(), RemoveButtons(), POST(), CleanupResult (+13 more)

### Community 44 - "FramePump"
Cohesion: 0.09
Nodes (9): FramePump, mjpeg_part(), The camera pump: opens the camera (and keeps retrying if it is missing), reads l, Waits, without holding a thread, for a frame newer than `after_seq`., Called from a worker thread (a plain `def` endpoint), so blocking is fine here., A change counter that threads bump and that both threads and asyncio tasks can w, Blocks a thread until `seq > after` or the timeout. Returns the current seq., The same, without holding a thread. (+1 more)

### Community 45 - "actions.ts"
Cohesion: 0.25
Nodes (26): GET(), GET(), addUserAction(), authOrNull(), createDeviceAction(), createExportAction(), deletePhoto(), disableUserAction() (+18 more)

### Community 46 - "ShootFlow"
Cohesion: 0.13
Nodes (11): Any, Image, Starts a new guest. Refused while another guest's photo is in progress, unless t, Saves the framed web copy durably and queues it as held, waiting for the address, The full-resolution original stays on the Pi only, until close of day. The check, Send: the address is required, must have been read back and confirmed, and the, Ends the session. A photo that was used but never finished is deleted., Drops a stalled session, and photos used but never finished within the timeout. (+3 more)

### Community 47 - "web/package.json"
Cohesion: 0.07
Nodes (27): dependencies, react, react-dom, description, devDependencies, @types/node, @types/react, @types/react-dom (+19 more)

### Community 48 - "tennis-wrapper/src/config.ts"
Cohesion: 0.13
Nodes (21): metadata, PlayPage(), viewport, tennisKioskConfig(), TennisSetup, config, root, DEFAULT_TIMERS (+13 more)

### Community 49 - "local.ts"
Cohesion: 0.12
Nodes (8): assertSafeObjectPath(), isMissing(), LocalPhotoStorage, LocalStorageOptions, PhotoStorage, StoredObject, VercelBlobPhotoStorage, VercelBlobStorageOptions

### Community 50 - "StationPollerTests"
Cohesion: 0.20
Nodes (10): Func, InlineData, Fact, List, PendingResultStore, StationPoller, Theory, StationPollerTests (+2 more)

### Community 51 - "FakeStation"
Cohesion: 0.09
Nodes (16): ConcurrentDictionary, Rootech.Rally.Tests, HttpMessageHandler, HttpRequestMessage, HttpResponseMessage, IDisposable, Paths, bool (+8 more)

### Community 52 - "test_schema.py"
Cohesion: 0.12
Nodes (14): Any, Path, jsonschema with the `pattern` keyword run by the `regex` module, because the exp, SchemaChecker, checker(), PhotoRegisterRequest, The JSON the Pi sends must match shared/json-schema/device-api, and the Pi must, register() (+6 more)

### Community 53 - "button.ts"
Cohesion: 0.13
Nodes (11): BaseButton, gpiomonArgs(), GpiomonButton, GpiomonOptions, ButtonDebouncer, ButtonEvent, Edge, EdgeEvent (+3 more)

### Community 54 - "Rally: Rootech code for the Unity project"
Cohesion: 0.08
Nodes (22): Deploying and rolling back, Everyday commands, First setup (bench week, about 1 hour), Folders, Problems, Rally mini PC runbook (Windows 11 Pro), What the watchdog does, Demo on Linux or a Mac (no Unity) (+14 more)

### Community 55 - "enum"
Cohesion: 0.08
Nodes (24): bad_request, conflict, error, forbidden, not_found, rate_limited, unauthorized, enum (+16 more)

### Community 56 - "session.ts"
Cohesion: 0.16
Nodes (18): GET, handler(), POST, LoginPage(), metadata, REASONS, POST(), AccessDecision (+10 more)

### Community 57 - "precision/src/app.ts"
Cohesion: 0.14
Nodes (10): createPrecisionGame(), loadGameConfig(), mockKeyboard(), PACKAGE_DIR, PrecisionGameApp, PrecisionGameAppOptions, PrecisionGameConfig, Button (+2 more)

### Community 58 - "StationPoller"
Cohesion: 0.15
Nodes (17): CancellationTokenSource, HashSet, HttpClient, HttpMethod, CancellationToken, ConcurrentQueue, HttpStatusCode, int (+9 more)

### Community 59 - "game.ts"
Cohesion: 0.21
Nodes (19): PrecisionGameOptions, Run, errorMs(), Judgement, judgePress(), missDeadlineNs(), msToNs(), pitchMm() (+11 more)

### Community 60 - "TennisKiosk.tsx"
Cohesion: 0.14
Nodes (14): Resetter, KioskRunner(), KioskScreen, ResetReason, createIdleTimer(), createTapCounter(), IdleTimer, IdleTimerOptions (+6 more)

### Community 61 - "wait_for"
Cohesion: 0.14
Nodes (20): wait_for(), MonkeyPatch, Every state change the flow publishes, recorded as it happens (under the flow lo, test_countdown_events_and_review(), test_fake_camera_in_dev_mode_is_fine(), test_retake_discards_the_take(), test_second_start_refused_during_review(), test_snapshot() (+12 more)

### Community 63 - "game.abort.json"
Cohesion: 0.09
Nodes (21): pattern, type, id, sessionId, type, v, properties, id (+13 more)

### Community 64 - "game.play.json"
Cohesion: 0.09
Nodes (21): pattern, type, id, sessionId, type, v, properties, id (+13 more)

### Community 65 - "player.set.json"
Cohesion: 0.09
Nodes (21): maxLength, type, pattern, type, displayName, id, type, v (+13 more)

### Community 66 - "client/pong.json"
Cohesion: 0.09
Nodes (21): pattern, type, id, replyTo, type, v, properties, id (+13 more)

### Community 67 - "server/pong.json"
Cohesion: 0.09
Nodes (21): pattern, type, id, replyTo, type, v, properties, id (+13 more)

### Community 68 - "devices.ts"
Cohesion: 0.16
Nodes (18): adminEmail, admins, devices, sql, newDeviceToken(), isUniqueViolation(), authenticateDevice(), CreatedDevice (+10 more)

### Community 69 - "game-routes.ts"
Cohesion: 0.15
Nodes (13): TvState, FakeSession, FakeStation, testSettings, GameError, GameResultRequestSchema, GameSessionQuerySchema, LeaderboardEntry (+5 more)

### Community 70 - "settings.set.json"
Cohesion: 0.10
Nodes (20): pattern, type, id, settings, type, v, properties, id (+12 more)

### Community 71 - "compilerOptions"
Cohesion: 0.10
Nodes (20): compilerOptions, allowImportingTsExtensions, erasableSyntaxOnly, forceConsistentCasingInFileNames, isolatedModules, lib, module, moduleDetection (+12 more)

### Community 72 - "cloud/test/email.test.ts"
Cohesion: 0.19
Nodes (14): POST(), applyResendEvent(), applyTracked(), EventOutcome, EventResult, parseResendEvent(), ResendEvent, secretKey() (+6 more)

### Community 73 - "Software plan"
Cohesion: 0.10
Nodes (20): 1. Precision Game, 2. Rally, 3. Photo moment, 4. iPad tennis wrapper, Actions this week, Admin and data export, Age, consent and data policy, Changes to the agreed design (+12 more)

### Community 74 - "heartbeat-response.json"
Cohesion: 0.10
Nodes (19): commands, serverTime, items, type, oneOf, ok, const, type (+11 more)

### Community 75 - "dependencies"
Cohesion: 0.11
Nodes (19): better-auth, dependencies, better-auth, @haier/shared, kysely-postgres-js, next, postgres, react (+11 more)

### Community 76 - "StationPollerBehaviour"
Cohesion: 0.11
Nodes (8): Rootech.Rally.Unity, bool, IReadOnlyList, LeaderboardEntry, PendingResult, StationPoller, string, StationPollerBehaviour

### Community 77 - "FakeCamera"
Cohesion: 0.13
Nodes (12): A fake camera outside dev mode means guests would get a test pattern: CAMERA=aut, draw_test_pattern(), FakeCamera, Image, Colour bars, a moving marker and a timestamp, so a frozen preview is easy to spo, Draws frames with Pillow at about 10 fps. Used for development and tests., camera(), no_camera_client() (+4 more)

### Community 78 - "enum"
Cohesion: 0.11
Nodes (18): cap, fault, missed, outcome, scored, too_early, too_slow, score (+10 more)

### Community 79 - "include"
Cohesion: 0.11
Nodes (18): dev, e2e, playwright.config.ts, compilerOptions, jsx, lib, types, extends (+10 more)

### Community 80 - "properties"
Cohesion: 0.11
Nodes (19): pattern, type, anyOf, properties, id, lastResult, replay, session (+11 more)

### Community 81 - "context.ts"
Cohesion: 0.20
Nodes (16): AppConfig, blankToUndefined(), databaseRegionProblem(), EmailProviderName, Env, intVar(), loadConfig(), productionConfigProblems() (+8 more)

### Community 82 - "02 - Precision Game software (Pi 5 + Plasma 2350)"
Cohesion: 0.11
Nodes (17): 02 - Precision Game software (Pi 5 + Plasma 2350), 1. Server runtime, 2. Button timing, 3. LED firmware and protocol, 4. Game state machine, 5. Front ends, 6. Persistence, 7. Ops (+9 more)

### Community 83 - "StationJson"
Cohesion: 0.18
Nodes (7): JsonSerializerSettings, StationJson, Fact, IEnumerable, MemberData, Theory, JsonTests

### Community 84 - "station.test.ts"
Cohesion: 0.14
Nodes (11): start(), Ambassador, startRally(), ambassador(), cleanups, queueAndPlay(), station(), steadyPlayer (+3 more)

### Community 85 - "include"
Cohesion: 0.11
Nodes (17): compilerOptions, jsx, lib, types, extends, include, DOM, DOM.Iterable (+9 more)

### Community 86 - "rally/src/index.ts"
Cohesion: 0.18
Nodes (7): Rally, RallyDifficulty, RallyEnd, RallyTick, StepCounter, StepCounterOptions, Vectors

### Community 87 - "enum"
Cohesion: 0.11
Nodes (17): aborted, invalid_request, not_loopback, reason, replaced, unknown_session, message, type (+9 more)

### Community 88 - "game.replay.json"
Cohesion: 0.11
Nodes (17): pattern, type, id, type, v, properties, id, type (+9 more)

### Community 89 - "client/ping.json"
Cohesion: 0.11
Nodes (17): pattern, type, id, type, v, properties, id, type (+9 more)

### Community 90 - "server/ping.json"
Cohesion: 0.11
Nodes (17): pattern, type, id, type, v, properties, id, type (+9 more)

### Community 91 - "devDependencies"
Cohesion: 0.12
Nodes (17): devDependencies, @electric-sql/pglite, @electric-sql/pglite-socket, @types/node, @types/qrcode, @types/react, @types/react-dom, typescript (+9 more)

### Community 92 - "calibration.py"
Cohesion: 0.20
Nodes (14): main(), Camera calibration, run at bump-in and whenever the lighting changes. Pi only., Calibration, load_calibration(), lock_exposure(), Any, BaseModel, Path (+6 more)

### Community 93 - "event"
Cohesion: 0.12
Nodes (17): day, event, today, format, pattern, type, maxItems, type (+9 more)

### Community 94 - "required"
Cohesion: 0.12
Nodes (16): health, lastResult, replay, settingsVersion, state, id, leaderboard, session (+8 more)

### Community 96 - "services.ts"
Cohesion: 0.21
Nodes (10): resolveGame(), createResetter(), ProbeCheck, ProbeOptions, probeReachable(), ResetterOptions, withCacheBuster(), createBrowserServices() (+2 more)

### Community 97 - "package.json"
Cohesion: 0.12
Nodes (15): @biomejs/biome, devDependencies, @biomejs/biome, engines, node, name, packageManager, private (+7 more)

### Community 98 - "Hardware"
Cohesion: 0.12
Nodes (16): Assembly order, Contents, Hardware, How the Precision Game is wired, iPads, Network, Photo moment hardware, Power (+8 more)

### Community 99 - "DancePadInput"
Cohesion: 0.18
Nodes (8): InputAction, InputDevice, InputDeviceChange, MonoBehaviour, bool, int, string, DancePadInput

### Community 100 - "GameApi.cs"
Cohesion: 0.25
Nodes (15): bool, double, int, List, string, GameError, GameResultRequest, GameResultResponse (+7 more)

### Community 101 - "20261130000000_init.sql"
Cohesion: 0.25
Nodes (14): admin_users, audit_log, audit_log_insert_only(), audit_log_no_truncate, audit_log_no_update_delete, consent_texts, devices, download_links (+6 more)

### Community 102 - "photos/page.tsx"
Cohesion: 0.20
Nodes (11): ActionState, PhotoSearchState, FixEmailForm(), initial, PhotosPage(), DELIVERY_LABEL, PhotoTable(), initial (+3 more)

### Community 103 - "exports.ts"
Cohesion: 0.28
Nodes (12): buildDataset(), consumeExportLink(), countsDataset(), createExportLink(), deliveryDataset(), EXPORT_DATASETS, ExportFile, AdminSession (+4 more)

### Community 104 - "Recommendation"
Cohesion: 0.13
Nodes (14): 01 - Cloud side: photo queue, SMS link, data, admin, 1. App shape: one Next.js app, one Vercel project, Sydney region, 2. Photo ingest: signed direct-to-storage upload, client-generated IDs, 3. Queue: Postgres outbox table (SKIP LOCKED) + `after()` kick + per-minute cron sweep, 4. SMS: ClickSend, registered alphanumeric sender ID, branded link, 5. Data model (Supabase Postgres, RLS on, service role only on the server), 6. Admin, 7. Booth device → cloud auth and heartbeat (+6 more)

### Community 105 - "web/tsconfig.json"
Cohesion: 0.13
Nodes (14): compilerOptions, jsx, lib, types, extends, include, DOM, DOM.Iterable (+6 more)

### Community 106 - "photo-complete-request.json"
Cohesion: 0.13
Nodes (14): exclusiveMinimum, maximum, type, bytes, sha256, properties, bytes, sha256 (+6 more)

### Community 107 - "properties"
Cohesion: 0.15
Nodes (15): items, properties, required, type, displayName, entryId, playedAt, rank (+7 more)

### Community 108 - "kiosk.test.tsx"
Cohesion: 0.23
Nodes (11): CreateServices, KioskApp(), baseConfig, installFakeTimers(), gameMessage(), iframe(), post(), setup() (+3 more)

### Community 109 - "queries.ts"
Cohesion: 0.20
Nodes (13): AdminUserRow, AuditRow, deviceHealth(), DeviceRow, getOverview(), Health, listDevices(), Overview (+5 more)

### Community 110 - "email.ts"
Cohesion: 0.25
Nodes (12): RFC-5321, COMMON_EMAIL_DOMAINS, editDistance(), Email, EmailParse, EmailRejection, EmailSchema, maskEmail() (+4 more)

### Community 111 - "Activations"
Cohesion: 0.14
Nodes (14): 1. Precision Game, Activations, Architecture, Contents, Flow, How it works, Leaderboards, Not part of this build (+6 more)

### Community 112 - "1. Keep / simplify / cut / defer"
Cohesion: 0.14
Nodes (13): 1. Keep / simplify / cut / defer, 2. Monorepo, day 1, 3. Schedule (critical path in bold), 4. MVP vs nice-to-have, 5. Good ideas that come too late, 6. Top 10 changes (ranked), Cloud (Next.js on Vercel, Supabase): about 10 d, Cross-cutting (+5 more)

### Community 113 - "Recommendation"
Cohesion: 0.14
Nodes (13): 04 - Photo Pi and photo iPad page, 1. One Python service owns the camera, 2. Capture: stream continuously at full resolution, grab a frame with no mode switch, 3. Live preview: MJPEG over HTTP from the lores stream, 4. Countdown and guest flow, 5. Post-processing: composite the frame on the Pi, upload web size first, 6. Offline-first upload queue, 7. Status back to the ambassador (+5 more)

### Community 114 - "05 - Lead-gen web wrapper on the 3 bench iPads"
Cohesion: 0.14
Nodes (13): 05 - Lead-gen web wrapper on the 3 bench iPads, 1. Embedding the game, 2. Game-over hand-off: postMessage contract draft (v1), 3. Offline resilience, 4. The form, 5. Kiosk lock-down on iPad, 6. Per-device identity and analytics, 7. Attract screen and reset (+5 more)

### Community 115 - "FlakyClient"
Cohesion: 0.22
Nodes (11): client(), cloud(), FlakyClient, http(), load_fixture(), load_schema(), Any, Path (+3 more)

### Community 116 - "ui/tsconfig.json"
Cohesion: 0.14
Nodes (13): compilerOptions, jsx, lib, types, extends, include, DOM, DOM.Iterable (+5 more)

### Community 117 - "HaierBridge"
Cohesion: 0.29
Nodes (6): ALLOWED_PARENT_ORIGINS, count(), HaierBridge, INPUT_EVENTS, OUTCOMES, parentOrigin()

### Community 118 - "users/page.tsx"
Cohesion: 0.27
Nodes (9): AuditPage(), TIME, when(), AddUserForm(), initial, SetPasswordForm(), UsersPage(), listAdminUsers() (+1 more)

### Community 119 - "Recommendation"
Cohesion: 0.15
Nodes (12): 03 Rally station software and the shared station framework, 1. Server: a Node/TS sidecar from the Precision codebase, run as a Windows service, 2. Leaderboard display: Unity renders it on TV 2, fed by the sidecar, 3. Unity to sidecar protocol, 4. Dance pad input and the step-rate mechanic, 5. Windows 11 kiosk hardening (mini PC), 6. Shared station framework (monorepo), Alternatives rejected and why (+4 more)

### Community 120 - "PendingResultStore"
Cohesion: 0.27
Nodes (5): object, PendingResult, List, string, PendingResultStore

### Community 121 - "test_imaging.py"
Cohesion: 0.21
Nodes (11): draw_placeholder_frame(), main(), Path, A plain Haier-blue border with "Haier" and "Performance Lab" text, until the rea, Regenerates assets/frame-placeholder.png., framer(), test_a_typical_photo_is_about_half_a_megabyte_or_less(), test_frame_is_drawn_over_the_photo() (+3 more)

### Community 122 - "test_queue.py"
Cohesion: 0.24
Nodes (12): MonkeyPatch, Path, Station, Durable write and the start-up reconcile after a simulated crash., A write error after the .tmp but before the rename: no row may point at the phot, test_disk_full_is_reported_and_cleaned_up(), test_durable_write_order(), test_failed_commit_is_rolled_back() (+4 more)

### Community 123 - "start-response.json"
Cohesion: 0.15
Nodes (12): alreadyStarted, type, ok, const, type, properties, alreadyStarted, ok (+4 more)

### Community 124 - "session-query.json"
Cohesion: 0.18
Nodes (12): down, enum, type, ok, enum, type, properties, button (+4 more)

### Community 125 - "display-name.ts"
Cohesion: 0.23
Nodes (11): ALLOWED_NAME_WORDS, AU_EXTRA_PATTERNS, checkDisplayName(), containsProfanity(), DisplayNameCheck, DisplayNameRejection, hasBlockedMatch(), matcher (+3 more)

### Community 126 - "ranking.ts"
Cohesion: 0.22
Nodes (10): compareEntries(), compareValid(), dayFormatter, RankableEntry, Ranked, rankEntries(), ScoreDirection, STATION_SCORE_DIRECTION (+2 more)

### Community 127 - "mfa-form.tsx"
Cohesion: 0.23
Nodes (7): authClient, LoginForm(), Enrolment, MfaSetupForm(), MfaVerifyForm(), metadata, MfaPage()

### Community 128 - "1. Per activation"
Cohesion: 0.17
Nodes (11): 1. Per activation, 2. Cross-report conflicts, 3. Failure-mode walkthrough, 4. On-site operations, 5. Top 10 changes (ranked), Cloud (01), Panel review A: live-event reliability, Photo (04) (+3 more)

### Community 129 - "test_backoff.py"
Cohesion: 0.23
Nodes (10): backoff_delay(), Exponential backoff with jitter, capped at 5 minutes., Delay before the next try after `failures` failures in a row (1 = the first fail, MonkeyPatch, Station, test_doubles_with_jitter_up_to_the_cap(), test_huge_failure_count_does_not_overflow(), test_never_exceeds_five_minutes() (+2 more)

### Community 130 - "package.ts"
Cohesion: 0.17
Nodes (9): OUT, RALLY_DIR, size, SQLITE_TARGETS, sqliteOut, sqliteSrc, stationServerDir, uiDist (+1 more)

### Community 131 - "include"
Cohesion: 0.17
Nodes (11): compilerOptions, types, extends, include, node, scripts, src, test (+3 more)

### Community 132 - "game-messages.ts"
Cohesion: 0.24
Nodes (10): isAllowedOrigin(), acceptGameMessage(), createGameMessageListener(), GameMessageFilter, MessageLike, filter, gameWindow, otherWindow (+2 more)

### Community 133 - "harness.ts"
Cohesion: 0.20
Nodes (8): CONTENT_TYPES, kioskDevServer(), MOCK_GAME_DIR, readMockGameFile(), game, gamePort, here, kioskPort

### Community 134 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, admin:create, auth:schema, build, consent:add, db:migrate, db:seed, dev (+3 more)

### Community 135 - "@haier/cloud"
Cohesion: 0.18
Nodes (10): Admin login, Consent texts, Data location, @haier/cloud, How photos move, How the email outbox behaves, Logs and privacy, Run locally (+2 more)

### Community 136 - "proxy.ts"
Cohesion: 0.38
Nodes (9): bareHost(), config, gameCspSource(), gameServedOn(), isGamePath(), origin(), playHeaders(), proxy() (+1 more)

### Community 137 - "required"
Cohesion: 0.18
Nodes (11): adultConfirmed, capturedAt, consentVersion, email, frameVersion, linkToken, minorInPhoto, bytes (+3 more)

### Community 138 - "include"
Cohesion: 0.18
Nodes (10): compilerOptions, types, extends, include, node, scripts, src, test (+2 more)

### Community 139 - "@haier/tennis-wrapper"
Cohesion: 0.18
Nodes (10): Config, Contract note for Neon Badger (one page), @haier/tennis-wrapper, Hosting the game, How it behaves, In the cloud app, iPad set-up checklist, Known limitations (+2 more)

### Community 140 - "Rootech.Rally.Tests.csproj"
Cohesion: 0.20
Nodes (8): net8.0, netstandard2.1, Microsoft.NET.Test.Sdk (17.6.0), Newtonsoft.Json (13.0.2), xunit (2.4.2), xunit.runner.visualstudio (2.4.5), Microsoft.NET.Sdk, Microsoft.NET.Sdk

### Community 141 - "fake_cloud.py"
Cohesion: 0.24
Nodes (7): JSONResponse, create_fake_cloud_app(), _error(), FakePhoto, main(), FastAPI, A fake of the cloud's device API, for development and tests. Never use it in the

### Community 142 - "properties"
Cohesion: 0.20
Nodes (10): type, pattern, type, linkActive, photoId, updatedAt, properties, format (+2 more)

### Community 143 - "server/tsconfig.json"
Cohesion: 0.20
Nodes (9): compilerOptions, types, extends, include, node, src, test, ../../tsconfig.base.json (+1 more)

### Community 145 - "StationEvent"
Cohesion: 0.25
Nodes (6): Rootech.Rally, bool, StationEvent, StationEventKind, StationPollerOptions, TimeSpan

### Community 146 - "Panel B: privacy, marketing and consumer compliance review"
Cohesion: 0.22
Nodes (8): 1. Checking the legal claims in the reports, 2. Consent and age: four stations, four policies, 3. Data minimisation, retention and the export, 4. Residency, sub-processors, notices, rights and breaches, 5. The SMS and the download page, 6. Decisions and wording the client must supply, 7. Top 10 changes, ranked, Panel B: privacy, marketing and consumer compliance review

### Community 147 - "properties"
Cohesion: 0.22
Nodes (9): applied, duplicate, pattern, type, properties, idempotencyKey, result, enum (+1 more)

### Community 148 - "properties"
Cohesion: 0.28
Nodes (9): boolean, type, type, properties, null, type, button, gameConnected (+1 more)

### Community 149 - "enum"
Cohesion: 0.22
Nodes (9): enum, type, bounced, delivered, failed, none, queued, sent (+1 more)

### Community 150 - "required"
Cohesion: 0.22
Nodes (9): delivery, emailMasked, linkActive, photo, photoId, updatedAt, status, required (+1 more)

### Community 151 - "properties"
Cohesion: 0.22
Nodes (9): type, pattern, type, properties, minorInPhoto, photoId, sha256, pattern (+1 more)

### Community 152 - "enum"
Cohesion: 0.22
Nodes (9): enum, type, bounced, delivered, failed, none, queued, sent (+1 more)

### Community 153 - "items"
Cohesion: 0.25
Nodes (9): pattern, type, items, type, properties, photos, unknownIds, items (+1 more)

### Community 154 - "HARDWARE.md"
Cohesion: 0.36
Nodes (4): Folders, Haier Performance Lab, Australian Open 2027, Set up, Shared contracts

### Community 155 - "Panel review D: application security and data architecture"
Cohesion: 0.25
Nodes (7): 1. Threat model, 2. Local station security, 3. Unified data model, 4. Device to cloud auth and API surface, 5. Admin app, 6. Top 10 changes (ranked), Panel review D: application security and data architecture

### Community 157 - "watchdog.ps1"
Cohesion: 0.46
Nodes (7): Get-BuildName(), Get-GameExe(), Get-GameProcess(), Set-Build(), Stop-Game(), Test-Build(), Write-Log()

### Community 158 - "photo-command-response.json"
Cohesion: 0.25
Nodes (7): idempotencyKey, result, status, required, $schema, title, type

### Community 159 - "20261204000000_email_delivery.sql"
Cohesion: 0.29
Nodes (6): download_links, export_links, messages, ops_alerts, photo_commands, photos

### Community 160 - "Photo station"
Cohesion: 0.29
Nodes (6): How it works, On the Pi, Photo station, Run it in development, Settings, Tests and checks

### Community 161 - "Precision Pi: provisioning, deploys and runbook"
Cohesion: 0.29
Nodes (6): Checks, Deploy, Hardware notes, New SD card, Precision Pi: provisioning, deploys and runbook, Runbook

### Community 162 - "enum"
Cohesion: 0.29
Nodes (7): idle, playing, ready, waiting, state, enum, type

### Community 163 - "photo-status-response.json"
Cohesion: 0.29
Nodes (6): photos, unknownIds, required, $schema, title, type

### Community 164 - "required"
Cohesion: 0.29
Nodes (7): required, delivery, emailMasked, linkActive, photo, photoId, updatedAt

### Community 165 - "20261202000000_admin_auth.sql"
Cohesion: 0.53
Nodes (5): "auth_accounts", "auth_sessions", "auth_two_factors", "auth_users", "auth_verifications"

### Community 166 - "next.config.ts"
Cohesion: 0.33
Nodes (4): cloudDir, devRoots, nextConfig, repoDir

### Community 167 - "required"
Cohesion: 0.33
Nodes (6): button, gameConnected, plasma, required, type, health

### Community 168 - "enum"
Cohesion: 0.33
Nodes (6): deleted, registered, uploaded, enum, type, photo

### Community 169 - "properties"
Cohesion: 0.33
Nodes (6): properties, type, pattern, type, linkActive, photoId

### Community 170 - "enum"
Cohesion: 0.33
Nodes (6): deleted, registered, uploaded, enum, type, photo

### Community 171 - "validate_fixtures.py"
Cohesion: 0.40
Nodes (4): main(), Path, Validate every file in shared/fixtures against the committed JSON Schema in shar, schema_for()

### Community 172 - "20261201000000_review_fixes.sql"
Cohesion: 0.40
Nodes (4): download_links, export_links, messages, ops_alerts

### Community 173 - "cloud/package.json"
Cohesion: 0.40
Nodes (4): name, private, type, version

### Community 175 - "vercel.json"
Cohesion: 0.40
Nodes (4): crons, regions, $schema, syd1

### Community 176 - "2. Rally"
Cohesion: 0.40
Nodes (5): 2. Rally, Flow, How it works, Things to know, What the guest sees

### Community 177 - "3. Photo moment"
Cohesion: 0.40
Nodes (5): 3. Photo moment, Flow, How it works, Things to know, What the guest sees

### Community 178 - "4. iPad tennis game"
Cohesion: 0.40
Nodes (5): 4. iPad tennis game, Flow, How it works, Things to know, What the guest sees

### Community 179 - "Shared foundations"
Cohesion: 0.40
Nodes (5): Data model (Neon Postgres), Device → cloud API, Monorepo, Shared foundations, Station server and game API (Precision and Rally)

### Community 180 - "Precision LED firmware (Plasma 2350, MicroPython)"
Cohesion: 0.40
Nodes (4): Flash a board, Precision LED firmware (Plasma 2350, MicroPython), Test the logic on a desktop, Wiring test (day one, before the Pi)

### Community 182 - "station"
Cohesion: 0.40
Nodes (5): precision, rally, station, enum, type

### Community 183 - "20261205000000_no_tennis_data.sql"
Cohesion: 0.50
Nodes (3): consent_texts, devices, export_links

### Community 185 - "photo-command-request.json"
Cohesion: 0.50
Nodes (3): oneOf, $schema, title

### Community 186 - "type"
Cohesion: 0.50
Nodes (4): type, null, string, emailMasked

### Community 187 - "photo-register-request.json"
Cohesion: 0.50
Nodes (3): $schema, title, type

### Community 188 - "bytes"
Cohesion: 0.50
Nodes (4): exclusiveMinimum, maximum, type, bytes

### Community 189 - "capturedAt"
Cohesion: 0.50
Nodes (4): format, pattern, type, capturedAt

### Community 190 - "consentVersion"
Cohesion: 0.50
Nodes (4): maxLength, minLength, type, consentVersion

### Community 191 - "email"
Cohesion: 0.50
Nodes (4): maxLength, pattern, type, email

### Community 192 - "frameVersion"
Cohesion: 0.50
Nodes (4): maxLength, minLength, type, frameVersion

### Community 193 - "type"
Cohesion: 0.50
Nodes (4): type, null, string, emailMasked

### Community 194 - "updatedAt"
Cohesion: 0.50
Nodes (4): updatedAt, format, pattern, type

### Community 195 - "client-message.json"
Cohesion: 0.50
Nodes (3): oneOf, $schema, title

### Community 196 - "server-message.json"
Cohesion: 0.50
Nodes (3): oneOf, $schema, title

### Community 197 - "tennis-message.json"
Cohesion: 0.50
Nodes (3): oneOf, $schema, title

### Community 199 - "adultConfirmed"
Cohesion: 0.67
Nodes (3): const, type, adultConfirmed

### Community 200 - "linkToken"
Cohesion: 0.67
Nodes (3): pattern, type, linkToken

### Community 201 - "type"
Cohesion: 0.67
Nodes (3): type, const, type

## Knowledge Gaps
- **1375 isolated node(s):** `$schema`, `enabled`, `clientKind`, `useIgnoreFile`, `ignoreUnknown` (+1370 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **16 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `Client` connect `Hub` to `app.py`?**
  _High betweenness centrality (0.061) - this node is a cross-community bridge._
- **Why does `TestClient` connect `Hub` to `shared/src/index.ts`, `game.test.ts`, `FlakyClient`, `FakeCamera`?**
  _High betweenness centrality (0.056) - this node is a cross-community bridge._
- **Why does `FlakyClient` connect `FlakyClient` to `Hub`, `Settings`, `app.py`, `FakeCamera`, `FakeCloud`, `test_api.py`, `wait_for`?**
  _High betweenness centrality (0.029) - this node is a cross-community bridge._
- **Are the 18 inferred relationships involving `Database` (e.g. with `EmailBody` and `FinishBody`) actually correct?**
  _`Database` has 18 INFERRED edges - model-reasoned connections that need verification._
- **Are the 18 inferred relationships involving `PhotoFiles` (e.g. with `EmailBody` and `FinishBody`) actually correct?**
  _`PhotoFiles` has 18 INFERRED edges - model-reasoned connections that need verification._
- **What connects `$schema`, `enabled`, `clientKind` to the rest of the system?**
  _1375 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `CloudClient` be split into smaller, more focused modules?**
  _Cohesion score 0.06140350877192982 - nodes in this community are weakly interconnected._