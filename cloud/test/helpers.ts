/**
 * Test harness: an in-process Postgres (PGlite) behind its socket server, so the app's real
 * `postgres` driver and SQL run unchanged. Each test file gets a fresh database.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { newUuid, type PhotoRegisterRequest } from "@haier/shared";
import { type AppConfig, loadConfig } from "../src/lib/config.ts";
import type { AppContext } from "../src/lib/context.ts";
import { sha256Hex } from "../src/lib/crypto.ts";
import { createSql, type Sql } from "../src/lib/db.ts";
import { DEV_CONSENT_TEXTS, insertConsentTexts } from "../src/lib/dev-consents.ts";
import { type AuthedDevice, createDevice, type DeviceKind } from "../src/lib/devices.ts";
import { FakeEmailProvider, type FakeSentEmail } from "../src/lib/email/fake.ts";
import { migrate } from "../src/lib/migrate.ts";
import { LocalPhotoStorage } from "../src/lib/storage/local.ts";

export interface TestDb {
  sql: Sql;
  close(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
  await server.start();
  const address = (
    server as unknown as { server: { address(): { port: number } } }
  ).server.address();
  const sql = createSql(`postgres://postgres@127.0.0.1:${address.port}/postgres`, { max: 4 });
  await migrate(sql);
  await insertConsentTexts(sql, DEV_CONSENT_TEXTS);
  return {
    sql,
    async close() {
      await sql.end({ timeout: 1 });
      await server.stop();
      await db.close();
    },
  };
}

export class TestClock {
  t: number;
  constructor(iso = "2027-01-20T01:00:00.000Z") {
    this.t = Date.parse(iso);
  }
  now = () => new Date(this.t);
  advance(seconds: number) {
    this.t += seconds * 1000;
  }
  set(iso: string) {
    this.t = Date.parse(iso);
  }
}

export interface TestContext extends AppContext {
  email: FakeEmailProvider;
  storage: LocalPhotoStorage;
  clock: TestClock;
  cleanup(): Promise<void>;
}

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...loadConfig({
      NODE_ENV: "test",
      APP_BASE_URL: "http://localhost:3000",
      DOWNLOAD_BASE_URL: "https://p.haierlab.com.au",
      PHOTO_EXPIRES_AT: "2027-02-28T23:59:59+11:00",
      EMAIL_DAILY_CAP: "100",
      EMAIL_PER_ADDRESS_DAILY: "3",
    }),
    ...overrides,
  };
}

export async function createTestContext(
  sql: Sql,
  overrides: Partial<AppConfig> = {},
): Promise<TestContext> {
  const clock = new TestClock();
  const dir = await mkdtemp(path.join(tmpdir(), "haier-cloud-test-"));
  const config = testConfig({ localStorageDir: dir, ...overrides });
  const storage = new LocalPhotoStorage({ rootDir: dir });
  return {
    config,
    sql,
    storage,
    email: new FakeEmailProvider(),
    now: clock.now,
    clock,
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

let deviceCounter = 0;

export async function makeDevice(
  sql: Sql,
  kind: DeviceKind,
): Promise<AuthedDevice & { token: string }> {
  deviceCounter += 1;
  const created = await createDevice(sql, {
    slug: `${kind}-${deviceCounter}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    actor: "test",
  });
  return { id: created.id, slug: created.slug, kind, scopes: created.scopes, token: created.token };
}

/** A random version 4 UUID. */
export function uuid(): string {
  return newUuid();
}

export function randomToken(): string {
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  let out = "";
  for (let i = 0; i < 16; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export function fakeJpeg(seed: string): Uint8Array {
  return new TextEncoder().encode(`\xff\xd8 fake jpeg ${seed} ${"x".repeat(500)}`);
}

/** Registers, uploads and completes a photo. Returns the request and the queued message ids. */
export async function uploadPhoto(
  ctx: TestContext,
  device: AuthedDevice,
  overrides: Partial<PhotoRegisterRequest> = {},
) {
  const { completePhoto, registerPhoto } = await import("../src/lib/photos.ts");
  const file = fakeJpeg(uuid());
  const req = registerRequest(file, overrides);
  const registered = await registerPhoto(ctx, device, req);
  if (!registered.upload) throw new Error("expected an upload URL");
  // The same path the Pi takes: PUT to the signed upload URL.
  await putToUploadUrl(ctx, registered.upload.signedUrl, file);
  const completed = await completePhoto(ctx, device, req.photoId, {
    sha256: req.sha256,
    bytes: req.bytes,
  });
  return { req, file, registered, completed };
}

export function bodyOf(data: Uint8Array): ReadableStream<Uint8Array> {
  return new Response(Buffer.from(data)).body as ReadableStream<Uint8Array>;
}

/** Calls the upload receiver with a signed URL's parameters, as the upload route does. */
export async function putToUploadUrl(ctx: TestContext, signedUrl: string, data: Uint8Array) {
  const { receiveUpload, verifyUploadSignature } = await import("../src/lib/uploads.ts");
  const url = new URL(signedUrl);
  const photoId = url.pathname.split("/").at(-2) ?? "";
  if (
    !verifyUploadSignature(ctx, photoId, url.searchParams.get("exp"), url.searchParams.get("sig"))
  ) {
    throw new Error("upload URL signature did not verify");
  }
  return receiveUpload(ctx, photoId, bodyOf(data), String(data.byteLength));
}

export function registerRequest(
  file: Uint8Array,
  overrides: Partial<PhotoRegisterRequest> = {},
): PhotoRegisterRequest {
  return {
    photoId: uuid(),
    linkToken: randomToken(),
    capturedAt: "2027-01-20T00:59:00.000Z",
    email: "kim@example.com",
    adultConfirmed: true,
    minorInPhoto: false,
    consentVersion: "photo-delivery-v2",
    sha256: sha256Hex(file),
    bytes: file.byteLength,
    frameVersion: "frame-1",
    ...overrides,
  } as PhotoRegisterRequest;
}

/** The download link token in a sent photo email (from its plain text). */
export function linkTokenOf(email: FakeSentEmail | undefined): string {
  const match = /https:\/\/p\.haierlab\.com\.au\/([0-9A-Za-z]{16})\b/.exec(email?.text ?? "");
  if (!match?.[1]) throw new Error("no download link in the email");
  return match[1];
}

/** The emails sent for one message (its idempotency key is `photo-email/<message id>`). */
export function emailsFor(ctx: TestContext, messageId: string | undefined): FakeSentEmail[] {
  return ctx.email.sent.filter((m) => m.idempotencyKey === `photo-email/${messageId}`);
}
