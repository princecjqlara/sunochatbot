-- For a dedicated SECOND Suno project only. Never install on Core.
BEGIN;
DO $$
BEGIN
 IF to_regclass('public.veo_event_inbox') IS NOT NULL OR to_regclass('public.pages') IS NOT NULL THEN
  RAISE EXCEPTION 'A standalone Suno history project is required';
 END IF;
END $$;
CREATE TABLE public.suno_encrypted_history_v1(
 lookup text PRIMARY KEY CHECK (lookup ~ '^[0-9a-f]{64}$'),
 ciphertext text NOT NULL CHECK (length(ciphertext) BETWEEN 40 AND 180000 AND ciphertext ~ '^[A-Za-z0-9_-]+$')
);
ALTER TABLE public.suno_encrypted_history_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.suno_encrypted_history_v1 FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.suno_encrypted_history_v1 TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
