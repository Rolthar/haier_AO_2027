/**
 * Runs before every matched request:
 * - On the download hostname (the host of DOWNLOAD_BASE_URL, when it has no path, e.g.
 *   `https://p.example.com.au`), `/<token>` is served by `/p/<token>`, with the download page's
 *   noindex, no-referrer and no-store headers. (next.config.ts headers match the original path,
 *   not the rewritten one, so they are set here.)
 * - On the play hostname (the host of PLAY_BASE_URL), `/` is served by `/play`, so the bench
 *   iPads' Home Screen URL is just `https://play.<domain>/`.
 * - On `/play` (either way), the kiosk headers: a CSP that lets only the game be framed
 *   (TENNIS_GAME_URL), no-store and noindex. Read at request time, so changing TENNIS_GAME_URL
 *   needs no rebuild.
 * - `/game/*` (a self-hosted PlayCanvas export) is a 404 on the admin host: see `gameServedOn`.
 */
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

const PASS_THROUGH =
  /^\/(_next|api|p|opengraph-image[\w-]*|favicon\.ico|haier-ao-lockup\.png)(\/|$)/;
const PATH_BASE = "https://path.invalid";

/**
 * The CSP source for the game: its origin for an absolute URL on another site, `'self'` for a path
 * on this site (a PlayCanvas export under `cloud/public/game/`), or null when unset or unusable.
 */
export function gameCspSource(raw: string | undefined): string | null {
  const gameUrl = raw?.trim();
  if (!gameUrl) return null;
  if (/^\/(?![/\\])/.test(gameUrl)) {
    // Must still resolve to this origin: the URL parser drops tabs and newlines, so `/<tab>/x`
    // is `//x`. The same rule as the kiosk's own check (tennis-wrapper/src/config.ts).
    return origin(new URL(gameUrl, PATH_BASE).toString()) === PATH_BASE ? "'self'" : null;
  }
  const game = origin(gameUrl);
  return game && /^https?:/.test(game) ? game : null;
}

/**
 * The `/play` response headers.
 * - CSP: only the game may be framed. `connect-src` allows the reload probe: `/api/v1/health` and
 *   a `HEAD` to the game URL.
 * - `no-store`: every reload after a game fetches the page fresh, so a new deploy or a changed
 *   TENNIS_GAME_URL reaches the iPads at the next guest, never a stale cached copy.
 * - Referrer-Policy is the site-wide `no-referrer` (next.config.ts); the game iframe overrides it
 *   with `strict-origin`, so the game host sees our origin and nothing else.
 */
export function playHeaders(gameUrl: string | undefined): Record<string, string> {
  const game = gameCspSource(gameUrl);
  const connect = game && game !== "'self'" ? `'self' ${game}` : "'self'";
  return {
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": `frame-src ${game ?? "'none'"}; connect-src ${connect}`,
  };
}

function isGamePath(pathname: string): boolean {
  return pathname === "/game" || pathname.startsWith("/game/");
}

/**
 * A self-hosted PlayCanvas export (`public/game/`) is someone else's script running on whichever
 * origin serves it. It is not served on the admin host, where it would run next to the admin
 * session, when the play host is a separate one. (Without PLAY_BASE_URL, or when both are one
 * host, as in local development, it is served everywhere.)
 */
export function gameServedOn(
  host: string | null,
  playHost: string | null,
  adminHost: string | null,
): boolean {
  return !(playHost && adminHost && adminHost !== playHost && host === adminHost);
}

function withHeaders(response: NextResponse, headers: Record<string, string>): NextResponse {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export function proxy(request: NextRequest) {
  const host = request.headers.get("host");
  const { pathname } = request.nextUrl;

  const dlHost = bareHost(process.env.DOWNLOAD_BASE_URL);
  if (dlHost && host === dlHost && !PASS_THROUGH.test(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = `/p${pathname === "/" ? "/" : pathname}`;
    return withHeaders(NextResponse.rewrite(url), {
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
    });
  }

  const playHost = bareHost(process.env.PLAY_BASE_URL);
  if (isGamePath(pathname) && !gameServedOn(host, playHost, bareHost(process.env.APP_BASE_URL))) {
    return new NextResponse(null, { status: 404 });
  }
  if (playHost && host === playHost && pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/play";
    return withHeaders(NextResponse.rewrite(url), playHeaders(process.env.TENNIS_GAME_URL));
  }
  if (pathname === "/play" || pathname.startsWith("/play/")) {
    return withHeaders(NextResponse.next(), playHeaders(process.env.TENNIS_GAME_URL));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
