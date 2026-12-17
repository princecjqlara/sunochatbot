import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { parseEnv } from 'node:util';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createGzip, createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import pg from 'pg';
import copy from 'pg-copy-streams';
import { assertProjectCredentials, digest } from './lib/database-migration-safety.mjs';
import { transactionalMigrationSql } from './lib/transactional-migration-sql.mjs';
import { protectBackupKey, unprotectBackupKey } from './lib/private-backup-key.mjs';

const mode = process.argv[2] || '--preflight';
assert(['--preflight','--apply','--verify'].includes(mode));
const project = 'cxgynadprukyeuqbchbs', filename = '202612170101_suno_history.sql';
const env = parseEnv(fs.readFileSync('.env.local','utf8'));
const url = new URL(assertProjectCredentials(env,project).connectionString);
url.search = ''; // URL SSL parameters cannot override verified TLS.
const db = new pg.Client({connectionString:url.href, ssl:{rejectUnauthorized:true}, connectionTimeoutMillis:12000});
db.on('error',()=>{});
const source = fs.readFileSync('supabase/migrations/'+filename,'utf8').replace(/\r\n?/g,'\n');
const sha256 = digest(source), proofPath = '.private/history-preflight.json';
const report = {project,filename,sha256,mode,started:new Date().toISOString(),committed:false};
const row = async (sql,args) => (await db.query(sql,args)).rows[0];
const functions = ['veo_access_context','veo_collection_status','veo_automatic_intake_tick','veo_calendar_capture_message',
    'veo_calendar_outbound_inserted','veo_storage_maintenance_before_suno','veo_owner_storage_health','veo_demographic_sources_base'];
const metadata = async () => ({
    functions:(await db.query(`SELECT proname,pg_get_functiondef(oid) definition,proacl::text grants FROM pg_proc
        WHERE pronamespace='public'::regnamespace AND proname=ANY($1) ORDER BY proname`,[functions])).rows,
    indexes:(await db.query(`SELECT indexdef FROM pg_indexes WHERE schemaname='public'
        AND tablename IN ('veo_calendar_messages','veo_event_inbox') ORDER BY indexname`)).rows,
    lane:(await row(`SELECT pg_get_expr(adbin,adrelid) expr FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid
        AND a.attnum=d.adnum WHERE a.attrelid='public.veo_event_inbox'::regclass AND a.attname='conversation_key'`)).expr
});
const calendar = 'page_id,message_id,client_psid,direction,occurred_at,source';
const inbox = 'event_key,page_id,occurred_at,payload,status,attempts,lease_until,last_error,next_attempt_at,received_at';
async function snapshot() {
    const signature = async (table,fields) => row(`SELECT count(*)::int n,sum(hashtextextended(row(${fields})::text,0))::text a,
        sum(hashtextextended(row(${fields})::text,20261217))::text b FROM public.${table}`);
    return {calendar:await signature('veo_calendar_messages',calendar),inbox:await signature('veo_event_inbox',inbox),
        business:await row(`SELECT (SELECT count(*) FROM contacts) contacts,(SELECT count(*) FROM pages) pages,
         (SELECT count(*) FROM suno_sales) sales,(SELECT count(*) FROM suno_sale_payments) payments,
         (SELECT count(*) FROM chatbot_contact_states) states,(SELECT count(*) FROM chatbot_follow_up_jobs) jobs,
         (SELECT count(*) FROM chatbot_message_deliveries) deliveries,(SELECT count(*) FROM chatbot_configs) bots`)};
}
async function capacity() {
    const response = await fetch(new URL('/customer/v1/privileged/metrics',env.NEXT_PUBLIC_SUPABASE_URL),
        {headers:{Authorization:'Basic '+Buffer.from('service_role:'+env.SUPABASE_SERVICE_ROLE_KEY).toString('base64')},signal:AbortSignal.timeout(12000)});
    assert(response.ok,'Missing fresh host metrics');
    const lines = (await response.text()).split('\n');
    const sample = (name, filter='') => {
        const rows = lines.filter(l=>l.startsWith(name+'{') && l.includes(filter) || l.startsWith(name+' ') && !filter);
        assert.equal(rows.length,1,'Missing or ambiguous metric '+name);
        return Number(rows[0].replace(/\{.*\}/,'').split(/\s+/)[1]);
    };
    const disk=sample('node_filesystem_avail_bytes','mountpoint="/data"'),memory=sample('node_memory_MemAvailable_bytes');
    const wal=sample('pg_wal_size_mb'),load=sample('node_load5');
    assert(disk>900000000 && memory>72000000 && wal<350 && load<1.5,'Insufficient migration headroom');
    return {disk,memory,wal,load};
}
const bytes = async () => row(`SELECT pg_database_size(current_database())::int db_bytes,
    pg_total_relation_size('public.veo_event_inbox')::int inbox_bytes,
    CASE WHEN to_regclass('suno_history.calendar') IS NULL THEN pg_total_relation_size('public.veo_calendar_messages')
     ELSE (SELECT sum(pg_total_relation_size(inhrelid)) FROM pg_inherits WHERE inhparent=to_regclass('suno_history.calendar')) END::int calendar_bytes`);

// Produce standard COPY text, without generated columns. A separate random
// nonce authenticates each file and binds its table, project and release.
async function backup(meta,state) {
    const dir=path.join('.private','backups','suno-history-'+Date.now());
    fs.mkdirSync(dir,{recursive:true});
    const key=randomBytes(32), keyFile=path.join(dir,'key.dpapi');
    fs.writeFileSync(keyFile,protectBackupKey(key),{flag:'wx'});
    const recovered=unprotectBackupKey(fs.readFileSync(keyFile));
    const manifest={project,sha256,files:{}};
    try {
        for (const [name,fields] of [['veo_event_inbox',inbox],['veo_calendar_messages',calendar],['metadata',null]]) {
            const input=fields ? db.query(copy.to(`COPY (SELECT ${fields} FROM public.${name}) TO STDOUT`))
                : [Buffer.from(JSON.stringify({meta,state,source}))];
            const iv=randomBytes(12),aad=Buffer.from([project,sha256,name].join('/'));
            const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(aad);
            const hash=createHash('sha256'),check=createHash('sha256'),file=path.join(dir,name+'.aes');
            await pipeline(input,async function* (chunks) {for await (const chunk of chunks){hash.update(chunk);yield chunk;}},
                createGzip({level:3}),cipher,fs.createWriteStream(file,{flags:'wx'}));
            const tag=cipher.getAuthTag();
            const decipher=createDecipheriv('aes-256-gcm',recovered,iv);decipher.setAAD(aad);decipher.setAuthTag(tag);
            let rows=0;
            await pipeline(fs.createReadStream(file),decipher,createGunzip(),new Writable({write(chunk,encoding,next){
                check.update(chunk);for(const b of chunk) if(b===10)rows++;next();
            }}));
            const checksum=hash.digest('hex');
            assert.equal(check.digest('hex'),checksum,'Backup readback mismatch');
            if(fields)assert.equal(rows,name==='veo_event_inbox'?state.inbox.n:state.calendar.n);
            manifest.files[name]={fields,iv:iv.toString('hex'),tag:tag.toString('hex'),checksum,rows};
        }
        fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest),{flag:'wx'});
        return dir;
    } finally {key.fill(0);recovered.fill(0);}
}

async function verify() {
    const owner = await row("SELECT user_id FROM veo_accounts WHERE active AND role='owner' LIMIT 1");
    assert(owner);
    const health=(await row('SELECT public.veo_owner_storage_health($1) h',[owner.user_id])).h;
    assert.equal(health.history.slots,1024);
    assert.equal(health.history.shards.length,2);
    const counts = await row('SELECT jsonb_array_length(public.veo_collection_status($1)) pages',[owner.user_id]);
    assert(counts.pages>0);
    const check=await row(`SELECT NOT EXISTS(SELECT FROM public.veo_event_inbox WHERE
        (status='done' AND conversation_key IS NOT NULL) OR (status<>'done' AND conversation_key IS NULL)) valid,
        NOT EXISTS(SELECT FROM pg_index WHERE NOT indisvalid AND indrelid IN ('public.veo_event_inbox'::regclass,'suno_history.calendar'::regclass)) indexes,
        NOT EXISTS(SELECT FROM unnest(ARRAY['anon','authenticated']) r WHERE
         has_table_privilege(r,'public.suno_event_history','SELECT') OR has_table_privilege(r,'public.veo_calendar_messages','SELECT')
         OR has_function_privilege(r,'public.veo_owner_storage_health(uuid)','EXECUTE') OR has_schema_privilege(r,'suno_history','USAGE')) private`);
    assert(check.valid && check.indexes && check.private,'Integrity or access check failed');
    await db.query('SET LOCAL ROLE service_role');
    await db.query('SELECT * FROM public.suno_event_history LIMIT 1');
    await db.query('SELECT * FROM public.veo_calendar_messages LIMIT 1');
    await db.query('RESET ROLE');
    report.verified={...check,accessible_pages:counts.pages,shards:health.history.shards};
}
try {
    await db.connect();
    if(mode!=='--verify')report.resources=await capacity();
    await db.query(mode==='--verify'?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN ISOLATION LEVEL READ COMMITTED');
    await db.query("SET LOCAL statement_timeout='45s';SET LOCAL lock_timeout='1s';SET LOCAL idle_in_transaction_session_timeout='120s';SET LOCAL timezone='UTC';SET LOCAL jit=off");
    const installed=await row('SELECT sha256 FROM app_private.suno_workspace_migration_files WHERE filename=$1 AND project_ref=$2',[filename,project]);
    if(mode==='--verify'){
        assert.equal(installed?.sha256,sha256,'Installed migration digest differs');
        await verify();
        report.after=await bytes();
        const state=await snapshot();
        const proof=fs.existsSync(proofPath)?JSON.parse(fs.readFileSync(proofPath,'utf8')):null;
        report.snapshot_matches_preflight=proof?.stateHash===digest(JSON.stringify(state));
        report.events=state.inbox.n;report.calendar=state.calendar.n;
        await db.query('ROLLBACK');
    } else {
        assert(!installed,'Migration already installed');
        assert(await row("SELECT 1 FROM app_private.schema_migrations WHERE version='202611280101'"));
        assert((await row(`SELECT NOT EXISTS(SELECT FROM public.veo_event_inbox
           WHERE status<>'done' OR lease_until IS NOT NULL OR received_at>now()-interval '1 hour') idle`)).idle,'Active inbox');
        const meta=await metadata(),state=await snapshot();
        assert.equal(meta.functions.length,functions.length);
        report.before=await bytes();
        assert(report.before.db_bytes<400000000,'Insufficient database budget');
        report.events=state.inbox.n;report.calendar=state.calendar.n;
        report.stateHash=digest(JSON.stringify(state));report.schemaHash=digest(JSON.stringify(meta));
        if(mode==='--apply'){
            const proof=JSON.parse(fs.readFileSync(proofPath,'utf8'));
            assert(proof.rollback_verified && proof.sha256===sha256 && proof.schemaHash===report.schemaHash &&
                proof.stateHash===report.stateHash && proof.token===process.argv[3] &&
                Date.now()-Date.parse(proof.started)<3600000,'Fresh matching reviewed preflight required');
        }
        report.backup=await backup(meta,state);
        await db.query("SAVEPOINT rehearsal; SET LOCAL suno.history_upgrade='verified'; LOCK TABLE public.veo_event_inbox, public.veo_calendar_messages IN ACCESS EXCLUSIVE MODE NOWAIT");
        // READ COMMITTED supplies a fresh snapshot after acquiring both locks.
        assert(digest(JSON.stringify(await snapshot()))===report.stateHash &&
            digest(JSON.stringify(await metadata()))===report.schemaHash,'Data or schema changed since backup');
        await db.query(transactionalMigrationSql(source));
        await db.query('INSERT INTO app_private.suno_workspace_migration_files(filename,sha256,project_ref) VALUES($1,$2,$3)',[filename,sha256,project]);
        await verify();
        assert(digest(JSON.stringify(await snapshot()))===report.stateHash,'Logical data changed');
        report.packed=await bytes();
        assert(report.packed.inbox_bytes+report.packed.calendar_bytes<report.before.inbox_bytes+report.before.calendar_bytes,'No space savings');
        if(mode==='--preflight'){
            await db.query('ROLLBACK TO rehearsal');
            assert(digest(JSON.stringify(await snapshot()))===report.stateHash && digest(JSON.stringify(await metadata()))===report.schemaHash,'Rollback differs');
            assert(!(await row("SELECT to_regclass('suno_history.calendar') present")).present);
            await db.query('ROLLBACK');
            report.rollback_verified=true;
            report.token=digest(JSON.stringify(report)).slice(0,24);
            fs.writeFileSync(proofPath,JSON.stringify(report,null,2));
        } else {
            await db.query('COMMIT');
            report.committed=true;
            report.after=await bytes();
            fs.writeFileSync('.private/history-installed.json',JSON.stringify(report,null,2));
        }
    }
} catch (e) {
    await db.query('ROLLBACK').catch(()=>{});
    report.error={code:e.code||'FAILED',message:e.message.slice(0,140),position:e.position};
    process.exitCode=1;
} finally {
    await db.end().catch(()=>{});
    console.log(JSON.stringify(report,null,2));
}
