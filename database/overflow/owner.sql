-- Only on a dedicated Suno archive destination. Provision the restricted
-- suno_archive_writer login separately. No password belongs in this file.
BEGIN;
DO $$
BEGIN
 IF to_regclass('public.pages') IS NOT NULL OR to_regclass('public.veo_event_inbox') IS NOT NULL THEN
  RAISE EXCEPTION 'Dedicated archive database required';
 END IF;
END $$;
CREATE SCHEMA suno_cold;
REVOKE ALL ON SCHEMA suno_cold FROM PUBLIC;
GRANT USAGE ON SCHEMA suno_cold TO suno_archive_writer;
CREATE TABLE suno_cold.objects(
 shard smallint NOT NULL CHECK (shard IN (0,1)),
 locator bytea PRIMARY KEY CHECK(octet_length(locator)=32),
 envelope bytea NOT NULL CHECK(octet_length(envelope) BETWEEN 64 AND 1048576)
);
CREATE VIEW suno_cold.capacity AS SELECT pg_database_size(current_database()) AS bytes;
CREATE FUNCTION suno_cold.limit_growth() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtext('suno_cold.write')) OR
    pg_database_size(current_database()) + octet_length(NEW.envelope) + 1048576 >= 350000000 THEN
  RAISE EXCEPTION 'Suno archive capacity unavailable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_growth BEFORE INSERT ON suno_cold.objects FOR EACH ROW EXECUTE FUNCTION suno_cold.limit_growth();
REVOKE ALL ON ALL TABLES IN SCHEMA suno_cold FROM PUBLIC,suno_archive_writer;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA suno_cold FROM PUBLIC,suno_archive_writer;
GRANT SELECT ON suno_cold.capacity TO suno_archive_writer;
GRANT INSERT,SELECT ON suno_cold.objects TO suno_archive_writer;
COMMIT;
