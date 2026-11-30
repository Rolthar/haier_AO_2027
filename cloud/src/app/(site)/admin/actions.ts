"use server";

/**
 * Admin server actions. Each one checks the session and role itself, and every change is written
 * to the audit log by the function it calls.
 */
import { parsePhone } from "@haier/shared";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createExportLink, isExportDataset } from "@/lib/admin/exports.ts";
import {
  deleteEntry,
  disableAdminUser,
  findAdminRole,
  type PhotoQueueRow,
  parsePhotoSearch,
  searchPhotoQueue,
  upsertAdminUser,
} from "@/lib/admin/queries.ts";
import { actorOf, isAdminRole } from "@/lib/admin/roles.ts";
import { createSupabaseServerClient, requireAdminOrThrow } from "@/lib/admin/session.ts";
import { audit } from "@/lib/audit.ts";
import { getAppContext } from "@/lib/context.ts";
import {
  createDevice,
  DEVICE_KINDS,
  type DeviceKind,
  revokeDevice,
  rotateDeviceToken,
} from "@/lib/devices.ts";
import { purgeInBackground } from "@/lib/download.ts";
import { AppError } from "@/lib/errors.ts";
import { logError } from "@/lib/log.ts";
import { applyPhotoCommand, newIdempotencyKey, requestPhotoRemoval } from "@/lib/photos.ts";
import { dispatchInBackground } from "@/lib/sms/outbox.ts";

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

// ---- Login -----------------------------------------------------------------------------------

export async function sendMagicLink(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = getAppContext();
  const email = text(form, "email").toLowerCase();
  const done: ActionState = {
    ok: true,
    message: "If this email is on the admin list, a sign-in link is on its way.",
  };
  if (!email) return { ok: false, message: "Enter your email" };
  try {
    const role = await findAdminRole(ctx, email);
    if (!role) return done;
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: `${ctx.config.appBaseUrl}/admin/auth/callback`,
        shouldCreateUser: true,
      },
    });
    if (error) {
      logError("Magic link failed", error);
      return { ok: false, message: "Could not send the link. Try again in a minute." };
    }
    await audit(ctx.sql, { actor: `admin:${email}`, action: "admin.login_link" });
    return done;
  } catch (error) {
    return fail(error);
  }
}

// ---- Photos & SMS (ops) ----------------------------------------------------------------------

export async function resendPhotoSms(form: FormData): Promise<void> {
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

export async function fixPhotoNumber(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const session = await requireAdminOrThrow("ops");
    const ctx = getAppContext();
    if (form.get("adult") !== "on") {
      return { ok: false, message: "Confirm the guest is 18 or over" };
    }
    const parsed = parsePhone(text(form, "phone"));
    if (!parsed.ok)
      return { ok: false, message: `That number is ${parsed.reason.replace("_", " ")}` };
    const result = await applyPhotoCommand(
      ctx,
      { actor: actorOf(session) },
      text(form, "photoId"),
      {
        type: "fix_number",
        idempotencyKey: newIdempotencyKey(),
        issuedAt: ctx.now().toISOString(),
        phoneE164: parsed.e164,
        adultConfirmed: true,
      },
    );
    if (result.dispatch.length > 0) after(() => dispatchInBackground(ctx, result.dispatch));
    revalidatePath("/admin/photos");
    return { ok: true, message: "Number changed; a new link is being sent." };
  } catch (error) {
    return fail(error);
  }
}

export interface PhotoSearchState {
  ok: boolean;
  message: string | null;
  rows: PhotoQueueRow[] | null;
}

/** Search by full number or last 3 digits. Audited; results masked. */
export async function searchPhotosAction(
  _prev: PhotoSearchState,
  form: FormData,
): Promise<PhotoSearchState> {
  try {
    const session = await requireAdminOrThrow("ops");
    const search = parsePhotoSearch(text(form, "q"));
    if (!search) {
      return { ok: false, message: "Enter a full mobile number or the last 3 digits", rows: null };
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

export async function addUserAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const session = await requireAdminOrThrow("admin");
    const role = text(form, "role");
    if (!isAdminRole(role)) return { ok: false, message: "Choose a role" };
    await upsertAdminUser(getAppContext(), session, text(form, "email"), role);
    revalidatePath("/admin/users");
    return { ok: true, message: "Saved. They can now sign in with a magic link and set up MFA." };
  } catch (error) {
    return fail(error);
  }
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
 * Makes a one-time, 5-minute export link and returns it; the form's client component then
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
