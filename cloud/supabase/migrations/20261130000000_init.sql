-- Haier Performance Lab cloud schema (docs/PLAN.md, "Data model").
--
-- The app connects as the database owner through DATABASE_URL. Row level security is turned on
-- for every table with no policies, so Supabase's public API keys (PostgREST) can read nothing.
--
-- Deleting personal data clears the personal fields and sets deleted_at, but keeps the row id,
-- so a device re-sending an old record can never bring it back.

-- Devices: one per station, Photo Pi and bench iPad. The bearer token is stored as a SHA-256 hash.
create table devices (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  kind text not null check (kind in ('station', 'photo', 'bench')),
  label text,
  token_hash text not null unique,
  scopes text[] not null,
  created_at timestamptz not null default now(),
  created_by text,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  last_status jsonb
);

-- Consent wording shown on the devices. Devices send the version label; the cloud links it here.
create table consent_texts (
  id uuid primary key default gen_random_uuid(),
  activation text not null check (activation in ('photo', 'tennis')),
  purpose text not null check (purpose in ('delivery', 'marketing', 'guardian')),
  version text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  body text not null,
  created_at timestamptz not null default now(),
  unique (activation, purpose, version)
);

-- Photos. The id and the first download token come from the Photo Pi.
create table photos (
  id uuid primary key,
  device_id uuid not null references devices (id),
  captured_at timestamptz not null,
  -- Null for QR-only guests, and cleared on deletion.
  phone_e164 text,
  adult_confirmed boolean not null,
  minor_in_photo boolean not null,
  consent_version text not null,
  consent_text_id uuid references consent_texts (id),
  frame_version text not null,
  storage_path text not null unique,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes integer not null check (bytes > 0),
  status text not null default 'registered' check (status in ('registered', 'uploaded', 'deleted')),
  -- Hash of the token the next download link will use (the Pi's token, or a new one after Fix number).
  link_token_hash text not null unique,
  -- That token in plain text, kept only until "complete" puts it in the SMS. Null for QR-only guests.
  link_token_pending text,
  registered_at timestamptz not null default now(),
  uploaded_at timestamptz,
  delete_after timestamptz not null,
  delete_requested_at timestamptz,
  delete_reason text check (delete_reason in ('guest_delete', 'not_mine', 'admin', 'retention')),
  -- Set by "Not your photo?", for ops to follow up.
  flagged_at timestamptz,
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  check (phone_e164 is null or adult_confirmed)
);
create index photos_device_registered_idx on photos (device_id, registered_at desc);
create index photos_registered_at_idx on photos (registered_at desc);
create index photos_captured_at_idx on photos (captured_at);
create index photos_due_for_deletion_idx on photos (delete_after) where deleted_at is null;
create index photos_delete_requested_idx on photos (delete_requested_at)
  where delete_requested_at is not null and deleted_at is null;
create index photos_flagged_idx on photos (flagged_at) where flagged_at is not null;

-- Download links. The token is stored as a SHA-256 hash.
create table download_links (
  id uuid primary key default gen_random_uuid(),
  photo_id uuid not null references photos (id),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoke_reason text check (revoke_reason in ('fix_number', 'guest_delete', 'not_mine', 'admin', 'retention')),
  open_count integer not null default 0,
  last_opened_at timestamptz
);
create index download_links_photo_idx on download_links (photo_id);
-- At most one live link per photo.
create unique index download_links_one_active_idx on download_links (photo_id) where revoked_at is null;

-- The SMS outbox. Sent straight after upload, then swept every minute with FOR UPDATE SKIP LOCKED.
create table messages (
  id uuid primary key default gen_random_uuid(),
  -- Insertion order, for "the latest message of a photo" when timestamps tie.
  seq bigint generated always as identity unique,
  idempotency_key text not null unique,
  photo_id uuid references photos (id),
  link_id uuid references download_links (id),
  -- E.164 number. Cleared, with the body, when the photo is deleted.
  to_address text,
  body text,
  status text not null default 'queued'
    check (status in ('queued', 'sent', 'delivered', 'failed', 'cancelled')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  give_up_at timestamptz not null,
  created_by text not null,
  provider text,
  provider_message_id text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  delivered_at timestamptz,
  failed_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
create index messages_due_idx on messages (next_attempt_at) where status = 'queued';
create unique index messages_provider_id_idx on messages (provider_message_id)
  where provider_message_id is not null;
create index messages_photo_idx on messages (photo_id, created_at desc);
create index messages_to_sent_idx on messages (to_address, sent_at) where sent_at is not null;
create index messages_sent_at_idx on messages (sent_at) where sent_at is not null;
create index messages_created_at_idx on messages (created_at desc);

-- Fix number and Resend commands, keyed by the idempotency key the Pi (or admin) made.
create table photo_commands (
  idempotency_key uuid primary key,
  photo_id uuid not null references photos (id),
  type text not null check (type in ('fix_number', 'resend')),
  actor text not null,
  issued_at timestamptz,
  applied_at timestamptz not null default now(),
  message_id uuid references messages (id)
);
create index photo_commands_photo_idx on photo_commands (photo_id, applied_at desc);

-- Tennis entries from the bench iPads. Only sent with a marketing opt-in or a prize-draw entry.
create table entries (
  id uuid primary key,
  device_id uuid not null references devices (id),
  first_name text,
  email text,
  postcode text,
  appliance text,
  adult_confirmed boolean not null,
  consent_marketing boolean not null,
  prize_draw_entry boolean not null default false,
  consent_version text not null,
  consent_text_id uuid references consent_texts (id),
  created_at_device timestamptz not null,
  received_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (consent_marketing or prize_draw_entry or deleted_at is not null)
);
create index entries_received_at_idx on entries (received_at desc);
create index entries_created_at_device_idx on entries (created_at_device);
create index entries_leads_idx on entries (created_at_device)
  where (consent_marketing or prize_draw_entry) and deleted_at is null;
create index entries_device_idx on entries (device_id);

-- Game plays per station per day, from heartbeats. Counts and top scores, never names.
create table play_stats (
  device_id uuid not null references devices (id),
  day date not null,
  station text not null check (station in ('precision', 'rally')),
  plays integer not null check (plays >= 0),
  top_scores jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key (device_id, day)
);
create index play_stats_day_idx on play_stats (day);

-- Admin users: the email allowlist for Supabase Auth, with a role.
create table admin_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  role text not null check (role in ('client', 'ops', 'admin')),
  created_at timestamptz not null default now(),
  created_by text,
  disabled_at timestamptz
);

-- One-time, short-lived CSV export links.
create table export_links (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  dataset text not null check (dataset in ('leads', 'counts', 'sms')),
  created_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index export_links_expires_idx on export_links (expires_at);

-- Audit log. Insert-only: a trigger refuses every update, delete and truncate.
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  target_type text,
  target_id text,
  detail jsonb not null default '{}'
);
create index audit_log_at_idx on audit_log (at desc);
create index audit_log_action_idx on audit_log (action, at desc);
create index audit_log_target_idx on audit_log (target_type, target_id);

create function audit_log_insert_only() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is insert-only';
end;
$$;

create trigger audit_log_no_update_delete
  before update or delete on audit_log
  for each row execute function audit_log_insert_only();

create trigger audit_log_no_truncate
  before truncate on audit_log
  for each statement execute function audit_log_insert_only();

alter table devices enable row level security;
alter table consent_texts enable row level security;
alter table photos enable row level security;
alter table download_links enable row level security;
alter table messages enable row level security;
alter table photo_commands enable row level security;
alter table entries enable row level security;
alter table play_stats enable row level security;
alter table admin_users enable row level security;
alter table export_links enable row level security;
alter table audit_log enable row level security;
