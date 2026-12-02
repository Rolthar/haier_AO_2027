-- No game station devices (product owner, 2 Dec 2026). Precision and Rally run entirely on their
-- own local servers and never call the cloud: no token, no heartbeat, no play counts. Their play
-- counts live only in each station's local SQLite. The Photo Pi is the only device.

-- Daily play counts and top scores, which only station heartbeats wrote. No names, so nothing to
-- keep.
drop table play_stats;

-- Station devices. Their tokens only had the heartbeat scope, so no photo points at one; if one
-- ever did, the photos foreign key stops this delete and the whole migration rolls back. Audit
-- rows that name a device id stay: they hold no personal data, and the audit log is insert-only.
-- The Photo Pi's row, scopes (heartbeat, photos) and last heartbeat are untouched.
delete from devices where kind = 'station';
alter table devices drop constraint devices_kind_check;
alter table devices add constraint devices_kind_check check (kind in ('photo'));
