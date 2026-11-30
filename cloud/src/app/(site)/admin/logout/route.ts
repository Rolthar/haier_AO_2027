import { NextResponse } from "next/server";
import { getAuth } from "@/lib/admin/auth.ts";
import { adminAuthConfigured } from "@/lib/config.ts";
import { getAppContext } from "@/lib/context.ts";

export const dynamic = "force-dynamic";

/** Signs out (deletes the session) and returns to the login page. */
export async function POST(request: Request) {
  const { config } = getAppContext();
  const response = NextResponse.redirect(`${config.appBaseUrl}/admin/login`, 303);
  if (adminAuthConfigured(config)) {
    const result = await getAuth().api.signOut({ headers: request.headers, asResponse: true });
    // Pass Better Auth's cookie clearing on to the browser.
    for (const cookie of result.headers.getSetCookie())
      response.headers.append("Set-Cookie", cookie);
  }
  return response;
}
