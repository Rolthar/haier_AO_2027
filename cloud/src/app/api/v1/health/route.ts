export const dynamic = "force-dynamic";

/**
 * `GET /api/v1/health`: 200 `{ok:true}` while the app is up. No auth and no detail; the tennis
 * wrapper's connectivity check needs a 2xx before it reloads.
 */
export function GET() {
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
