import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/admin/session.ts";
import { supabaseAuthConfigured } from "@/lib/config.ts";
import { getAppContext } from "@/lib/context.ts";

export const dynamic = "force-dynamic";

export async function POST() {
  const { config } = getAppContext();
  if (supabaseAuthConfigured(config)) {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
  }
  return NextResponse.redirect(`${config.appBaseUrl}/admin/login`, 303);
}
