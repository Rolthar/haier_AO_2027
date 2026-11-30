import postgres from "postgres";

/** The connection pool, or a transaction from it. Data functions accept either. */
export type Db = postgres.Sql | postgres.TransactionSql;
export type Sql = postgres.Sql;

export interface CreateSqlOptions {
  max?: number;
}

/**
 * Opens a pool on `DATABASE_URL`. `prepare: false` keeps it working through Neon's pooled
 * (PgBouncer, transaction mode) host as well as a direct connection.
 */
export function createSql(url: string, options: CreateSqlOptions = {}): Sql {
  return postgres(url, {
    max: options.max ?? 5,
    prepare: false,
    idle_timeout: 20,
    connect_timeout: 10,
    query_timeout: 30,
    onnotice: () => {},
    connection: { application_name: "haier-cloud" },
  });
}

/** True for a Postgres unique-constraint violation. */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === "23505"
  );
}
