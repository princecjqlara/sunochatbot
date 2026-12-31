// Rollback only. This command never installs or releases Studio.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { Client } from 'pg'
import { assertProjectCredentials, digest, VEO_TARGET_PROJECT } from './lib/database-migration-safety.mjs'
import { migrationConnectionOptions } from './lib/migration-retry.mjs'
import { transactionalMigrationSql } from './lib/transactional-migration-sql.mjs'

const files = ['202612290101_suno_studio.sql','202612290102_suno_studio_staff.sql']
const migrations = files.map(name=>{
    const sql=readFileSync('supabase/migrations/'+name,'utf8').replace(/\r\n?/g,'\n')
    return {name,sha256:digest(sql),body:transactionalMigrationSql(sql)}
})
const config = assertProjectCredentials(parseEnv(readFileSync('.env.local','utf8')),VEO_TARGET_PROJECT)
const db = new Client({...await migrationConnectionOptions(config.connectionString),connectionTimeoutMillis:10000,query_timeout:20000})
db.on('error',()=>{})
const count = async()=>Number((await db.query("select count(*) n from pg_proc where pronamespace in ('public'::regnamespace,'app_private'::regnamespace) and proname like 'suno_studio_%'")).rows[0].n)
let phase='connect'
try {
    await db.connect()
    await db.query("begin isolation level repeatable read; set local statement_timeout='12s'; set local lock_timeout='2s'; set local idle_in_transaction_session_timeout='30s'")
    phase='check target'
    assert.equal(await count(),0)
    await db.query('savepoint before_studio')
    for (const migration of migrations) {
        phase=migration.name
        await db.query(migration.body)
    }
    phase='private access'
    const rows=(await db.query(`select proname,has_function_privilege('anon',oid,'execute') anon,
        has_function_privilege('authenticated',oid,'execute') logged_in,has_function_privilege('service_role',oid,'execute') service
        from pg_proc where pronamespace='public'::regnamespace and proname like 'suno_studio_%'`)).rows
    assert.equal(rows.length,8)
    assert(rows.every(r=>r.service && !r.anon && !r.logged_in))
    phase='ledger and queue compatibility'
    await db.query("select app_private.suno_studio_paid(null)")
    const actor=(await db.query("select user_id from veo_accounts where role='owner' and active limit 1")).rows[0]
    assert(actor)
    const report=await db.query("select public.suno_studio_report($1,null,'all','all','all','all',0)->>'total' n",[actor.user_id])
    assert.equal(report.rows[0].n,'0')
    const writes=(await db.query('select relname from pg_stat_xact_user_tables where n_tup_ins+n_tup_upd+n_tup_del>0')).rows
    assert(writes.every(w=>w.relname==='schema_migrations'))
    phase='rollback'
    await db.query('rollback to savepoint before_studio')
    assert.equal(await count(),0)
    assert.equal((await db.query("select to_regclass('public.suno_studio_orders') name")).rows[0].name,null)
    await db.query('rollback')
    console.log(JSON.stringify({passed:true,committed:false,project:config.project,migrations:migrations.map(({name,sha256})=>({name,sha256}))}))
} catch (error) {
    await db.query('rollback').catch(()=>{})
    console.error(JSON.stringify({passed:false,committed:false,phase,code:error.code??'unknown'}))
    process.exitCode=1
} finally {await db.end().catch(()=>{})}
