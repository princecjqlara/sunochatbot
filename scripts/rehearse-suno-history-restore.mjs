// Local-only restore of the exact pre-upgrade COPY streams. No cloud credentials,
// persistent database, customer output, triggers or application workers.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDecipheriv} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {PGlite} from '@electric-sql/pglite';
import {unprotectBackupKey} from './lib/private-backup-key.mjs';
import {digest} from './lib/database-migration-safety.mjs';

const receipt=JSON.parse(readFileSync('.private/history-installed.json','utf8'));
assert(receipt.committed && receipt.project==='cxgynadprukyeuqbchbs');
const read=file=>readFileSync(receipt.backup+'/'+file);
const manifest=JSON.parse(read('manifest.json'));
assert(manifest.sha256===receipt.sha256 && manifest.project===receipt.project);
const key=unprotectBackupKey(read('key.dpapi'));
function restore(name){
    const item=manifest.files[name];
    const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(item.iv,'hex'));
    decipher.setAAD(Buffer.from([receipt.project,receipt.sha256,name].join('/')));
    decipher.setAuthTag(Buffer.from(item.tag,'hex'));
    const bytes=gunzipSync(Buffer.concat([decipher.update(read(name+'.aes')),decipher.final()]),{maxOutputLength:256*1024*1024});
    assert(digest(bytes)===item.checksum);
    return bytes;
}
const db=new PGlite();
let stage='metadata';
try {
    const {state,meta,source}=JSON.parse(restore('metadata'));
    assert(digest(source)===receipt.sha256 && digest(JSON.stringify(meta))===receipt.schemaHash &&
        digest(JSON.stringify(state))===receipt.stateHash);
    await db.exec(`SET timezone='UTC';
        CREATE TABLE veo_calendar_messages(page_id uuid,message_id text,client_psid text,direction text,
            occurred_at timestamptz,source text,PRIMARY KEY(page_id,message_id));
        CREATE TABLE veo_event_inbox(event_key text PRIMARY KEY,page_id uuid,occurred_at timestamptz,payload jsonb,
            status text,attempts integer,lease_until timestamptz,last_error text,next_attempt_at timestamptz,received_at timestamptz);`);
    for(const [table,expected] of [['veo_calendar_messages',state.calendar],['veo_event_inbox',state.inbox]]){
        stage=table;
        const columns=manifest.files[table].fields;
        assert(/^[a-z_,]+$/.test(columns));
        await db.exec(`COPY ${table} (${columns}) FROM '/dev/blob'`,{blob:new Blob([restore(table)])});
        const {rows:[result]}=await db.query(`SELECT count(*)::int n,sum(hashtextextended(row(${columns})::text,0))::text a,
            sum(hashtextextended(row(${columns})::text,20261217))::text b FROM ${table}`);
        assert.deepEqual(result,expected);
        console.log(JSON.stringify({table,restored:result.n,matched:true}));
    }
} catch(error) {
    console.error('Offline recovery failed',stage,error.code||'incomplete');
    process.exitCode=1;
} finally { key.fill(0); await db.close(); }
