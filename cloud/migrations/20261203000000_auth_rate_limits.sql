-- Better Auth rate limits stored in Postgres, so they hold across Vercel instances
-- (rateLimit.storage = "database"). Generated with `pnpm --filter @haier/cloud auth:schema`.

create table "auth_rate_limits" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
