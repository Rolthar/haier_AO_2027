"use server";

/**
 * Admin server actions. Each one checks the session and role itself, and every change is written
 * to the audit log by the function it calls.
 */
import { parseEmail } from "@haier/shared";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createAdminAccount, resetAdminTwoFactor, setAdminPassword } from "@/lib/admin/accounts.ts";
import { getAuth } from "@/lib/admin/auth.ts";
import { createExportLink, isExportDataset } from "@/lib/admin/exports.ts";
import {
  deleteEntry,
  disableAdminUser,
  type PhotoQueueRow,
  parsePhotoSearch,
  searchPhotoQueue,
} from "@/lib/admin/queries.ts";
import { actorOf, isAdminRole } from "@/lib/admin/roles.ts";
import { requireAdminOrThrow } from "@/lib/admin/session.ts";
import { adminAuthConfigured } from "@/lib/config.ts";
import { getAppContext } from "@/lib/context.ts";
import {
  createDevice,
  DEVICE_KINDS,
  type DeviceKind,
  revokeDevice,
  rotateDeviceToken,
} from "@/lib/devices.ts";
import { purgeInBackground } from "@/lib/download.ts";
import { dispatchInBackground } from "@/lib/email/outbox.ts";
import { AppError } from "@/lib/errors.ts";
import { logError } from "@/lib/log.ts";
import { applyPhotoCommand, newIdempotencyKey, requestPhotoRemoval } from "@/lib/photos.ts";

export interface ActionState {
  ok: boolean;
  message: string | null;
  /** A device token, shown once. */
  token?: string;
  slug?: string;
}

function fail(error: unknown): ActionState {
  if (error instanceof AppError) return { ok: false, message: error.message };
  logError("Admin action failed", error);
  return { ok: false, message: "Something went wrong" };
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Passwords are taken as typed (no trimming). */
function password(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

/** The Better Auth instance, or null in the dev bypass (no logins exist then). */
function authOrNull() {
  return adminAuthConfigured(getAppContext().config) ? getAuth() : null;
}

// ---- Photos & email (ops) --------------------------------------------------------------------

export async function resendPhotoEmail(form: FormData): Promise<void> {
  const session = await requireAdminOrThrow("ops");
  const ctx = getAppContext();
  const result = await applyPhotoCommand(ctx, { actor: actorOf(session) }, text(form, "photoId"), {
    type: "resend",
    idempotencyKey: newIdempotencyKey(),
    issuedAt: ctx.now().toISOString(),
  });
  if (result.dispatch.length > 0) after(() => dispatchInBackground(ctx, result.dispatch));
  revalidatePath("/admin/photos");
}

export async function fixPhotoEmail(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const session = await requireAdminOrThrow("ops");
    const ctx = getAppContext();
    if (form.get("adult") !== "on") {
      return { ok: false, message: "Confirm the guest is 18 or over" };
    }
    const parsed = parseEmail(text(form, "email"));
    if (!parsed.ok) {
      const why = parsed.reason === "too_long" ? "too long" : parsed.reason;
      return { ok: false, message: `That email address is ${why}` };
    }
    const result = await applyPhotoCommand(
      ctx,
      { actor: actorOf(session) },
      text(form, "photoId"),
      {
        type: "fix_email",
        idempotencyKey: newIdempotencyKey(),
        issuedAt: ctx.now().toISOString(),
        email: parsed.email,
        adultConfirmed: true,
      },
    );
    if (result.dispatch.length > 0) after(() => dispatchInBackground(ctx, result.dispatch));
    revalidatePath("/admin/photos");
    return {
      ok: true,
      message: parsed.suggestion
        ? `Email changed; a new link is being sent. Did they mean ${parsed.suggestion}?`
        : "Email changed; a new link is being sent.",
    };
  } catch (error) {
    return fail(error);
  }
}

export interface PhotoSearchState {
  ok: boolean;
  message: string | null;
  rows: PhotoQueueRow[] | null;
}

/** Search by the guest's full email address. Audited; results masked. */
export async function searchPhotosAction(
  _prev: PhotoSearchState,
  form: FormData,
): Promise<PhotoSearchState> {
  try {
    const session = await requireAdminOrThrow("ops");
    const search = parsePhotoSearch(text(form, "q"));
    if (!search) {
      return { ok: false, message: "Enter the guest's full email address", rows: null };
    }
    return {
      ok: true,
      message: null,
      rows: await searchPhotoQueue(getAppContext(), session, search),
    };
  } catch (error) {
    return { ...fail(error), rows: null };
  }
}

export async function deletePhoto(form: FormData): Promise<void> {
  const session = await requireAdminOrThrow("admin");
  const ctx = getAppContext();
  const photoId = text(form, "photoId");
  await requestPhotoRemoval(ctx, photoId, "admin", actorOf(session));
  after(() => purgeInBackground(ctx, photoId));
  revalidatePath("/admin/photos");
}

// ---- Leads (admin) ---------------------------------------------------------------------------

/** Deletes a tennis entry on the guest's request, keeping a tombstone. */
export async function deleteEntryAction(form: FormData): Promise<void> {
  const session = await requireAdminOrThrow("admin");
  await deleteEntry(getAppContext(), session, text(form, "entryId"));
  revalidatePath("/admin/leads");
}

// ---- Devices (admin) -------------------------------------------------------------------------

export async function createDeviceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const session = await requireAdminOrThrow("admin");
    const kind = text(form, "kind");
    if (!(DEVICE_KINDS as readonly string[]).includes(kind)) {
      return { ok: false, message: "Choose a device kind" };
    }
    const created = await createDevice(getAppContext().sql, {
      slug: text(form, "slug").toLowerCase(),
      kind: kind as DeviceKind,
      label: text(form, "label") || null,
      actor: actorOf(session),
    });
    revalidatePath("/admin/devices");
    return { ok: true, message: "Device created", token: created.token, slug: created.slug };
  } catch (error) {
    return fail(error);
  }
}

export async function rotateDeviceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const session = await requireAdminOrThrow("admin");
    const token = await rotateDeviceToken(
      getAppContext().sql,
      text(form, "deviceId"),
      actorOf(session),
    );
    revalidatePath("/admin/devices");
    return {
      ok: true,
      message: "New token made; the old one has stopped working",
      token,
      slug: text(form, "slug"),
    };
  } catch (error) {
    return fail(error);
  }
}

export async function revokeDeviceAction(form: FormData): Promise<void> {
  const session = await requireAdminOrThrow("admin");
  await revokeDevice(getAppContext().sql, text(form, "deviceId"), actorOf(session));
  revalidatePath("/admin/devices");
}

// ---- Users (admin) ---------------------------------------------------------------------------

/**
 * Adds an admin with a role and a starting password (give it to them in person or by phone).
 * They set up their authenticator app on first sign-in. For an existing login, only the role
 * changes.
 */
export async function addUserAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const session = await requireAdminOrThrow("admin");
    const role = text(form, "role");
    if (!isAdminRole(role)) return { ok: false, message: "Choose a role" };
    const auth = authOrNull();
    const { created } = await createAdminAccount(getAppContext().sql, auth, actorOf(session), {
      email: text(form, "email"),
      role,
      password: password(form, "password") || undefined,
    });
    revalidatePath("/admin/users");
    return {
      ok: true,
      message: created
        ? "Saved. They sign in with this email and password, then set up an authenticator app."
        : auth
          ? "Role saved."
          : "Saved (dev bypass: no login is created).",
    };
  } catch (error) {
    return fail(error);
  }
}

export async function setPasswordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const session = await requireAdminOrThrow("admin");
    const auth = authOrNull();
    if (!auth) return { ok: false, message: "Admin login is not configured" };
    await setAdminPassword(
      getAppContext().sql,
      auth,
      actorOf(session),
      text(form, "email"),
      password(form, "password"),
    );
    revalidatePath("/admin/users");
    return { ok: true, message: "Password set; they were signed out everywhere." };
  } catch (error) {
    return fail(error);
  }
}

export async function resetTwoFactorAction(form: FormData): Promise<void> {
  const session = await requireAdminOrThrow("admin");
  await resetAdminTwoFactor(getAppContext().sql, actorOf(session), text(form, "email"));
  revalidatePath("/admin/users");
}

export async function disableUserAction(form: FormData): Promise<void> {
  const session = await requireAdminOrThrow("admin");
  await disableAdminUser(getAppContext(), session, text(form, "userId"));
  revalidatePath("/admin/users");
}

// ---- Export ----------------------------------------------------------------------------------

export interface ExportState {
  ok: boolean;
  message: string | null;
  /** Where the browser downloads the CSV, once. */
  downloadUrl: string | null;
}

/**
 * Makes a one-time, 5 minute export link and returns it; the form's client component then
 * navigates the browser to it. A `redirect()` here would not work: Next follows it on the
 * server while handling the action, which would use the one-time link up before the browser
 * ever sees it.
 */
export async function createExportAction(_prev: ExportState, form: FormData): Promise<ExportState> {
  try {
    const session = await requireAdminOrThrow("client");
    const dataset = text(form, "dataset");
    if (!isExportDataset(dataset))
      return { ok: false, message: "Unknown dataset", downloadUrl: null };
    const token = await createExportLink(getAppContext(), session, dataset);
    return { ok: true, message: null, downloadUrl: `/api/admin/export/${token}` };
  } catch (error) {
    return { ...fail(error), downloadUrl: null };
  }
}
