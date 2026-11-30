/**
 * `pnpm --filter @haier/cloud auth:schema`: prints the SQL Better Auth needs for our config, by
 * asking Better Auth to plan its migration against an empty in-process Postgres (PGlite). Used to
 * write the auth tables migration; run it again after a Better Auth upgrade and compare.
 */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { getMigrations } from "better-auth/db/migration";
import { authOptions } from "../src/lib/admin/auth-config.ts";
import { createSql } from "../src/lib/db.ts";

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
await server.start();
const { port } = (
  server as unknown as { server: { address(): { port: number } } }
).server.address();
const sql = createSql(`postgres://postgres@127.0.0.1:${port}/postgres`, { max: 1 });
try {
  const options = authOptions({ sql, secret: "schema-only", baseURL: "http://localhost:3000" });
  const { compileMigrations } = await getMigrations(options);
  console.log(await compileMigrations());
} finally {
  await sql.end({ timeout: 1 });
  await server.stop();
  await db.close();
}
