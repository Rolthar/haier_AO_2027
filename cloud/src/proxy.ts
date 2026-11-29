/**
 * Runs before every matched request:
 * - On the download hostname (the host of DOWNLOAD_BASE_URL, when it has no path, e.g.
 *   `https://p.example.com.au`), `/<token>` is served by `/p/<token>`.
 * - On `/admin`, refreshes the Supabase Auth session cookie.
 */
import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

function downloadHost(): string | null {
  const base = process.env.DOWNLOAD_BASE_URL;
  if (!base) return null;
  try {
    const url = new URL(base);
    return url.pathname === "/" || url.pathname === "" ? url.host : null;
  } catch {
    return null;
  }
}

const PASS_THROUGH = /^\/(_next|api|p|opengraph-image|favicon\.ico)(\/|$)/;

export async function proxy(request: NextRequest) {
  const host = request.headers.get("host");
  const { pathname } = request.nextUrl;
  const dlHost = downloadHost();
  if (dlHost && host === dlHost && !PASS_THROUGH.test(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = `/p${pathname === "/" ? "/" : pathname}`;
    return NextResponse.rewrite(url);
  }

  if (pathname.startsWith("/admin")) {
    const supabaseUrl = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) return NextResponse.next();
    let response = NextResponse.next({ request });
    const supabase = createServerClient(supabaseUrl, anonKey, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    });
    await supabase.auth.getUser();
    return response;
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
