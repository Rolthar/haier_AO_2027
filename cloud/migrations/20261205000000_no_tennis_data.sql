-- No tennis data (brief change, 2 Dec 2026). The Photo moment is the only activation that sends
-- or stores guest information. The bench iPads' tennis game collects nothing, and the bench iPads
-- are no longer devices: they have no token, send no heartbeat and call no device API.

-- Tennis entries (names, email addresses, postcodes, opt-ins, prize-draw entries) are deleted
-- with their table. Audit rows that name an entry id stay: they hold no personal data, and the
-- audit log is insert-only.
drop table entries;

-- Tennis consent wording. Only entries pointed at these rows.
delete from consent_texts where activation <> 'photo';
alter table consent_texts drop constraint consent_texts_activation_check;
alter table consent_texts add constraint consent_texts_activation_check
  check (activation in ('photo'));

-- Bench devices. Only station heartbeats write play_stats, so a bench device has none; the delete
-- is there so the foreign key can never block this. Audit rows that name a device id stay.
delete from play_stats where device_id in (select id from devices where kind = 'bench');
delete from devices where kind = 'bench';
alter table devices drop constraint devices_kind_check;
alter table devices add constraint devices_kind_check check (kind in ('station', 'photo'));

-- The entries scope only let a bench iPad send entries.
update devices set scopes = array_remove(scopes, 'entries') where 'entries' = any (scopes);

-- The leads and prize-draw exports are gone. Their one-time links (5 minutes) are long expired;
-- the audit log keeps the record of each export.
delete from export_links where dataset in ('leads', 'prize_draw');
alter table export_links drop constraint export_links_dataset_check;
alter table export_links add constraint export_links_dataset_check
  check (dataset in ('counts', 'delivery'));
