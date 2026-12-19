-- Two-destination history extension to 202612170101. Requires a dedicated
-- postgres_fdw server and user mapping, pgcrypto in extensions and Vault.
-- Install with automatic transfers disabled. Reads never depend on the switch.
BEGIN;
SET LOCAL lock_timeout='1s';
CREATE TABLE suno_history.remote_objects(shard smallint NOT NULL, locator bytea NOT NULL, envelope bytea NOT NULL)
 PARTITION BY LIST(shard);
CREATE FOREIGN TABLE suno_history.remote_objects_a PARTITION OF suno_history.remote_objects FOR VALUES IN (0)
 SERVER suno_history_a OPTIONS(schema_name 'suno_cold',table_name 'objects');
CREATE FOREIGN TABLE suno_history.remote_objects_b PARTITION OF suno_history.remote_objects FOR VALUES IN (1)
 SERVER suno_history_b OPTIONS(schema_name 'suno_cold',table_name 'objects');
CREATE FOREIGN TABLE suno_history.capacity_a(bytes bigint)
 SERVER suno_history_a OPTIONS(schema_name 'suno_cold',table_name 'capacity');
CREATE FOREIGN TABLE suno_history.capacity_b(bytes bigint)
 SERVER suno_history_b OPTIONS(schema_name 'suno_cold',table_name 'capacity');
CREATE VIEW suno_history.remote_capacity AS
 SELECT 0::smallint shard, bytes FROM suno_history.capacity_a UNION ALL
 SELECT 1::smallint shard, bytes FROM suno_history.capacity_b;
CREATE TABLE suno_history.overflow_policy(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,
 start_bytes bigint NOT NULL DEFAULT 350000000 CHECK(start_bytes BETWEEN 300000000 AND 390000000),
 key_sha256 bytea NOT NULL CHECK(octet_length(key_sha256)=32),
 last_check timestamptz, last_result text
);
INSERT INTO suno_history.overflow_policy(key_sha256) VALUES(
 (SELECT sha256(decode(decrypted_secret,'hex')) FROM vault.decrypted_secrets
   WHERE name='suno_overflow_key_v1' AND decrypted_secret ~ '^[a-f0-9]{64}$'));
CREATE TABLE suno_history.placement(
 shard smallint NOT NULL, batch bigint NOT NULL, locator bytea NOT NULL UNIQUE,
 staged_xid xid8 NOT NULL, published_at timestamptz,
 PRIMARY KEY(shard,batch),FOREIGN KEY(shard,batch) REFERENCES suno_history.batches(shard,id)
);
CREATE INDEX placement_staged ON suno_history.placement(batch) WHERE published_at IS NULL;
CREATE INDEX overflow_candidate ON suno_history.batches(id) WHERE records<>'{}'::jsonb;

CREATE FUNCTION suno_history.archive_secret() RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE secret text;
BEGIN
 SELECT decrypted_secret INTO STRICT secret FROM vault.decrypted_secrets WHERE name='suno_overflow_key_v1';
 IF secret IS NULL OR secret !~ '^[a-f0-9]{64}$' OR NOT EXISTS(
  SELECT FROM suno_history.overflow_policy WHERE singleton AND key_sha256=sha256(decode(secret,'hex'))
 ) THEN RAISE EXCEPTION 'Archive key unavailable'; END IF;
 RETURN secret;
END $$;

CREATE FUNCTION suno_history.archive_locator(b suno_history.batches) RETURNS bytea
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog AS $$
 SELECT extensions.hmac(convert_to(jsonb_build_array('suno/overflow/v1',b.tenant_id,b.page_id,
   b.shard,b.id,encode(b.digest,'hex'))::text,'UTF8'),decode(suno_history.archive_secret(),'hex'),'sha256')
$$;

CREATE FUNCTION suno_history.open_batch(b suno_history.batches, address bytea) RETURNS jsonb
LANGUAGE plpgsql STABLE STRICT SET search_path=pg_catalog AS $$
DECLARE content bytea; result jsonb;
BEGIN
 IF address IS DISTINCT FROM suno_history.archive_locator(b) THEN RAISE EXCEPTION 'Archive identity mismatch'; END IF;
 SELECT envelope INTO STRICT content FROM suno_history.remote_objects WHERE shard=b.shard AND locator=address;
 IF content IS NULL OR octet_length(content)>1048576 THEN RAISE EXCEPTION 'Invalid archive envelope'; END IF;
 result:=convert_from(extensions.pgp_sym_decrypt_bytea(content,suno_history.archive_secret()),'UTF8')::jsonb;
 IF sha256(convert_to(result::text,'UTF8')) IS DISTINCT FROM b.digest THEN RAISE EXCEPTION 'Archive digest mismatch'; END IF;
 RETURN result;
END $$;

-- Existing exports, authorized owner reads and demographic claims all use
-- this reader. A missing or corrupt body raises an error, never an empty row.
CREATE OR REPLACE FUNCTION suno_history.body(pg uuid,k text,slot_id smallint,batch bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE b suno_history.batches; address bytea; item jsonb;
BEGIN
 SELECT a.* INTO STRICT b FROM suno_history.batches a JOIN public.pages p ON p.id=a.page_id AND p.veo_tenant_id=a.tenant_id
 WHERE a.shard=slot_id/512 AND a.id=batch AND a.page_id=pg;
 IF b.records='{}' THEN
  SELECT p.locator INTO STRICT address FROM suno_history.placement p
   WHERE p.shard=b.shard AND p.batch=b.id AND p.published_at IS NOT NULL;
  b.records:=suno_history.open_batch(b,address);
 ELSIF sha256(convert_to(b.records::text,'UTF8')) IS DISTINCT FROM b.digest THEN
  RAISE EXCEPTION 'Invalid local batch';
 END IF;
 item:=b.records->k;
 IF item IS NULL OR suno_history.slot(b.tenant_id,pg,suno_history.peer(item,k)) IS DISTINCT FROM slot_id THEN
  RAISE EXCEPTION 'Suno archive integrity check failed';
 END IF;
 RETURN item;
END $$;

CREATE FUNCTION suno_history.transfer_one() RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE b suno_history.batches; address bytea; dest bigint; staged suno_history.placement;
BEGIN
 SELECT * INTO staged FROM suno_history.placement WHERE published_at IS NULL ORDER BY batch LIMIT 1 FOR UPDATE;
 IF FOUND THEN
  IF staged.staged_xid=pg_current_xact_id() THEN RETURN 'awaiting_commit'; END IF;
  SELECT * INTO STRICT b FROM suno_history.batches WHERE shard=staged.shard AND id=staged.batch FOR UPDATE;
  IF suno_history.open_batch(b,staged.locator) IS DISTINCT FROM b.records OR b.records='{}'
   OR NOT EXISTS(SELECT FROM public.pages WHERE id=b.page_id AND veo_tenant_id=b.tenant_id)
   OR (SELECT count(*) FROM jsonb_each(b.records) e JOIN public.veo_event_inbox i ON i.event_key=e.key
       WHERE i.page_id=b.page_id AND i.suno_batch=b.id AND i.suno_slot/512=b.shard
         AND i.suno_slot=suno_history.slot(b.tenant_id,b.page_id,suno_history.peer(e.value,e.key))
         AND i.status='done' AND i.payload='{}' AND i.last_error IS NULL AND i.lease_until IS NULL)<>b.row_count THEN
   RAISE EXCEPTION 'Source changed';
  END IF;
  -- Only a committed, independently reopened copy can replace the local body.
  UPDATE suno_history.placement SET published_at=clock_timestamp() WHERE shard=b.shard AND batch=b.id;
  UPDATE suno_history.batches SET records='{}' WHERE shard=b.shard AND id=b.id;
  RETURN 'published';
 END IF;
 SELECT a.* INTO b FROM suno_history.batches a JOIN public.pages p
   ON p.id=a.page_id AND p.veo_tenant_id=a.tenant_id
   WHERE a.records<>'{}' AND NOT EXISTS(SELECT FROM suno_history.placement l WHERE l.shard=a.shard AND l.batch=a.id)
   ORDER BY a.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED;
 IF NOT FOUND THEN RETURN 'no_eligible_batches'; END IF;
 SELECT bytes INTO STRICT dest FROM suno_history.remote_capacity WHERE shard=b.shard;
 IF dest IS NULL OR dest<=0 OR dest+2097152>=350000000 THEN
  -- Never spill across the routing boundary. Allow work on the other shard.
  SELECT a.* INTO b FROM suno_history.batches a JOIN public.pages p
    ON p.id=a.page_id AND p.veo_tenant_id=a.tenant_id
    WHERE a.shard<>b.shard AND a.records<>'{}' AND NOT EXISTS(
     SELECT FROM suno_history.placement l WHERE l.shard=a.shard AND l.batch=a.id)
    ORDER BY a.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'destination_full'; END IF;
  SELECT bytes INTO STRICT dest FROM suno_history.remote_capacity WHERE shard=b.shard;
  IF dest IS NULL OR dest<=0 OR dest+2097152>=350000000 THEN RETURN 'destination_full'; END IF;
 END IF;
 IF sha256(convert_to(b.records::text,'UTF8')) IS DISTINCT FROM b.digest THEN RAISE EXCEPTION 'Invalid source'; END IF;
 address:=suno_history.archive_locator(b);
 IF NOT EXISTS(SELECT FROM suno_history.remote_objects WHERE shard=b.shard AND locator=address) THEN
  INSERT INTO suno_history.remote_objects(shard,locator,envelope)
    VALUES(b.shard,address,extensions.pgp_sym_encrypt_bytea(convert_to(b.records::text,'UTF8'),
        suno_history.archive_secret(),'cipher-algo=aes256,compress-algo=1,compress-level=3,s2k-count=65536'));
 END IF;
 IF suno_history.open_batch(b,address) IS DISTINCT FROM b.records THEN RAISE EXCEPTION 'Readback failed'; END IF;
 INSERT INTO suno_history.placement(shard,batch,locator,staged_xid) VALUES(b.shard,b.id,address,pg_current_xact_id());
 RETURN 'staged';
END $$;

-- Run independently from the normal packing transaction. Only the database
-- scheduler can start transfers. No override of actual size or sample age.
CREATE FUNCTION suno_history.overflow_tick() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1s' AS $$
DECLARE cfg suno_history.overflow_policy; h jsonb; outcome text;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtext('suno_history.overflow')) THEN RETURN 'busy'; END IF;
 SELECT * INTO STRICT cfg FROM suno_history.overflow_policy WHERE singleton FOR UPDATE;
 IF NOT cfg.enabled THEN RETURN 'disabled'; END IF;
 h:=public.veo_storage_status();
 IF pg_database_size(current_database()) < cfg.start_bytes
  AND NOT EXISTS(SELECT FROM suno_history.placement WHERE published_at IS NULL) THEN outcome:='below_threshold';
 ELSIF (h->>'metrics_fresh')::boolean IS NOT TRUE OR (h->>'resource_metrics_fresh')::boolean IS NOT TRUE
   OR (h->>'maintenance_healthy')::boolean IS NOT TRUE OR (h->>'resource_pressure')::boolean IS NOT FALSE
   OR coalesce((h->>'disk_available_bytes')::bigint,0)<=536870912
   OR coalesce((h->>'disk_size_bytes')::bigint,0)<=0
   OR (h->>'disk_available_bytes')::numeric <= (h->>'disk_size_bytes')::numeric*0.30
   OR (h->>'disk_available_bytes')::bigint>(h->>'disk_size_bytes')::bigint THEN outcome:='unsafe_or_stale';
 ELSE
  BEGIN
   outcome:=suno_history.transfer_one();
  EXCEPTION WHEN OTHERS THEN
   outcome:='retry_'||SQLSTATE;
  END;
 END IF;
 UPDATE suno_history.overflow_policy SET last_check=clock_timestamp(),last_result=outcome WHERE singleton;
 RETURN outcome;
END $$;

REVOKE ALL ON suno_history.remote_objects_a,suno_history.remote_objects_b,suno_history.capacity_a,suno_history.capacity_b,
 suno_history.remote_objects,suno_history.remote_capacity,suno_history.overflow_policy,
 suno_history.placement FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION suno_history.archive_secret(),suno_history.archive_locator(suno_history.batches),
 suno_history.open_batch(suno_history.batches,bytea),suno_history.transfer_one(),suno_history.overflow_tick()
 FROM PUBLIC,anon,authenticated,service_role;

-- Keep the previous service-role reader grant, including on a restored Core.
REVOKE ALL ON FUNCTION suno_history.body(uuid,text,smallint,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION suno_history.body(uuid,text,smallint,bigint) TO service_role;
COMMIT;
