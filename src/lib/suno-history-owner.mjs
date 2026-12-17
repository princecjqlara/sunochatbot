import {createCipheriv,createDecipheriv,createHmac,hkdfSync,randomBytes} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';

const core = 'cxgynadprukyeuqbchbs';
const unavailable = () => new Error('Suno history owner unavailable');
const check = value => { if (!value) throw unavailable(); };

/** Optional server-only encrypted projection. No URLs or keys come from an event. */
export function historyOwner(env = process.env, transport = fetch) {
    const project = env.SUNO_HISTORY_OWNER_REF;
    check(/^[a-z]{20}$/.test(project || '') && project !== core);
    check(env.NEXT_PUBLIC_SUPABASE_URL === 'https://' + core + '.supabase.co');
    const credential = env.SUNO_HISTORY_OWNER_SERVICE_KEY;
    const claims = JSON.parse(Buffer.from(credential?.split('.')[1] || '', 'base64url').toString());
    check(claims.role === 'service_role' && claims.ref === project && credential !== env.SUPABASE_SERVICE_ROLE_KEY);
    const secret = Buffer.from(env.SUNO_HISTORY_DATA_KEY || '', 'base64url');
    check(secret.length === 32 && secret.toString('base64url') === env.SUNO_HISTORY_DATA_KEY);
    const derive = name => hkdfSync('sha256',secret,project,'suno/history/v1/'+name,32);
    const lookupKey = derive('lookup'), dataKey = derive('content');
    const endpoint = 'https://' + project + '.supabase.co/rest/v1/suno_encrypted_history_v1';
    function lookup(pointer) {
        const {tenant,page,key,batch,slot} = pointer;
        check(tenant && page && key && Number.isSafeInteger(batch) && batch > 0 &&
            Number.isInteger(slot) && slot >= 512 && slot <= 1023);
        return createHmac('sha256',lookupKey).update(JSON.stringify([core,tenant,page,key,batch,slot])).digest('hex');
    }
    async function request(suffix, body, signal) {
        return transport(endpoint+suffix,{
            method:body ? 'POST' : 'GET', redirect:'error', cache:'no-store',
            signal:AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]),
            headers:{apikey:credential,Authorization:'Bearer '+credential,'Content-Type':'application/json'},
            body:body && JSON.stringify(body)
        });
    }
    async function read(pointer,signal) {
        const id = lookup(pointer);
        const response = await request('?select=ciphertext&lookup=eq.'+id,undefined,signal);
        check(response.ok);
        const rows = await response.json();
        check(Array.isArray(rows) && rows.length <= 1);
        if (!rows.length) return null;
        const encoded = rows[0].ciphertext;
        check(typeof encoded === 'string' && encoded.length <= 180000);
        const bytes = Buffer.from(encoded,'base64url');
        check(bytes.length > 28 && bytes.toString('base64url') === encoded);
        const cipher = createDecipheriv('aes-256-gcm',dataKey,bytes.subarray(0,12));
        cipher.setAAD(Buffer.from(id,'hex'));
        cipher.setAuthTag(bytes.subarray(12,28));
        return gunzipSync(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]),
            {maxOutputLength:65536}).toString('utf8');
    }
    async function publish(pointer,raw) {
        const id = lookup(pointer),iv = randomBytes(12);
        check(typeof raw === 'string' && Buffer.byteLength(raw)<=65536);
        const cipher = createCipheriv('aes-256-gcm',dataKey,iv);
        cipher.setAAD(Buffer.from(id,'hex'));
        const body = Buffer.concat([cipher.update(gzipSync(raw)),cipher.final()]);
        const ciphertext = Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url');
        const response = await request('',{lookup:id,ciphertext});
        check(response.ok || response.status === 409);
        check(await read(pointer) === raw);
    }
    return {read,publish};
}
