// Self-contained, loopback-only PostgreSQL 17 rehearsal. Never load .env.
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
import pg from 'pg';

const bin=process.env.SUNO_PG_BIN;
assert(bin,'Set SUNO_PG_BIN to a local PostgreSQL 17 bin directory');
mkdirSync('.private',{recursive:true});
const dir=mkdtempSync(resolve('.private/overflow-pg17-')), data=join(dir,'cluster');
const password=randomBytes(24).toString('hex'), pwfile=join(dir,'init-pass');
const listener=createServer();
await new Promise(ok=>listener.listen(0,'127.0.0.1',ok));
const {port}=listener.address();
await new Promise(ok=>listener.close(ok));
const client=database=>new pg.Client({host:'127.0.0.1',user:'postgres',password,database,port,ssl:false,connectionTimeoutMillis:4000});
const db=client('postgres'),owner=client('archive_test'),second=client('archive_second');
const archives=[owner,second];
const both=sql=>Promise.all(archives.map(conn=>conn.query(sql)));
const read=file=>readFileSync(file,'utf8').replace(/\r/g,'');
const command=(name,args)=>{
    const exe=join(bin,name+(process.platform==='win32'?'.exe':''));
    const result=spawnSync(exe,args,{encoding:'utf8',windowsHide:true,timeout:60000,
        stdio:args[0]==='start'?'ignore':'pipe'});
    if(result.status!==0)throw Error(name+' failed '+result.stderr?.slice(0,240));
};
let started=false;
const one=async(sql,conn=db)=>Object.values((await conn.query(sql)).rows[0])[0];
const tick=async expected=>{
    const actual=await one('SELECT suno_history.overflow_tick()');
    if(expected==='retry')assert.match(actual,/^retry_/);else assert.equal(actual,expected);
    console.log('OK',actual);
};
try {
    writeFileSync(pwfile,password,{flag:'wx'});
    try {command('initdb',['-D',data,'-U','postgres','-A','scram-sha-256','--pwfile='+pwfile,'--no-locale','-E','UTF8']);}
    finally {unlinkSync(pwfile);}
    command('pg_ctl',['start','-D',data,'-l',join(dir,'local.log'),'-o',
        '-h 127.0.0.1 -p '+port+' -c shared_buffers=16MB -c max_connections=12 -c log_min_error_statement=panic','-w','-t','20']);
    started=true;
    await db.connect();
    assert.match(await one('SHOW server_version'),/^17\./);
    await db.query('CREATE DATABASE archive_test');
    await db.query('CREATE DATABASE archive_second');
    await db.query("CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE ROLE suno_archive_writer LOGIN PASSWORD '"+password+"'");
    await Promise.all(archives.map(c=>c.connect()));
    await both(read('database/overflow/owner.sql'));
    const page='10000000-0000-4000-8000-000000000001';
    await db.query(`CREATE SCHEMA extensions;CREATE EXTENSION pgcrypto SCHEMA extensions;CREATE EXTENSION postgres_fdw;
      CREATE SERVER suno_history_a FOREIGN DATA WRAPPER postgres_fdw
        OPTIONS (host '127.0.0.1',port '${port}',dbname 'archive_test',connect_timeout '3');
      CREATE USER MAPPING FOR CURRENT_USER SERVER suno_history_a OPTIONS(user 'suno_archive_writer',password '${password}');
      CREATE SERVER suno_history_b FOREIGN DATA WRAPPER postgres_fdw
        OPTIONS (host '127.0.0.1',port '${port}',dbname 'archive_second',connect_timeout '3');
      CREATE USER MAPPING FOR CURRENT_USER SERVER suno_history_b OPTIONS(user 'suno_archive_writer',password '${password}');
      CREATE TABLE pages(id uuid PRIMARY KEY, veo_tenant_id uuid);
      INSERT INTO pages VALUES('${page}',gen_random_uuid());
      CREATE SCHEMA vault;CREATE VIEW vault.decrypted_secrets AS SELECT 'suno_overflow_key_v1' AS name,repeat('a',64) AS decrypted_secret;
      CREATE SCHEMA suno_history;
      CREATE TABLE veo_event_inbox(event_key text PRIMARY KEY,page_id uuid,occurred_at timestamptz,received_at timestamptz,
       payload jsonb,status text,lease_until timestamptz,last_error text);
      CREATE FUNCTION public.veo_storage_status() RETURNS jsonb LANGUAGE sql AS $$
       SELECT jsonb_build_object('metrics_fresh',current_setting('test.fresh')::boolean,'resource_metrics_fresh',true,
        'maintenance_healthy',true,'resource_pressure',false,'disk_available_bytes',1100000000,'disk_size_bytes',2000000000) $$;
      SET test.fresh='true'`);
    const base=read('supabase/migrations/202612170101_suno_history.sql');
    await db.query(base.slice(base.indexOf('CREATE FUNCTION suno_history.slot('),base.indexOf('-- Reuse the existing schedule.')));
    await db.query(base.slice(base.indexOf('CREATE VIEW public.suno_event_history'),base.indexOf('-- Preserve the existing claim')));
    // Stock PG17 has no pg_cron. Capture the command exactly as registered
    // and execute that command only on these local test connections.
    await db.query(`CREATE SCHEMA cron;
        CREATE TABLE cron.job(jobname text PRIMARY KEY,schedule text,command text);
        CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
          INSERT INTO cron.job VALUES ($1,$2,$3) RETURNING 1::bigint $$`);
    await db.query(read('database/overflow/core.sql'));
    await db.query(read('database/overflow/schedule.sql'));
    const job=(await db.query("SELECT * FROM cron.job WHERE jobname='suno-history-overflow'")).rows[0];
    assert.equal(job.schedule,'* * * * *');
    assert.equal((await db.query(job.command))[1].rows[0].overflow_tick,'disabled');
    await assert.rejects(db.query(read('database/overflow/schedule.sql')),/existing overflow schedule/);
    await db.query('ROLLBACK');
    assert.equal(await one('SELECT start_bytes FROM suno_history.overflow_policy'),'350000000');
    await tick('disabled');
    await db.query('UPDATE suno_history.overflow_policy SET enabled=true');
    await tick('below_threshold');
    // Exercise the actual size comparison on this disposable database.
    await db.query(`ALTER TABLE suno_history.overflow_policy DROP CONSTRAINT overflow_policy_start_bytes_check;
        UPDATE suno_history.overflow_policy SET start_bytes=pg_database_size(current_database());
        SET test.fresh='false'`);
    await tick('unsafe_or_stale');
    await db.query("SET test.fresh='true'");
    await tick('no_eligible_batches');
    await db.query(`INSERT INTO veo_event_inbox(event_key,page_id,occurred_at,received_at,payload,status)
      SELECT 'test-'||i,'${page}',now()-interval '9 days',now()-interval '8 days',
       jsonb_build_object('sample',repeat('abc',300),'i',i),CASE WHEN i=0 THEN 'queued' ELSE 'done' END
      FROM generate_series(0,50)i`);
    assert.equal(await one('SELECT suno_history.pack_completed()'),50);
    const state=async()=>one('SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY event_key)::text) FROM public.suno_event_history t');
    const before=await state();
    await both('CREATE OR REPLACE VIEW suno_cold.capacity AS SELECT 349999999::bigint AS bytes');
    await tick('destination_full');
    for(const c of archives)assert.equal(await one('SELECT count(*) FROM suno_cold.objects',c),'0');
    await both('CREATE OR REPLACE VIEW suno_cold.capacity AS SELECT pg_database_size(current_database()) AS bytes');
    await db.query("CREATE OR REPLACE VIEW vault.decrypted_secrets AS SELECT 'suno_overflow_key_v1' AS name,repeat('b',64) AS decrypted_secret");
    await tick('retry');
    for(const c of archives)assert.equal(await one('SELECT count(*) FROM suno_cold.objects',c),'0');
    await db.query("CREATE OR REPLACE VIEW vault.decrypted_secrets AS SELECT 'suno_overflow_key_v1' AS name,repeat('a',64) AS decrypted_secret");
    const competing=client('postgres');
    await competing.connect();
    try {
        await competing.query("BEGIN; SELECT pg_advisory_xact_lock(hashtext('suno_history.overflow'))");
        await tick('busy');
    } finally {await competing.query('ROLLBACK');await competing.end();}
    await db.query('BEGIN');
    await tick('staged');
    await tick('awaiting_commit');
    await db.query('ROLLBACK');
    assert.equal(await state(),before);
    await tick('staged');
    await both('CREATE TABLE saved AS TABLE suno_cold.objects; UPDATE suno_cold.objects SET envelope=decode(repeat(\'00\',80),\'hex\')');
    await tick('retry');
    assert.equal(await state(),before);
    await both('UPDATE suno_cold.objects o SET envelope=s.envelope FROM saved s WHERE o.locator=s.locator');
    await db.query('UPDATE suno_history.overflow_policy SET start_bytes=350000000');
    await tick('published'); // finish the verified pending transfer below threshold
    await tick('below_threshold');
    await db.query('UPDATE suno_history.overflow_policy SET start_bytes=1');
    await tick('staged');
    await tick('published');
    await tick('no_eligible_batches');
    assert.equal(await state(),before);
    assert.equal(await one("SELECT count(*) FROM suno_history.batches WHERE records<>'{}'"),'0');
    assert.equal(await one("SELECT count(*) FROM veo_event_inbox WHERE status='queued' AND payload<>'{}' AND suno_batch IS NULL"),'1');
    assert.equal(await one("SELECT has_function_privilege('service_role','suno_history.overflow_tick()','EXECUTE')"),false);
    assert.equal(await one("SELECT has_table_privilege('suno_archive_writer','suno_cold.objects','DELETE')",owner),false);
    for(const [shard,c] of archives.entries()){
        assert.deepEqual((await c.query('SELECT shard FROM suno_cold.objects')).rows,[{shard}]);
    }
    await db.query('UPDATE suno_history.overflow_policy SET enabled=false');
    await tick('disabled');
    assert.equal(await state(),before);
    await both('DELETE FROM suno_cold.objects');
    await assert.rejects(state(),/no rows/);
    console.log('OK 50 exact history reads, 1 queued event retained, missing archive rejected');
} catch(e) {
    console.error(e.code||'test',e.message,e.where?.slice(0,180));process.exitCode=1;
} finally {
    await Promise.all([db.end(),owner.end(),second.end()]);
    if(started)command('pg_ctl',['stop','-D',data,'-m','fast','-w']);
}
