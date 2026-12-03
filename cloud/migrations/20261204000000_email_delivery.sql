-- Photo delivery by email (Resend) instead of SMS (ClickSend). The photo is attached to the email,
-- with a link to the download page.

-- Photos carry the guest's email address (normalised, lower case) instead of a phone number.
-- Phone numbers are dropped: a photo registered but not yet uploaded under the SMS flow gets no
-- message when it completes (it has no address); Fix email can still give it one.
alter table photos add column email text;
alter table photos drop constraint if exists photos_check;
alter table photos drop column phone_e164;
alter table photos add constraint photos_email_adult_check check (email is null or adult_confirmed);

-- Messages: `to_address` is now an email address and `body` the download link (with its token);
-- the email itself is built at send time. Queued SMS are cancelled and their number and text
-- cleared: they will never be sent.
update messages set status = 'cancelled', to_address = null, body = null, locked_until = null,
  updated_at = now()
where status = 'queued';

alter table messages add column bounced_at timestamptz;
alter table messages drop constraint messages_status_check;
alter table messages add constraint messages_status_check
  check (status in ('queued', 'sent', 'delivered', 'bounced', 'failed', 'cancelled'));
-- Resend's idempotency key (one per message, kept 24 hours) replaces looking a lost attempt up.
alter table messages drop column unknown_reference;
create index messages_bounced_at_idx on messages (bounced_at) where bounced_at is not null;

-- Fix number becomes Fix email.
alter table download_links drop constraint download_links_revoke_reason_check;
update download_links set revoke_reason = 'fix_email' where revoke_reason = 'fix_number';
alter table download_links add constraint download_links_revoke_reason_check
  check (revoke_reason in ('fix_email', 'resend', 'guest_delete', 'not_mine', 'admin', 'retention'));

alter table photo_commands drop constraint photo_commands_type_check;
update photo_commands set type = 'fix_email' where type = 'fix_number';
alter table photo_commands add constraint photo_commands_type_check
  check (type in ('fix_email', 'resend'));

-- The SMS delivery export is now the email delivery export.
alter table export_links drop constraint export_links_dataset_check;
update export_links set dataset = 'delivery' where dataset = 'sms';
alter table export_links add constraint export_links_dataset_check
  check (dataset in ('leads', 'prize_draw', 'counts', 'delivery'));

-- Ops alerts go by email (OPS_ALERT_EMAIL), at most one an hour.
alter table ops_alerts rename column sms_attempted to email_attempted;
update ops_alerts set kind = 'email_paused' where kind = 'sms_paused';
update ops_alerts set kind = 'email_auth_failed' where kind = 'sms_auth_failed';
