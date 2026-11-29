/**
 * Runs before every matched request:
 * - On the download hostname (the host of DOWNLOAD_BASE_URL, when it has no path, e.g.
 *   `https://p.example.com.au`), `/<token>` is served by `/p/<token>`, with the download page's
 *   noindex, no-referrer and no-store headers. (next.config.ts headers match the original path,
 *   not the rewritten one, so they are set here.)
 * - On the play hostname (the host of PLAY_BASE_URL), `/` is served by `/play`, so the bench
 *   iPads' Home Screen URL is `https://play.<domain>/?device=bench-1&k=<token>`.
 * - On `/play` (either way), the kiosk headers: no referrer (the URL carries the device token),
 *   no-store, and a CSP that only lets the game origin (TENNIS_GAME_URL) be framed. Read at
 *   request time, so changing TENNIS_GAME_URL needs no rebuild.
 * - On `/admin`, refreshes the Supabase Auth session cookie.
 */
import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

function bareHost(base: string | undefined): string | null {
  if (!base) return null;
  try {
    const url = new URL(base);
    return url.pathname === "/" || url.pathname === "" ? url.host : null;
  } catch {
    return null;
  }
}

function origin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const PASS_THROUGH = /^\/(_next|api|p|opengraph-image[\w-]*|favicon\.ico)(\/|$)/;

/** The `/play` response headers. */
export function playHeaders(gameUrl: string | undefined): Record<string, string> {
  const game = origin(gameUrl);
  return {
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": game
      ? `frame-src ${game}; connect-src 'self' ${game}`
      : "frame-src 'none'; connect-src 'self'",
  };
}

function withHeaders(response: NextResponse, headers: Record<string, string>): NextResponse {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export async function proxy(request: NextRequest) {
  const host = request.headers.get("host");
  const { pathname } = request.nextUrl;

  const dlHost = bareHost(process.env.DOWNLOAD_BASE_URL);
  if (dlHost && host === dlHost && !PASS_THROUGH.test(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = `/p${pathname === "/" ? "/" : pathname}`;
    return withHeaders(NextResponse.rewrite(url), {
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    });
  }

  const playHost = bareHost(process.env.PLAY_BASE_URL);
  if (playHost && host === playHost && pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/play";
    return withHeaders(NextResponse.rewrite(url), playHeaders(process.env.TENNIS_GAME_URL));
  }
  if (pathname === "/play" || pathname.startsWith("/play/")) {
    return withHeaders(NextResponse.next(), playHeaders(process.env.TENNIS_GAME_URL));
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
