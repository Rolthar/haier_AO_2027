/**
 * Error logging without personal data. Whole error objects can carry query parameters or rows
 * (postgres errors include `detail` and `parameters`), so only the code and message are printed.
 * Postgres messages name constraints, not values. If Sentry is added, also scrub phone numbers,
 * emails, link tokens and the `/api/webhooks/clicksend/<secret>` path in `beforeSend`.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return `${typeof code === "string" ? `${code} ` : ""}${error.name}: ${error.message}`.slice(
      0,
      300,
    );
  }
  return typeof error === "string" ? error.slice(0, 300) : "unknown error";
}

export function logError(context: string, error: unknown): void {
  console.error(`${context}: ${describeError(error)}`);
}
