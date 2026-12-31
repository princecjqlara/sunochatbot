// Read-only. No cron dispatch, writes, customer content, credential output or manual replay.
import {existsSync,readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {Client} from 'pg';
import {assertProjectCredentials} from './lib/database-migration-safety.mjs';

const env=parseEnv(readFileSync('.env.local','utf8'));
const {connectionString}=assertProjectCredentials(env,'cxgynadprukyeuqbchbs');
const url=new URL(connectionString);
url.search='';
const caFile='.private/suno-ca.crt';
const ssl={rejectUnauthorized:true};
if(existsSync(caFile))ssl.ca=readFileSync(caFile,'utf8');
const db=new Client({connectionString:url.href,ssl,connectionTimeoutMillis:10000});
db.on('error',()=>{});
const row=async sql=>(await db.query(sql)).rows[0];
const report={checked_at:new Date().toISOString(),attention:[]};
try {
    await db.connect();
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;SET LOCAL statement_timeout='12s'");
    const {health}=await row('SELECT public.veo_storage_status() health');
    report.primary={bytes:health.database_bytes,budget:health.database_budget_bytes,
        to_bulk_pause:Math.max(0,350000000-health.database_bytes),to_critical:Math.max(0,400000000-health.database_bytes),
        status:health.status,metrics_ok_at:health.metrics_ok_at,maintenance_at:health.maintenance_at,
        resource_metrics_at:health.resource_metrics_at,disk_fresh:health.metrics_fresh,
        resources_fresh:health.resource_metrics_fresh,resource_pressure:health.resource_pressure,
        optional_work_paused:health.optional_work_paused};
    if(!health.metrics_fresh || !health.resource_metrics_fresh)report.attention.push('stale_host_metrics');
    if(health.resource_pressure || !health.maintenance_healthy || health.status!=='healthy')report.attention.push('storage_health');
    report.maintenance=await row(`SELECT count(*) FILTER(WHERE status='succeeded')::int succeeded,
        count(*) FILTER(WHERE status='failed')::int failed,max(end_time) last_completion
        FROM cron.job_run_details r JOIN cron.job j USING(jobid)
        WHERE j.jobname='veo-storage-protection' AND j.active AND start_time>now()-interval '2 hours'`);
    if(report.maintenance.failed || !report.maintenance.succeeded)report.attention.push('maintenance_runs');
    report.inbox=await row(`SELECT count(*)::int total,max(received_at) latest,
        count(*) FILTER(WHERE status<>'done')::int pending,
        count(*) FILTER(WHERE suno_batch IS NOT NULL)::int packed,
        count(*) FILTER(WHERE payload<>'{}'::jsonb)::int with_payload
        FROM public.veo_event_inbox`);
    report.followups=await row(`SELECT count(*) FILTER(WHERE status='pending')::int pending,
        count(*) FILTER(WHERE status='pending' AND due_at<now())::int overdue,
        count(*) FILTER(WHERE status='ready_manual')::int manual_drafts,
        count(*) FILTER(WHERE status='failed')::int historical_failures FROM public.chatbot_follow_up_jobs`);
    if(report.followups.overdue) report.attention.push('overdue_followups');
    report.calendar=(await db.query(`SELECT tableoid::regclass::text AS partition,count(*)::int AS records
        FROM suno_history.calendar GROUP BY 1 ORDER BY 1`)).rows;
    const {installed,scheduled}=await row(`SELECT to_regclass('suno_history.overflow_policy') IS NOT NULL AND
        to_regprocedure('suno_history.overflow_tick()') IS NOT NULL AS installed,
        EXISTS(SELECT FROM cron.job WHERE jobname='suno-history-overflow' AND active AND schedule='* * * * *'
            AND command ILIKE '%suno_history.overflow_tick()%') AS scheduled`);
    report.overflow={installed,scheduled,enabled:false};
    if(installed){
        const cfg=await row(`SELECT enabled,start_bytes::int,last_check,last_result,
            coalesce(last_check>now()-interval '3 minutes',false) recent,
            (SELECT count(*)::int FROM suno_history.placement WHERE published_at IS NOT NULL) published,
            (SELECT count(*)::int FROM suno_history.placement WHERE published_at IS NULL) staged
            FROM suno_history.overflow_policy WHERE singleton`);
        if(!cfg)throw Error('policy');
        Object.assign(report.overflow,cfg);
        if(cfg.enabled && (!cfg.recent || !['below_threshold','staged','published'].includes(cfg.last_result)))
            report.attention.push('overflow_check');
        if(cfg.enabled){
            const destinations=(await db.query('SELECT shard,bytes::int FROM suno_history.remote_capacity ORDER BY shard')).rows;
            report.overflow.destinations=destinations;
            if(destinations.length!==2 || destinations.some(({shard,bytes},i)=>shard!==i || !(bytes>0 && bytes+2097152<350000000)))
                report.attention.push('destination_capacity');
        }
    }
    if(!installed || !scheduled || !report.overflow.enabled)report.attention.push('automatic_overflow_inactive');
    await db.query('ROLLBACK');
    const response=await fetch('https://sunoworkspace.vercel.app/api/workspace/storage-health',
        {method:'GET',redirect:'error',signal:AbortSignal.timeout(10000)});
    report.public_site={anonymous_status:response.status,provider_error:response.headers.get('x-vercel-error')};
    await response.body?.cancel();
    if(response.status!==401)report.attention.push('site_unavailable_or_unexpected_access');
    process.exitCode=report.attention.length?2:0;
} catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    report.attention.push('incomplete_check');
    report.code=error.code||'unavailable';
    process.exitCode=1;
} finally {
    await db.end().catch(()=>{});
    console.log(JSON.stringify(report,null,2));
}
