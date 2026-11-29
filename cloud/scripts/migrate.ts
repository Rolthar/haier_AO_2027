/** `pnpm --filter @haier/cloud db:migrate`: applies the SQL migrations to DATABASE_URL. */
import { createSql } from "../src/lib/db.ts";
import { migrate } from "../src/lib/migrate.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set (see cloud/.env.example)");
  process.exit(1);
}

const sql = createSql(url, { max: 1 });
try {
  const applied = await migrate(sql);
  console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date");
} finally {
  await sql.end();
}
