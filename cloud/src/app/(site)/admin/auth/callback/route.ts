import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/admin/session.ts";
import { supabaseAuthConfigured } from "@/lib/config.ts";
import { getAppContext } from "@/lib/context.ts";

export const dynamic = "force-dynamic";

/** The magic link lands here: exchange it for a session, then go on to MFA. */
export async function GET(request: Request) {
  const { config } = getAppContext();
  const url = new URL(request.url);
  const base = config.appBaseUrl;
  if (!supabaseAuthConfigured(config)) return NextResponse.redirect(`${base}/admin/login`);
  const supabase = await createSupabaseServerClient();
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  const { error } = code
    ? await supabase.auth.exchangeCodeForSession(code)
    : tokenHash && type
      ? await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
      : { error: new Error("missing code") };
  if (error) return NextResponse.redirect(`${base}/admin/login?reason=link`);
  return NextResponse.redirect(`${base}/admin/mfa`);
}
