import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { historyOwner } from '../src/lib/suno-history-owner.mjs';

it('installs on an isolated owner, stores only ciphertext and refuses a Core destination',async()=>{
    const db = new PGlite();
    const sql=readFileSync('database/suno-history-owner.sql','utf8');
    try {
        await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE pages(id uuid)');
        await expect(db.exec(sql)).rejects.toThrow(/standalone Suno/);
        await db.exec('ROLLBACK; DROP TABLE pages');
        await db.exec(sql);
        const {rows:[grants]}=await db.query(`SELECT
          has_table_privilege('anon','suno_encrypted_history_v1','select') AS anon,
          has_table_privilege('authenticated','suno_encrypted_history_v1','select') AS staff,
          has_table_privilege('service_role','suno_encrypted_history_v1','delete') AS remove,
          has_table_privilege('service_role','suno_encrypted_history_v1','update') AS edit`);
        expect(grants).toEqual({anon:false,staff:false,remove:false,edit:false});
        await db.exec('SET ROLE service_role');
        const ref='z'.repeat(20);
        const token=Buffer.from(JSON.stringify({ref,role:'service_role'})).toString('base64url');
        const replica=historyOwner({SUNO_HISTORY_OWNER_REF:ref,SUNO_HISTORY_OWNER_SERVICE_KEY:'test.'+token+'.test',
            NEXT_PUBLIC_SUPABASE_URL:'https://cxgynadprukyeuqbchbs.supabase.co',
            SUNO_HISTORY_DATA_KEY:Buffer.alloc(32,2).toString('base64url')},async(url,init)=>{
            if(init.method==='POST'){
                const {lookup,ciphertext}=JSON.parse(init.body);
                const insert=await db.query('INSERT INTO suno_encrypted_history_v1 VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING 1',[lookup,ciphertext]);
                return new Response('',{status:insert.rows.length?201:409});
            }
            const id=new URL(url).searchParams.get('lookup').slice(3);
            const {rows}=await db.query('SELECT ciphertext FROM suno_encrypted_history_v1 WHERE lookup=$1',[id]);
            return Response.json(rows);
        });
        const pointer={tenant:'tenant',page:'page',slot:512,key:'event-1',batch:1};
        const raw=JSON.stringify({entry:[{id:'page',text:'sample'}]});
        await replica.publish(pointer,raw);
        await replica.publish(pointer,raw);
        expect(await replica.read(pointer)).toBe(raw);
        expect(await replica.read({...pointer,page:'elsewhere'})).toBeNull();
        const {rows}=await db.query('SELECT * FROM suno_encrypted_history_v1');
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain('sample');
    } finally { await db.close(); }
},120000);
