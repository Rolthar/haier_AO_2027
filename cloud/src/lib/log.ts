/**
 * Error logging without personal data. Whole error objects can carry query parameters or rows
 * (postgres errors include `detail` and `parameters`), so only the code and message are printed.
 * Postgres messages name constraints, not values. Email addresses are never logged in full: use
 * `maskEmail` when one must appear. If Sentry is added, also scrub email addresses and link
 * tokens in `beforeSend`.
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
