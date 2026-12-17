import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {Client} from 'pg';
import {assertProjectCredentials,digest} from './lib/database-migration-safety.mjs';
import {historyOwner} from '../src/lib/suno-history-owner.mjs';

// One complete bounded Core batch. Publishing stores opaque IDs and ciphertext
// only. Local bodies remain available to exports, claims and recovery.
const env=parseEnv(readFileSync('.env.local','utf8'));
const {connectionString}=assertProjectCredentials(env,'cxgynadprukyeuqbchbs');
const url=new URL(connectionString);url.search='';
const db=new Client({connectionString:url.href,ssl:{rejectUnauthorized:true},connectionTimeoutMillis:10000});
db.on('error',()=>{});
const [id,mode='--preview']=process.argv.slice(2);
try {
    assert(/^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id)));
    await db.connect();
    await db.query("BEGIN READ ONLY;SET LOCAL statement_timeout='15s'");
    const {rows}=await db.query(`SELECT b.tenant_id tenant,b.page_id page,i.event_key key,i.suno_slot slot,b.row_count,
        suno_history.body(i.page_id,i.event_key,i.suno_slot,i.suno_batch)::text raw
        FROM suno_history.batches b JOIN public.veo_event_inbox i ON i.suno_batch=b.id AND i.page_id=b.page_id
        WHERE b.shard=1 AND b.id=$1 AND i.suno_slot>=512 ORDER BY i.event_key LIMIT 251`,[id]);
    await db.query('ROLLBACK');
    assert(rows.length && rows.length<=250 && rows.length===rows[0].row_count);
    const owner=historyOwner(env);
    const token=digest(JSON.stringify([env.SUNO_HISTORY_OWNER_REF,id,rows]));
    if(mode!=='--preview'){
        assert(mode==='--verify' || mode==='--publish='+token);
        for(const {raw,row_count,...identity} of rows){
            const pointer={...identity,batch:Number(id)};
            if(mode==='--verify')assert(await owner.read(pointer)===raw);
            else await owner.publish(pointer,raw);
        }
    }
    console.log(JSON.stringify({id,rows:rows.length,token,verified:mode!=='--preview',source_deleted:false}));
} catch {
    console.error('History verification incomplete. Check the batch, destination and credentials. Core remains authoritative.');
    process.exitCode=1;
} finally { await db.end().catch(()=>{}); }
