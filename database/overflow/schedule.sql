-- Install after both projects have been verified and backed up.
-- Register the schedule without switching on data movement.
BEGIN;
DO $guard$
BEGIN
 IF EXISTS(SELECT 1 FROM cron.job WHERE jobname='suno-history-overflow'
            OR command ILIKE '%suno_history.overflow_tick%') THEN
  RAISE EXCEPTION 'Review the existing overflow schedule';
 END IF;
 IF NOT EXISTS(SELECT FROM suno_history.overflow_policy WHERE singleton AND NOT enabled) THEN
  RAISE EXCEPTION 'Disable movement before installing the schedule';
 END IF;
 PERFORM suno_history.archive_secret();
 IF (SELECT count(DISTINCT shard) FROM suno_history.remote_capacity WHERE bytes>0 AND bytes+2097152<350000000)<>2 THEN
  RAISE EXCEPTION 'Destination unavailable or full';
 END IF;
END $guard$;
SELECT cron.schedule('suno-history-overflow','* * * * *',
 $job$SET statement_timeout='20s'; SELECT suno_history.overflow_tick();$job$);
COMMIT;
