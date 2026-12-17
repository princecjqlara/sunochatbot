// Independent of Vercel. Only the Suno measurement RPC is writable.
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {parseStorageMetrics} from '../src/lib/database-resource-health.ts';

const project='cxgynadprukyeuqbchbs';
const origin='https://'+project+'.supabase.co';
const env=parseEnv(readFileSync(new URL('../.env.local',import.meta.url),'utf8'));
const key=env.SUPABASE_SERVICE_ROLE_KEY;
const mode=process.argv[2]||'--check';
let stage='config';
async function request(path,init){
    const response=await fetch(origin+path,{...init,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8500)});
    if(!response.ok)throw Error('Unavailable');
    const body=await response.text();
    if(body.length>5000000)throw Error('Oversize');
    return body;
}
async function rpc(name,params={}){
    return JSON.parse(await request('/rest/v1/rpc/'+name,{method:'POST',
        headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(params)}));
}
function summarize(s){
    return {status:s.status,sampled:s.resource_metrics_at,disk_ok:s.metrics_fresh,resources_ok:s.resource_metrics_fresh,
        pressure:s.resource_pressure,paused:s.optional_work_paused,bytes:s.database_bytes};
}
try{
    if(!['--check','--publish'].includes(mode) || (env.NEXT_PUBLIC_SUPABASE_URL||env.SUPABASE_URL)?.replace(/\/$/,'')!==origin)throw Error();
    const claims=JSON.parse(Buffer.from(key.split('.')[1],'base64url'));
    if(claims.role!=='service_role'||claims.ref!==project)throw Error();
    stage='status';
    const before=await rpc('veo_storage_status');
    const age=Date.parse(before.checked_at)-Date.parse(before.resource_metrics_at);
    // Let the hosted sampler take precedence when it is already running.
    if(mode==='--publish'&&before.metrics_fresh===true&&before.resource_metrics_fresh===true&&age>=0&&age<50000){
        console.log(JSON.stringify({fresh:true,...summarize(before)}));
    }else{
        stage='provider';
        const text=await request('/customer/v1/privileged/metrics',{headers:{
            Authorization:'Basic '+Buffer.from('service_role:'+key).toString('base64')}});
        const sample=parseStorageMetrics(text);
        if(sample.resource_metrics_available!==true)throw Error('Incomplete');
        if(mode==='--check'){
            console.log(JSON.stringify({wrote:false,provider:sample,stored:summarize(before)}));
        }else{
            stage='checkpoint';
            const after=await rpc('veo_record_storage_metrics',{p_metrics:sample});
            if(after.metrics_fresh!==true||after.resource_metrics_fresh!==true||
                after.disk_size_bytes!==sample.disk_size_bytes||after.resource_metrics_at===before.resource_metrics_at)throw Error();
            console.log(JSON.stringify({wrote:true,...summarize(after)}));
        }
    }
}catch{
    console.error(JSON.stringify({error:'Suno monitor failed',stage}));
    process.exitCode=1;
}
