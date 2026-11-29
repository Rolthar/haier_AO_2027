/**
 * Device tokens: one per device, created in admin, shown once, stored as a SHA-256 hash, scoped
 * and revocable.
 */
import { audit } from "./audit.ts";
import { hashToken, newDeviceToken } from "./crypto.ts";
import type { Db } from "./db.ts";
import { isUniqueViolation } from "./db.ts";
import { AppError } from "./errors.ts";

export const DEVICE_KINDS = ["station", "photo", "bench"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export const DEVICE_SCOPES = ["heartbeat", "photos", "entries"] as const;
export type DeviceScope = (typeof DEVICE_SCOPES)[number];

export const DEFAULT_SCOPES: Record<DeviceKind, DeviceScope[]> = {
  station: ["heartbeat"],
  photo: ["heartbeat", "photos"],
  bench: ["heartbeat", "entries"],
};

export interface AuthedDevice {
  id: string;
  slug: string;
  kind: DeviceKind;
  scopes: DeviceScope[];
}

export function parseBearer(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

/**
 * Checks `Authorization: Bearer <token>` and the scope the endpoint needs. Throws `unauthorized`
 * for a missing, unknown or revoked token and `forbidden` for a missing scope.
 */
export async function authenticateDevice(
  db: Db,
  authorization: string | null | undefined,
  scope: DeviceScope,
): Promise<AuthedDevice> {
  const token = parseBearer(authorization);
  if (!token || token.length > 200) throw new AppError("unauthorized", "Missing or invalid token");
  const [device] = await db<(AuthedDevice & { revoked_at: Date | null })[]>`
    select id, slug, kind, scopes, revoked_at from devices where token_hash = ${hashToken(token)}
  `;
  if (!device || device.revoked_at) throw new AppError("unauthorized", "Missing or invalid token");
  if (!device.scopes.includes(scope)) {
    throw new AppError("forbidden", `This device may not use ${scope}`);
  }
  return { id: device.id, slug: device.slug, kind: device.kind, scopes: device.scopes };
}

export interface CreateDeviceInput {
  slug: string;
  kind: DeviceKind;
  label?: string | null;
  scopes?: DeviceScope[];
  actor: string;
}

export interface CreatedDevice {
  id: string;
  slug: string;
  kind: DeviceKind;
  scopes: DeviceScope[];
  /** Shown once. Only its hash is stored. */
  token: string;
}

export const DEVICE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export async function createDevice(db: Db, input: CreateDeviceInput): Promise<CreatedDevice> {
  if (!DEVICE_SLUG_PATTERN.test(input.slug)) {
    throw new AppError("bad_request", "Slug must be lower-case letters, digits and dashes");
  }
  if (!DEVICE_KINDS.includes(input.kind)) throw new AppError("bad_request", "Unknown device kind");
  const scopes = input.scopes ?? DEFAULT_SCOPES[input.kind];
  if (scopes.some((s) => !DEVICE_SCOPES.includes(s))) {
    throw new AppError("bad_request", "Unknown scope");
  }
  const token = newDeviceToken();
  try {
    const [row] = await db<{ id: string }[]>`
      insert into devices (slug, kind, label, token_hash, scopes, created_by)
      values (${input.slug}, ${input.kind}, ${input.label ?? null}, ${hashToken(token)},
              ${scopes}::text[], ${input.actor})
      returning id
    `;
    if (!row) throw new Error("insert returned no row");
    await audit(db, {
      actor: input.actor,
      action: "device.create",
      targetType: "device",
      targetId: row.id,
      detail: { slug: input.slug, kind: input.kind, scopes },
    });
    return { id: row.id, slug: input.slug, kind: input.kind, scopes, token };
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("conflict", "A device with that slug exists");
    throw error;
  }
}

/** Replaces a device's token (the old one stops working at once) and un-revokes it. */
export async function rotateDeviceToken(db: Db, deviceId: string, actor: string): Promise<string> {
  const token = newDeviceToken();
  const rows = await db`
    update devices set token_hash = ${hashToken(token)}, revoked_at = null where id = ${deviceId}
    returning id
  `;
  if (rows.length === 0) throw new AppError("not_found", "No such device");
  await audit(db, {
    actor,
    action: "device.rotate_token",
    targetType: "device",
    targetId: deviceId,
  });
  return token;
}

export async function revokeDevice(db: Db, deviceId: string, actor: string): Promise<void> {
  const rows = await db`
    update devices set revoked_at = coalesce(revoked_at, now()) where id = ${deviceId} returning id
  `;
  if (rows.length === 0) throw new AppError("not_found", "No such device");
  await audit(db, { actor, action: "device.revoke", targetType: "device", targetId: deviceId });
}
