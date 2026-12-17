-- PostgreSQL 17. Install only through scripts/configure-suno-history.mjs.
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='45s';
SET LOCAL max_parallel_maintenance_workers=0;
SET LOCAL maintenance_work_mem='12MB';
SET LOCAL search_path=public,pg_catalog;
DO $guard$
BEGIN
 IF current_setting('suno.history_upgrade',true) IS DISTINCT FROM 'verified' AND
    (EXISTS(TABLE public.veo_calendar_messages) OR EXISTS(TABLE public.veo_event_inbox)) THEN
  RAISE EXCEPTION 'Use the guarded Suno history installer';
 END IF;
END $guard$;

-- VEO access, collection, queue and working index optimizations.

-- Successful live scopes already include the suspension check. Keep the
-- canonical permission function; only denied scopes need the detailed reason.
-- Replace the body in place to preserve its OID, owner, grants and settings.
DO $migration$
DECLARE source text;definition text;replacement text;expected text;
BEGIN
 SELECT prosrc INTO source FROM pg_proc WHERE oid='public.veo_access_context(uuid)'::regprocedure;
 replacement:=$body$DECLARE scoped jsonb;suspended jsonb;BEGIN
 scoped:=veo_scope(p_actor);
 IF scoped IS NOT NULL THEN RETURN scoped;END IF;
 suspended:=veo_member_suspension(p_actor);
 IF suspended IS NOT NULL THEN RETURN jsonb_build_object('suspension',suspended,'user_id',p_actor);END IF;
 RETURN NULL;
END $body$;
 IF regexp_replace(source,'\s','','g')=regexp_replace(replacement,'\s','','g') THEN RETURN;END IF;
 expected:=$old$DECLARE suspended jsonb;BEGIN
 suspended:=veo_member_suspension(p_actor);
 IF suspended IS NOT NULL THEN RETURN jsonb_build_object('suspension',suspended,'user_id',p_actor);END IF;
 RETURN veo_scope(p_actor);
END $old$;
 IF regexp_replace(source,'\s','','g')<>regexp_replace(expected,'\s','','g') THEN
  RAISE EXCEPTION 'Unexpected access context implementation; preserve it for review';
 END IF;
 definition:=pg_get_functiondef('public.veo_access_context(uuid)'::regprocedure);
 EXECUTE replace(definition,source,replacement);
END $migration$;



-- Read the authorized event history once instead of scanning the inbox once
-- per Page. Keep the canonical live scope and the existing report fields.
DO $migration$
DECLARE source text;definition text;replacement text;
BEGIN
 SELECT prosrc INTO source FROM pg_proc WHERE oid='public.veo_collection_status(uuid)'::regprocedure;
 replacement:=$body$DECLARE scope jsonb;result jsonb;BEGIN
 scope:=veo_scope(p_actor);IF scope->>'launch_at' IS NULL THEN RAISE EXCEPTION 'Workspace access required' USING ERRCODE='42501';END IF;
 WITH accessible AS MATERIALIZED(
  SELECT p.id FROM pages p WHERE p.id IN(SELECT value::uuid FROM jsonb_array_elements_text(scope->'page_ids'))
 ), totals AS MATERIALIZED(
  SELECT i.page_id,max(i.received_at) last_event_at,max(i.received_at) FILTER(WHERE i.status='done') last_processed_at,
   count(*) FILTER(WHERE i.status<>'done') pending,count(*) FILTER(WHERE i.status<>'done' AND i.last_error IS NOT NULL) errors,
   min(i.received_at) FILTER(WHERE i.status<>'done') oldest_pending_at
  FROM veo_event_inbox i WHERE i.page_id IN(SELECT id FROM accessible) GROUP BY i.page_id
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('page_id',p.id,'last_event_at',e.last_event_at,'last_processed_at',e.last_processed_at,
  'pending',coalesce(e.pending,0),'errors',coalesce(e.errors,0),'oldest_pending_at',e.oldest_pending_at,
  'identity_sync_at',s.last_checked_at,'identity_sync_error',s.last_error,
  'coverage','Live Facebook events plus automatic, resumable identity reconciliation. Historical messages and sales are not imported.')),'[]') INTO result
 FROM accessible p LEFT JOIN veo_contact_identity_sync s ON s.page_id=p.id LEFT JOIN totals e ON e.page_id=p.id;
 RETURN result;
END $body$;
 IF regexp_replace(source,'\s','','g')=regexp_replace(replacement,'\s','','g') THEN RETURN;END IF;
 -- Fingerprint of the original 202611130006 report body, whitespace removed.
 IF md5(regexp_replace(source,'\s','','g'))<>'2c3f85f31c74fd960b602d225ae170e6' THEN
  RAISE EXCEPTION 'Unexpected collection report implementation; preserve it for review';
 END IF;
 definition:=pg_get_functiondef('public.veo_collection_status(uuid)'::regprocedure);
 EXECUTE replace(definition,source,replacement);
END $migration$;



-- The route sort used to call the full discipline/permission/membership
-- predicate for every account, including staff who cannot receive an offer.
-- Apply its cheap necessary conditions first, then keep the canonical guard.
DO $migration$
DECLARE source text;definition text;eligibility text;
 old_sql text:='EXISTS(SELECT 1 FROM veo_accounts w WHERE veo_dispatch_editor_allowed(w.user_id,t.id,inquiry.page_id,l.chat_id,p_now)) DESC,';
 new_sql text:=$replacement$EXISTS(SELECT 1 FROM veo_accounts w
     JOIN veo_intake_readiness ready ON ready.user_id=w.user_id AND ready.status='ready' AND ready.expires_at>p_now
     WHERE w.active AND w.role IN('member','manager') AND w.tenant_id=t.tenant_id
      AND t.manager_id=CASE WHEN w.role='manager' THEN w.user_id ELSE w.parent_id END
      AND veo_dispatch_editor_allowed(w.user_id,t.id,inquiry.page_id,l.chat_id,p_now)) DESC,$replacement$;
BEGIN
 SELECT prosrc INTO source FROM pg_proc WHERE oid='public.veo_automatic_intake_tick(uuid,timestamptz)'::regprocedure;
 IF strpos(source,new_sql)>0 AND strpos(source,old_sql)=0 THEN RETURN;END IF;
 IF strpos(source,old_sql)=0 OR length(source)-length(replace(source,old_sql,''))<>length(old_sql) THEN
  RAISE EXCEPTION 'Unexpected editor routing implementation; preserve it for review';
 END IF;
 SELECT prosrc INTO eligibility FROM pg_proc WHERE oid='public.veo_dispatch_editor_allowed_before_discipline(uuid,uuid,uuid,bigint,timestamptz)'::regprocedure;
 IF md5(regexp_replace(eligibility,'\s','','g'))<>'56ed32c70c8f4757fda0f31f0d460ba2' THEN
  RAISE EXCEPTION 'Editor eligibility changed; review routing preconditions';
 END IF;
 definition:=pg_get_functiondef('public.veo_automatic_intake_tick(uuid,timestamptz)'::regprocedure);
 EXECUTE replace(definition,source,replace(source,old_sql,new_sql));
END $migration$;



-- Production builds the replacement online first, then applies this migration
-- after the old copy is removed. No inbox rows, dedupe keys or payloads change.
DO $migration$
DECLARE item oid:=to_regclass('public.veo_event_retention_due');keys integer;
BEGIN
 IF item IS NOT NULL THEN
  SELECT indnkeyatts INTO keys FROM pg_index WHERE indexrelid=item;
  IF keys NOT IN(1,2) OR NOT EXISTS(
   SELECT 1 FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_am am ON am.oid=i.relam
   WHERE x.indexrelid=item AND x.indrelid='public.veo_event_inbox'::regclass AND am.amname='btree'
    AND NOT x.indisunique AND NOT x.indisprimary AND NOT x.indisexclusion AND NOT x.indisreplident
    AND x.indnatts=x.indnkeyatts AND x.indisvalid AND x.indisready AND x.indislive
    AND pg_get_indexdef(item,1,true)='received_at'
    AND(keys=1 OR pg_get_indexdef(item,2,true)='event_key')
    AND pg_get_expr(x.indpred,x.indrelid)='((status = ''done''::text) AND (payload <> ''{}''::jsonb))'
    AND NOT EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conindid=item)
  ) THEN RAISE EXCEPTION 'Unexpected retention index; preserve it for review';END IF;
  IF keys=2 THEN DROP INDEX public.veo_event_retention_due;END IF;
 END IF;
END $migration$;
CREATE INDEX IF NOT EXISTS veo_event_retention_due ON public.veo_event_inbox(received_at)
WHERE status='done' AND payload<>'{}'::jsonb;

-- Preserve the bounded cleanup and its event-key tiebreaker. PostgreSQL can
-- sort equal timestamps after reading the smaller date index.


-- The event ID is the last ordering tie-breaker and remains in the SQL.
-- Most conversations have very few pending rows. Check ties in the heap.
DO $guard$
BEGIN
 LOCK TABLE public.veo_event_inbox IN SHARE MODE NOWAIT;
 IF NOT EXISTS(SELECT FROM pg_index WHERE indexrelid=to_regclass('public.veo_events_conversation_pending')
     AND indrelid='public.veo_event_inbox'::regclass AND indisvalid AND indisready AND indislive
     AND NOT indisprimary AND NOT indisunique AND NOT indisreplident AND NOT indisclustered
     AND pg_get_indexdef(indexrelid)=$def$CREATE INDEX veo_events_conversation_pending ON public.veo_event_inbox USING btree (conversation_key, received_at, event_key) WHERE (status <> 'done'::text)$def$)
 OR to_regclass('public.veo_events_waiting_customers') IS NULL
 THEN RAISE EXCEPTION 'Unexpected queue index definition'; END IF;
END $guard$;
CREATE INDEX veo_pending_by_time ON public.veo_event_inbox(received_at)
 WHERE status='queued' OR status='processing';
CREATE INDEX veo_queue_lane_time ON public.veo_event_inbox(conversation_key,received_at) WHERE status<>'done';
DROP INDEX public.veo_events_conversation_pending;
ALTER INDEX public.veo_queue_lane_time RENAME TO veo_events_conversation_pending;


-- A generated lane is needed only while dispatch can act on a row. Changing
-- the expression packs the heap and rebuilds all indexes in the same rewrite.
DO $lane$
DECLARE expr text;
BEGIN
 SELECT pg_get_expr(d.adbin,d.adrelid) INTO STRICT expr
 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
 WHERE a.attrelid='public.veo_event_inbox'::regclass AND a.attname='conversation_key' AND a.attgenerated='s';
 IF md5(regexp_replace(expr,'\s','','g'))<>'96fba756a17d5aa8d76a53b0ee804714' THEN
  RAISE EXCEPTION 'Unexpected inbox lane expression';
 END IF;
 EXECUTE 'ALTER TABLE public.veo_event_inbox ALTER COLUMN conversation_key SET EXPRESSION AS (CASE WHEN status<>''done'' THEN '||expr||' END)';
END $lane$;

CREATE SCHEMA suno_history;
REVOKE ALL ON SCHEMA suno_history FROM PUBLIC,anon,authenticated,service_role;

-- Exact canonical codecs from VEO calendar compact prepare. Noncanonical
-- and nonnumeric identifiers always round-trip via the literal encoding.
CREATE FUNCTION suno_history.veo_calendar_pack_mid(value text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE b bytea;canonical text;BEGIN
 IF value~'^m_[A-Za-z0-9_-]+$' THEN
  BEGIN
   b:=decode(translate(substr(value,3),'-_','+/')||repeat('=',(4-length(substr(value,3))%4)%4),'base64');
   canonical:=rtrim(replace(translate(encode(b,'base64'),'+/','-_'),E'\n',''),'=');
   IF 'm_'||canonical=value THEN RETURN decode('01','hex')||b;END IF;
  EXCEPTION WHEN invalid_parameter_value OR invalid_text_representation THEN b:=NULL;END;
 END IF;
 RETURN decode('00','hex')||convert_to(value,'UTF8');
END $$;
CREATE FUNCTION suno_history.veo_calendar_unpack_mid(value bytea) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result text;BEGIN
 IF octet_length(value)<1 THEN RAISE EXCEPTION 'Empty calendar identity';END IF;
 IF get_byte(value,0)=0 THEN result:=convert_from(substring(value FROM 2),'UTF8');
 ELSIF get_byte(value,0)=1 AND octet_length(value)>1 THEN
  result:='m_'||rtrim(replace(translate(encode(substring(value FROM 2),'base64'),'+/','-_'),E'\n',''),'=');
 ELSE RAISE EXCEPTION 'Unknown calendar identity tag';END IF;
 IF suno_history.veo_calendar_pack_mid(result)<>value THEN RAISE EXCEPTION 'Noncanonical calendar identity';END IF;
 RETURN result;
END $$;
CREATE FUNCTION suno_history.veo_calendar_pack_psid(value text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE n numeric;BEGIN
 IF length(value)>=9 AND value~'^(0|[1-9][0-9]{0,19})$' THEN
  n:=value::numeric;
  IF n<=18446744073709551615 THEN
   RETURN decode('01','hex')||int8send((CASE WHEN n>=9223372036854775808 THEN n-18446744073709551616 ELSE n END)::bigint);
  END IF;
 END IF;
 RETURN decode('00','hex')||convert_to(value,'UTF8');
END $$;
CREATE FUNCTION suno_history.veo_calendar_unpack_psid(value bytea) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n numeric;result text;BEGIN
 IF octet_length(value)<1 THEN RAISE EXCEPTION 'Empty calendar client identity';END IF;
 IF get_byte(value,0)=0 THEN result:=convert_from(substring(value FROM 2),'UTF8');
 ELSIF get_byte(value,0)=1 AND octet_length(value)=9 THEN
  n:=(('x'||encode(substring(value FROM 2),'hex'))::bit(64)::bigint)::numeric;
  IF n<0 THEN n:=n+18446744073709551616;END IF;result:=n::text;
 ELSE RAISE EXCEPTION 'Unknown calendar client identity tag';END IF;
 IF suno_history.veo_calendar_pack_psid(result)<>value THEN RAISE EXCEPTION 'Noncanonical calendar client identity';END IF;
 RETURN result;
END $$;



-- The replay identity is (Page, message), irrespective of customer changes.
-- Both copies of a message always route to the same physical partition.
CREATE TABLE suno_history.calendar(
 page_id uuid NOT NULL REFERENCES public.pages(id),occurred_at timestamptz NOT NULL,
 message_id bytea NOT NULL,client_psid bytea NOT NULL,outbound boolean NOT NULL,
 manual_source boolean NOT NULL,PRIMARY KEY(page_id,message_id)
) PARTITION BY HASH(page_id,message_id);
CREATE TABLE suno_history.calendar_a PARTITION OF suno_history.calendar FOR VALUES WITH (modulus 2,remainder 0);
CREATE TABLE suno_history.calendar_b PARTITION OF suno_history.calendar FOR VALUES WITH (modulus 2,remainder 1);
INSERT INTO suno_history.calendar
 SELECT page_id,occurred_at,suno_history.veo_calendar_pack_mid(message_id),
 suno_history.veo_calendar_pack_psid(client_psid),direction='out',source='outbound'
 FROM public.veo_calendar_messages;
CREATE INDEX calendar_date ON suno_history.calendar(page_id,occurred_at);
CREATE INDEX calendar_customer ON suno_history.calendar(page_id,client_psid,outbound,occurred_at);

CREATE FUNCTION suno_history.veo_calendar_record(p_page uuid,p_mid text,p_psid text,p_outbound boolean,p_at timestamptz,p_manual boolean)
RETURNS void LANGUAGE sql SET search_path=pg_catalog AS $$
 INSERT INTO suno_history.calendar AS c VALUES(p_page,p_at,suno_history.veo_calendar_pack_mid(p_mid),
   suno_history.veo_calendar_pack_psid(p_psid),p_outbound,p_manual)
 ON CONFLICT(page_id,message_id) DO UPDATE SET occurred_at=EXCLUDED.occurred_at,manual_source=false
 WHERE c.manual_source AND NOT EXCLUDED.manual_source
$$;
DO $route$
DECLARE definition text;needle text;replacement text;BEGIN
 definition:=pg_get_functiondef('public.veo_calendar_capture_message(uuid,timestamptz,jsonb)'::regprocedure);
 needle:=$old$ INSERT INTO veo_calendar_messages VALUES(p_page,m#>>'{message,mid}',who,CASE WHEN outbound THEN 'out' ELSE 'in' END,p_at,'facebook')
 ON CONFLICT(page_id,message_id) DO UPDATE SET occurred_at=EXCLUDED.occurred_at,source='facebook' WHERE veo_calendar_messages.source='outbound';$old$;
 IF strpos(definition,needle)=0 THEN RAISE EXCEPTION 'Calendar capture writer changed; preserve it for review';END IF;
 EXECUTE replace(definition,needle,$new$ PERFORM suno_history.veo_calendar_record(p_page,m#>>'{message,mid}',who,outbound,p_at,false);$new$);
 definition:=pg_get_functiondef('public.veo_calendar_outbound_inserted()'::regprocedure);
 needle:=$old$ INSERT INTO veo_calendar_messages(page_id,message_id,client_psid,direction,occurred_at,source)
 SELECT NEW.page_id,NEW.message_id,c.psid,'out',NEW.sent_at,'outbound' FROM contacts c JOIN pages p ON p.id=c.page_id AND p.veo_enabled
 WHERE c.id=NEW.contact_id AND c.page_id=NEW.page_id AND nullif(c.psid,'') IS NOT NULL ON CONFLICT DO NOTHING;$old$;
 IF strpos(definition,needle)=0 THEN RAISE EXCEPTION 'Calendar outbound writer changed; preserve it for review';END IF;
 EXECUTE replace(definition,needle,$new$ PERFORM suno_history.veo_calendar_record(NEW.page_id,NEW.message_id,c.psid,true,NEW.sent_at,true)
 FROM contacts c JOIN pages p ON p.id=c.page_id AND p.veo_enabled
 WHERE c.id=NEW.contact_id AND c.page_id=NEW.page_id AND nullif(c.psid,'') IS NOT NULL;$new$);
END $route$;

ALTER TABLE public.veo_calendar_messages RENAME TO suno_calendar_original;
CREATE VIEW public.veo_calendar_messages AS
 SELECT page_id,suno_history.veo_calendar_unpack_mid(message_id) message_id,
 suno_history.veo_calendar_unpack_psid(client_psid) client_psid,
 CASE WHEN outbound THEN 'out' ELSE 'in' END direction,occurred_at,
 CASE WHEN manual_source THEN 'outbound' ELSE 'facebook' END source FROM suno_history.calendar;
REVOKE ALL ON public.veo_calendar_messages FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.veo_calendar_messages TO service_role;
CREATE FUNCTION suno_history.veo_calendar_compact_view_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  DELETE FROM suno_history.calendar WHERE page_id=OLD.page_id AND message_id=suno_history.veo_calendar_pack_mid(OLD.message_id);
  RETURN OLD;
 END IF;
 IF NEW.direction NOT IN('in','out') OR NEW.source NOT IN('facebook','outbound') THEN
  RAISE EXCEPTION 'Invalid calendar direction or source' USING ERRCODE='23514';END IF;
 IF TG_OP='UPDATE' THEN
  UPDATE suno_history.calendar SET page_id=NEW.page_id,occurred_at=NEW.occurred_at,
   message_id=suno_history.veo_calendar_pack_mid(NEW.message_id),client_psid=suno_history.veo_calendar_pack_psid(NEW.client_psid),
   outbound=NEW.direction='out',manual_source=NEW.source='outbound'
  WHERE page_id=OLD.page_id AND message_id=suno_history.veo_calendar_pack_mid(OLD.message_id);
 ELSE
  INSERT INTO suno_history.calendar VALUES(NEW.page_id,NEW.occurred_at,suno_history.veo_calendar_pack_mid(NEW.message_id),
   suno_history.veo_calendar_pack_psid(NEW.client_psid),NEW.direction='out',NEW.source='outbound');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER suno_calendar_write INSTEAD OF INSERT OR UPDATE OR DELETE ON public.veo_calendar_messages FOR EACH ROW EXECUTE FUNCTION suno_history.veo_calendar_compact_view_write();
DO $verify$
BEGIN
 IF EXISTS((TABLE public.suno_calendar_original EXCEPT ALL TABLE public.veo_calendar_messages)
           UNION ALL (TABLE public.veo_calendar_messages EXCEPT ALL TABLE public.suno_calendar_original)) THEN
  RAISE EXCEPTION 'Packed calendar differs from the source';
 END IF;
END $verify$;
DROP TABLE public.suno_calendar_original;

-- VEO's 10-bit customer directory with a Suno domain separator. Page echoes
-- and inbound messages from the same person resolve to the same slot.
CREATE FUNCTION suno_history.slot(tenant uuid,pg uuid,peer text) RETURNS smallint
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT (get_byte(h,0)*4+(get_byte(h,1)>>6))::smallint
 FROM (SELECT sha256(convert_to('suno/v1/'||tenant::text||'/'||pg::text||'/'||peer,'UTF8')) h) d
$$;
CREATE FUNCTION suno_history.peer(body jsonb,fallback text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT coalesce(nullif(CASE WHEN msg#>>'{sender,id}'=body#>>'{entry,0,id}'
  THEN msg#>>'{recipient,id}' ELSE msg#>>'{sender,id}' END,''),fallback)
 FROM (SELECT coalesce(body#>'{entry,0,messaging,0}',body#>'{entry,0,standby,0}') msg) s
$$;

-- Keep deduplication, assignments and the live queue on Core. Only completed
-- bodies move. PostgreSQL compresses each Page-scoped batch with TOAST.
CREATE TABLE suno_history.batches(
 shard smallint NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY,
 tenant_id uuid NOT NULL,page_id uuid NOT NULL REFERENCES public.pages(id),
 created_at timestamptz NOT NULL DEFAULT now(), records jsonb NOT NULL,
 row_count integer NOT NULL CHECK(row_count BETWEEN 1 AND 250),
 raw_bytes integer NOT NULL, digest bytea NOT NULL CHECK(octet_length(digest)=32),
 PRIMARY KEY(shard,id), CHECK(jsonb_typeof(records)='object')
) PARTITION BY LIST(shard);
CREATE TABLE suno_history.batches_a PARTITION OF suno_history.batches FOR VALUES IN(0);
CREATE TABLE suno_history.batches_b PARTITION OF suno_history.batches FOR VALUES IN(1);
ALTER TABLE public.veo_event_inbox
 ADD COLUMN suno_batch bigint, ADD COLUMN suno_slot smallint, ADD COLUMN suno_sender text,
 ADD CONSTRAINT suno_history_pointer CHECK(
 (suno_batch IS NULL AND suno_slot IS NULL AND suno_sender IS NULL) OR
 (suno_batch IS NOT NULL AND suno_slot IS NOT NULL AND suno_slot BETWEEN 0 AND 1023
 AND status='done' AND lease_until IS NULL AND last_error IS NULL AND payload='{}'));
CREATE INDEX suno_history_sender ON public.veo_event_inbox(page_id,suno_sender,occurred_at DESC) WHERE suno_sender IS NOT NULL;

CREATE FUNCTION suno_history.body(pg uuid,k text,slot_id smallint,batch bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE b suno_history.batches; item jsonb;
BEGIN
 SELECT a.* INTO STRICT b FROM suno_history.batches a JOIN public.pages p ON p.id=a.page_id AND p.veo_tenant_id=a.tenant_id
 WHERE a.shard=slot_id/512 AND a.id=batch AND a.page_id=pg;
 item:=b.records->k;
 IF item IS NULL OR sha256(convert_to(b.records::text,'UTF8'))<>b.digest
    OR suno_history.slot(b.tenant_id,pg,suno_history.peer(item,k))<>slot_id THEN
  RAISE EXCEPTION 'Suno archive integrity check failed';
 END IF;
 RETURN item;
END $$;

CREATE FUNCTION suno_history.pack_completed() RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE g record; batch bigint; n integer; moved integer:=0; stored jsonb;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtext('suno_history.pack')) THEN RETURN 0; END IF;
 FOR g IN
  WITH candidates AS MATERIALIZED(
   SELECT i.event_key,i.page_id,p.veo_tenant_id tenant,i.payload,i.received_at,
     suno_history.slot(p.veo_tenant_id,i.page_id,suno_history.peer(i.payload,i.event_key)) slot_id
   FROM public.veo_event_inbox i JOIN public.pages p ON p.id=i.page_id
   WHERE i.status='done' AND i.received_at<now()-interval '7 days' AND i.occurred_at<now()-interval '7 days'
    AND i.payload<>'{}' AND i.lease_until IS NULL AND i.last_error IS NULL AND i.suno_batch IS NULL
    AND p.veo_tenant_id IS NOT NULL AND octet_length(i.payload::text)<=65536
   ORDER BY i.received_at,i.event_key LIMIT 250 FOR UPDATE OF i SKIP LOCKED
  ), bounded AS(
   SELECT *,sum(octet_length(payload::text)) OVER(ORDER BY received_at,event_key) bytes FROM candidates
  )
  SELECT tenant,page_id,(slot_id/512)::smallint shard,jsonb_object_agg(event_key,payload) records,count(*) n
  FROM bounded WHERE bytes<=524288 GROUP BY 1,2,3
 LOOP
  INSERT INTO suno_history.batches(shard,tenant_id,page_id,records,row_count,raw_bytes,digest)
  VALUES(g.shard,g.tenant,g.page_id,g.records,g.n,octet_length(g.records::text),sha256(convert_to(g.records::text,'UTF8')))
  RETURNING id INTO batch;
  SELECT records INTO STRICT stored FROM suno_history.batches WHERE shard=g.shard AND id=batch
    AND digest=sha256(convert_to(records::text,'UTF8'));
  IF stored IS DISTINCT FROM g.records THEN RAISE EXCEPTION 'History readback failed';END IF;
  UPDATE public.veo_event_inbox i SET suno_batch=batch,
   suno_slot=suno_history.slot(g.tenant,g.page_id,suno_history.peer(i.payload,i.event_key)),
   suno_sender=CASE WHEN coalesce(i.payload#>>'{entry,0,messaging,0,message,text}',i.payload#>>'{entry,0,standby,0,message,text}') IS NOT NULL
    THEN coalesce(i.payload#>>'{entry,0,messaging,0,sender,id}',i.payload#>>'{entry,0,standby,0,sender,id}') END,
   payload='{}'
  FROM jsonb_each(stored) r WHERE i.event_key=r.key AND i.page_id=g.page_id AND i.payload=r.value
   AND i.status='done' AND i.last_error IS NULL AND i.lease_until IS NULL AND i.suno_batch IS NULL;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>g.n THEN RAISE EXCEPTION 'Completed events changed during compaction'; END IF;
  moved:=moved+n;
 END LOOP;
 RETURN moved;
END $$;

-- Reuse the existing schedule. Never enqueue a message or call a bot.
CREATE OR REPLACE FUNCTION public.veo_storage_maintenance_before_suno() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET statement_timeout='8s' SET lock_timeout='1s' AS $$
DECLARE packed integer;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtext('veo_storage_maintenance')) THEN RETURN jsonb_build_object('skipped',true);END IF;
 packed:=suno_history.pack_completed();
 DELETE FROM cron.job_run_details WHERE end_time<now()-interval '7 days';
 UPDATE app_private.veo_storage_state SET maintenance_at=clock_timestamp(),maintenance_cleared=0 WHERE singleton;
 RETURN jsonb_build_object('completed_event_payloads_cleared',0,'completed_events_packed',packed,
 'contacts_deleted',0,'tags_deleted',0,'financial_records_deleted',0,'dedupe_keys_deleted',0);
END $$;

CREATE VIEW public.suno_event_history AS
 SELECT page_id,event_key,occurred_at,received_at,
 CASE WHEN suno_batch IS NULL THEN payload ELSE suno_history.body(page_id,event_key,suno_slot,suno_batch) END payload
 FROM public.veo_event_inbox;
REVOKE ALL ON public.suno_event_history FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.suno_event_history TO service_role;

-- Preserve the existing claim and evidence checks, with at most 24 additional
-- lookups from the archived sender index per claim.
DO $sources$
DECLARE definition text; anchor text:=' UNION ALL SELECT proof->>''message_id''';
BEGIN
 definition:=pg_get_functiondef('public.veo_demographic_sources_base(uuid,uuid)'::regprocedure);
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Demographic reader changed'; END IF;
 EXECUTE replace(definition,anchor,$new$
 UNION ALL SELECT coalesce(a.payload#>>'{entry,0,messaging,0,message,mid}',a.payload#>>'{entry,0,standby,0,message,mid}',a.event_key),
 a.occurred_at,left(coalesce(a.payload#>>'{entry,0,messaging,0,message,text}',a.payload#>>'{entry,0,standby,0,message,text}'),2500),
 'customer','launch_period_message',0
 FROM job j CROSS JOIN LATERAL (
  SELECT i.event_key,i.occurred_at,suno_history.body(i.page_id,i.event_key,i.suno_slot,i.suno_batch) payload
  FROM public.veo_event_inbox i WHERE i.page_id=j.page_id AND i.suno_sender=j.psid
  ORDER BY i.occurred_at DESC,i.event_key LIMIT 24
 ) a
$new$||anchor);
END $sources$;

CREATE OR REPLACE FUNCTION public.veo_owner_storage_health(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.veo_accounts WHERE user_id=p_actor AND active AND role='owner') THEN
  RAISE EXCEPTION 'Owner access required' USING ERRCODE='42501';
 END IF;
 RETURN public.veo_storage_status() || jsonb_build_object('history',jsonb_build_object(
  'slots',1024,'inbox_bytes',pg_total_relation_size('public.veo_event_inbox'),
  'last_event_at',(SELECT max(received_at) FROM public.veo_event_inbox),
  'shards',(SELECT jsonb_agg(jsonb_build_object('id',n,'calendar_bytes',pg_total_relation_size(cal),
    'archive_bytes',pg_total_relation_size(arc),'packed',coalesce(t.total,0),'raw_bytes',coalesce(t.raw,0),
    'stored_bytes',coalesce(t.stored,0),'last_packed_at',t.latest) ORDER BY n)
   FROM (VALUES(0,'suno_history.calendar_a'::regclass,'suno_history.batches_a'::regclass),
               (1,'suno_history.calendar_b'::regclass,'suno_history.batches_b'::regclass)) s(n,cal,arc)
   LEFT JOIN (SELECT shard,sum(row_count) total,sum(raw_bytes) raw,sum(pg_column_size(records)) stored,max(created_at) latest
              FROM suno_history.batches GROUP BY shard)t ON t.shard=s.n)));
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA suno_history FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA suno_history FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION suno_history.veo_calendar_unpack_mid(bytea),suno_history.veo_calendar_unpack_psid(bytea),
 suno_history.body(uuid,text,smallint,bigint) TO service_role;
INSERT INTO app_private.schema_migrations(version,description)
 VALUES('202612170101','Suno partitioned calendar, lossless history, compact queue and collection health');
NOTIFY pgrst,'reload schema';
COMMIT;
