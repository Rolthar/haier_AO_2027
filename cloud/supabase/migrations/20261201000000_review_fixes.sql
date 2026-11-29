-- Review fixes: SMS outcome lookups, link rotation on Resend, prize-draw export, ops alerts,
-- and Supabase API hardening.

-- The reference (custom_string) of an attempt whose outcome was lost (timeout, abort, 5xx). The
-- next attempt looks it up at the provider before sending again.
alter table messages add column unknown_reference text;

-- Resend now makes a new link (the message body, with its token, is cleared once sent).
alter table download_links drop constraint download_links_revoke_reason_check;
alter table download_links add constraint download_links_revoke_reason_check
  check (revoke_reason in ('fix_number', 'resend', 'guest_delete', 'not_mine', 'admin', 'retention'));

-- Prize-draw entries are their own dataset (admin only).
alter table export_links drop constraint export_links_dataset_check;
alter table export_links add constraint export_links_dataset_check
  check (dataset in ('leads', 'prize_draw', 'counts', 'sms'));

-- Alerts sent to the ops phone (at most one SMS an hour) and shown as an admin banner.
create table ops_alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  message text not null,
  created_at timestamptz not null default now(),
  sms_attempted boolean not null default false,
  sent_at timestamptz,
  error text
);
create index ops_alerts_created_at_idx on ops_alerts (created_at desc);
alter table ops_alerts enable row level security;

-- Supabase's API roles get nothing in public: the app connects as the owner through
-- DATABASE_URL, and RLS with no policies is a second lock. Skipped where the roles don't exist
-- (plain Postgres, PGlite).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon')
     and exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
    execute 'revoke all on all sequences in schema public from anon, authenticated';
    execute 'revoke all on all functions in schema public from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on tables from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on sequences from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on functions from anon, authenticated';
  end if;
end;
$$;
