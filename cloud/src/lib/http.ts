/** Helpers for the JSON route handlers. Errors always use the shared `ApiError` shape. */
import type { ApiError } from "@haier/shared";
import type { z } from "zod";
import { safeEqual } from "./crypto.ts";
import { AppError } from "./errors.ts";
import { logError } from "./log.ts";

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof AppError) {
    if (error.status >= 500) logError("Request failed", error);
    const body: ApiError = { error: { code: error.code, message: error.message } };
    return json(body, error.status);
  }
  logError("Request failed", error);
  const body: ApiError = { error: { code: "internal", message: "Internal error" } };
  return json(body, 500);
}

/** Bodies above this are refused before parsing (device bodies are a few kilobytes). */
const MAX_BODY_BYTES = 256 * 1024;

export async function readJson<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<z.output<S>> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new AppError("bad_request", "Body too large");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AppError("bad_request", "Body is not valid JSON");
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
    throw new AppError("bad_request", `${where}${issue?.message ?? "Invalid body"}`);
  }
  return parsed.data;
}

/** Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. Without a secret, nothing passes. */
export function checkCronSecret(request: Request, secret: string | undefined): void {
  const header = request.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(header, `Bearer ${secret}`)) {
    throw new AppError("unauthorized", "Bad cron secret");
  }
}
