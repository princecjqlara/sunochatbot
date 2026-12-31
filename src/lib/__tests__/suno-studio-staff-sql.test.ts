import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [actor, outside, noPage, tenant, page, contact, sale, order] = [1, 2, 3, 4, 5, 6, 7, 8].map(id);
let db: PGlite;
const query = async (sql: string, args: unknown[] = []) => (await db.query<any>(sql, args)).rows[0];
const report = async (user = actor, payment = 'all', preview = 'all', final = 'all', handoff = 'all') =>
    (await query('SELECT suno_studio_report($1,NULL,$2,$3,$4,$5,0) result', [user, payment, preview, final, handoff])).result;
const act = async (action: string, version: number, user = actor) =>
    (await query("SELECT suno_studio_staff_action($1,$2,$3,$4,'Manual review') result", [user, order, version, action])).result;

beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA app_private;
        CREATE TABLE app_private.schema_migrations(version text PRIMARY KEY,description text);
        CREATE TABLE users(id uuid PRIMARY KEY,name text);
        CREATE TABLE pages(id uuid PRIMARY KEY,veo_tenant_id uuid,name text,fb_page_id text DEFAULT '00077');
        CREATE TABLE contacts(id uuid PRIMARY KEY,page_id uuid,name text);
        CREATE TABLE veo_accounts(user_id uuid PRIMARY KEY);
        CREATE TABLE suno_sales(id uuid PRIMARY KEY,tenant_id uuid,page_id uuid,contact_id uuid,payee_id uuid DEFAULT '${actor}',
            currency text DEFAULT 'PHP',created_at timestamptz DEFAULT now());
        CREATE TABLE suno_sale_charges(id uuid PRIMARY KEY,sale_id uuid,kind text,amount_minor bigint);
        CREATE TABLE suno_sale_payments(sale_id uuid,charge_id uuid,basis text,kind text,amount_minor bigint);
        CREATE TABLE veo_audit(tenant_id uuid,actor_id uuid,action text,entity_id uuid,reason text,before_value jsonb,after_value jsonb);
        CREATE FUNCTION veo_scope(uid uuid) RETURNS jsonb LANGUAGE sql AS $$
            SELECT jsonb_build_object('tenant_id','${tenant}','launch_at','2026-01-01','worker_ids',
                jsonb_build_array(CASE WHEN uid='${outside}' THEN uid ELSE '${actor}'::uuid END)) $$;
        CREATE FUNCTION veo_can_page(uid uuid,p uuid) RETURNS boolean LANGUAGE sql AS $$
            SELECT uid<>'${noPage}' AND p='${page}' $$;
        CREATE FUNCTION suno_sale_action(uid uuid, op text, body jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
        DECLARE sid uuid:=gen_random_uuid();
        BEGIN
            IF op<>'sale' OR uid<>'${actor}' OR body->>'payee_id'<>uid::text OR body->>'currency'<>'PHP'
             THEN RAISE EXCEPTION 'Expected assigned sale'; END IF;
            INSERT INTO suno_sales VALUES(sid,'${tenant}',(body->>'page_id')::uuid,(body->>'contact_id')::uuid);
            INSERT INTO suno_sale_charges VALUES(gen_random_uuid(),sid,'song',(body->>'amount_minor')::bigint);
            RETURN jsonb_build_object('sale_id',sid);
        END $$;
        INSERT INTO veo_accounts VALUES('${actor}');
        INSERT INTO users VALUES('${actor}','Assigned Makata');
        INSERT INTO pages VALUES('${page}','${tenant}','Page');
        INSERT INTO contacts VALUES('${contact}','${page}','Client'),('${id(14)}','${page}','Client 2');
        INSERT INTO suno_sales VALUES('${sale}','${tenant}','${page}','${contact}');
        INSERT INTO suno_sale_charges VALUES('${id(18)}','${sale}','song',50000);
        INSERT INTO suno_sale_payments VALUES('${sale}','${id(18)}','song','song',35000),('${sale}',NULL,'tip','tip',15000);`);
    await db.exec(readFileSync('supabase/migrations/202612290101_suno_studio.sql', 'utf8'));
    await db.exec(`
        INSERT INTO suno_studio_orders(id,page_id,contact_id,assignee_id,sale_id,stage,version,data) VALUES
        ('${order}','${page}','${contact}','${actor}','${sale}','verification',1,
            '{"previewSentAt":"2026-01-01T00:00:00Z","reminderCount":2,"fullId":"private_file","lyrics":"private_lyrics","songId":"SG-1234ABCD"}'),
        ('${id(9)}','${page}','${id(14)}','${actor}',NULL,'poll',2,
            '{"jobKind":"Send","jobId":"${id(15)}","handoffReason":"https://drive.google.com/forbidden"}'),
        ('${id(10)}','${page}','${contact}','${actor}',NULL,'delivered',3,
            '{"deliveredAt":"2026-01-02T00:00:00Z"}');
        UPDATE suno_studio_orders SET next_at=now() WHERE id='${order}';
        INSERT INTO app_private.suno_studio_inbox VALUES('${page}','evt','${order}',now(),'{}');`);
    await db.exec(readFileSync('supabase/migrations/202612290102_suno_studio_staff.sql', 'utf8'));
}, 60000);
afterAll(async () => { await db?.close(); });

it('scopes orders by active Page and assignment before combining filters and omits sensitive data', async () => {
    expect((await report(outside)).total).toBe(0);
    expect((await report(noPage)).total).toBe(0);
    for (const user of [outside, noPage]) await expect(act('takeover', 1, user)).rejects.toThrow(/assignment/);
    const queue = await report();
    expect(queue.total).toBe(3);
    expect(JSON.stringify(queue)).not.toMatch(/private_file|private_lyrics|drive.google.com/);
    const unpaid = await report(actor, 'unpaid', 'sent', 'pending', 'verification');
    expect(unpaid.total).toBe(1);
    expect(unpaid.items[0]).toMatchObject({ id: order, reminders: 2, song_id: 'SG-1234ABCD' });
    const held = await report(actor, 'unbilled', 'pending', 'pending', 'active');
    expect(held.items[0]).toMatchObject({ job_kind: 'Send', job_id: id(15) });
    expect((await report(actor, 'all', 'all', 'automatic')).total).toBe(1);
});

it('blocks active leases, stale updates and direct delivery before a takeover', async () => {
    await expect(act('delivered', 1)).rejects.toThrow(/transition/);
    await expect(act('takeover', 2)).rejects.toThrow(/changed/);
    await db.query("UPDATE suno_studio_orders SET lease_until=now()+interval '1 min' WHERE id=$1", [order]);
    await expect(act('takeover', 1)).rejects.toThrow(/worker active/);
    await db.query('UPDATE suno_studio_orders SET lease_until=NULL WHERE id=$1', [order]);
    expect(await act('takeover', 1)).toEqual({ stage: 'staff', version: 2 });
    expect(await query('SELECT next_at FROM suno_studio_orders WHERE id=$1', [order])).toEqual({ next_at: null });
    expect(await query('SELECT payload FROM app_private.suno_studio_inbox')).toEqual({ payload: null });
    await expect(act('takeover', 1)).rejects.toThrow(/changed/);
});

it('checks live payment before manual delivery and audits the staff member without copying job data', async () => {
    const files = (user = actor, version = 2) => query('SELECT suno_studio_delivery($1,$2,$3) files', [user, order, version]);
    await db.query("UPDATE suno_studio_orders SET data=data || $1::jsonb WHERE id=$2", [
        JSON.stringify({ orderApi: true, approvalMid: 'ack', approvedPreviewId: 'short', previewId: 'short' }), order
    ]);
    await expect(files()).rejects.toThrow(/Paid order/);
    await expect(act('delivered', 2)).rejects.toThrow(/Verified payment/);
    await db.exec(`INSERT INTO suno_sale_payments VALUES('${sale}','${id(18)}','song','song',15000)`);
    expect((await report(actor, 'paid', 'sent', 'pending', 'staff')).total).toBe(1);
    await expect(files(outside)).rejects.toThrow(/Paid order/);
    await expect(files(noPage)).rejects.toThrow(/Paid order/);
    await expect(files(actor, 1)).rejects.toThrow(/Paid order/);
    const granted = (await files()).files;
    expect(granted.data.fullId).toBe('private_file');
    expect(granted.data.lyrics).toBeUndefined();
    expect(await act('delivered', 2)).toEqual({ stage: 'delivered', version: 3 });
    expect((await report(actor, 'paid', 'sent', 'staff')).items[0]).toMatchObject({ id: order, delivery: 'staff' });
    expect((await report(actor, 'all', 'all', 'delivered')).total).toBe(2);
    await db.exec(`INSERT INTO suno_sale_payments VALUES('${sale}','${id(18)}','song','refund',10000)`);
    await expect(files(actor, 3)).rejects.toThrow(/Paid order/);
    expect((await report(actor, 'unpaid', 'sent', 'staff')).total).toBe(1);
    expect((await query('SELECT count(*)::int n FROM app_private.suno_studio_history')).n).toBe(2);
    await expect(act('takeover', 3)).rejects.toThrow(/transition/);
    const events = (await db.query('SELECT * FROM veo_audit')).rows;
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ actor_id: actor, entity_id: order, action: 'suno_studio_delivered', reason: 'Manual review' });
    expect(JSON.stringify(events)).not.toContain('private_file');
});

it('limits staff RPCs to private service calls', async () => {
    for (const name of ['suno_studio_delivery(uuid,uuid,integer)', 'suno_studio_staff_action(uuid,uuid,integer,text,text,uuid)', 'suno_studio_report(uuid,uuid,text,text,text,text,integer)']) {
        for (const role of ['anon', 'authenticated', 'service_role']) {
            expect((await query("SELECT has_function_privilege($1,$2,'EXECUTE') allowed", [role, name])).allowed).toBe(role === 'service_role');
        }
    }
});

it('links only a matching new manual sale after takeover, with a fresh version and no existing link', async () => {
    const client = id(50), task = id(51), target = id(52);
    const link = (saleId: string, version = 1, uid = actor) => query(
        "SELECT suno_studio_staff_action($1,$2,$3,'link_sale','Matched client and price',$4) AS result",
        [uid, task, version, saleId]);
    await db.exec(`
        INSERT INTO contacts VALUES('${client}','${page}','Manual client');
        INSERT INTO suno_studio_orders(id,page_id,contact_id,assignee_id,stage,data)
         VALUES('${task}','${page}','${client}','${actor}','staff','{"amountMinor":50000}');
        INSERT INTO suno_sales VALUES('${target}','${tenant}','${page}','${client}');
        INSERT INTO suno_sale_charges VALUES('${id(60)}','${target}','song',45000);`);
    await expect(link(target)).rejects.toThrow(/eligible/);
    await db.query('UPDATE suno_sale_charges SET amount_minor=50000 WHERE sale_id=$1', [target]);
    for (const [field, wrong, correct] of [
        ['currency', 'USD', 'PHP'], ['contact_id', contact, client], ['page_id', id(99), page],
        ['tenant_id', id(98), tenant], ['payee_id', outside, actor], ['created_at', '2001-01-01', '2099-01-01']
    ]) {
        await db.query('UPDATE suno_sales SET ' + field + '=$1 WHERE id=$2', [wrong, target]);
        await expect(link(target)).rejects.toThrow(/eligible/);
        await db.query('UPDATE suno_sales SET ' + field + '=$1 WHERE id=$2', [correct, target]);
    }
    const matches = (await report(actor, 'unbilled', 'pending', 'pending', 'staff')).items[0].matching_sales;
    expect(matches).toEqual([{ sale_id: target, created_at: expect.any(String) }]);
    await expect(link(target, 1, outside)).rejects.toThrow(/assignment/);
    await expect(link(target, 2)).rejects.toThrow(/changed/);
    expect((await link(target)).result).toEqual({ stage: 'staff', sale_id: target, version: 2 });
    await expect(link(target, 2)).rejects.toThrow(/eligible/);
    expect((await report(actor, 'unpaid', 'pending', 'pending', 'staff')).items[0].sale_id).toBe(target);
    expect((await query("SELECT after_value FROM veo_audit WHERE action='suno_studio_link_sale'")).after_value.sale_id).toBe(target);
});

it('accepts a single qualified event, leases desktop steps and bills the approved preview exactly once', async () => {
    const client = id(32);
    await db.query("INSERT INTO contacts VALUES($1,$2,'New client')", [client, page]);
    const enqueue = (mid: string, details: any = null) => query('SELECT suno_studio_enqueue($1,$2)', [
        { mid, pageId: page, contactId: client, at: new Date().toISOString(), details, text: 'APPROVE' },
        { assigneeId: actor, pageName: 'Page', amountMinor: 50000 }
    ]);
    const claim = async (desk = false) =>
        (await query('SELECT suno_studio_claim(ARRAY[$1::uuid],$2,1) AS item', [page, desk]))?.item;
    const save = (o: any, stage: string, extra = {}) =>
        query('SELECT suno_studio_finish($1,$2,$3,$4,$5,now())', [o.id, o.lease, o.incoming?.mid ?? null, stage, { ...o.data, ...extra }]);
    const current = async (o: any) => (await query('SELECT suno_studio_current($1,$2,$3,$4) AS valid',
        [o.id, o.lease, o.incoming?.mid ?? null, o.paid])).valid;
    await enqueue('no-brief');
    expect(await claim()).toBeUndefined();
    await enqueue('brief', { 'Business name': 'Example' });
    await enqueue('brief', { 'Business name': 'Duplicate' });
    const first = await claim();
    expect(first).toMatchObject({ stage: 'offer', incoming: null, paid: false,
        data: { pageId: '00077', details: { 'Business name': 'Example' } } });
    expect(await claim()).toBeUndefined();
    expect(await current(first)).toBe(true);
    await enqueue('consent');
    expect(await current(first)).toBe(false);
    await save(first, 'consent');
    await expect(save(first, 'consent')).rejects.toThrow(/Expired/);
    const consent = await claim();
    expect(consent.incoming.mid).toBe('consent');
    await save(consent, 'enroll');
    expect(await claim()).toBeUndefined();
    const enroll = await claim(true);
    await query('SELECT suno_studio_desk_finish($1,$2,true,null,null,null)', [enroll.id, enroll.lease]);
    const start = await claim();
    expect(start.stage).toBe('start');
    await save(start, 'lyrics_review');
    await enqueue('approve-lyrics');
    await save(await claim(), 'local_approval', { approvalMid: 'approve-lyrics' });
    const draft = await claim(true);
    const finalize = (rev: number) => query("SELECT suno_studio_desk_finish($1,$2,true,$3,1,'123456789ABCDEF0')", [draft.id, draft.lease, rev]);
    await expect(finalize(2)).rejects.toThrow(/Invalid approved draft/);
    await finalize(1);
    const submit = await claim();
    expect(submit).toMatchObject({ stage: 'submit', data: { revision: 1, draft: 1, reviewId: '123456789ABCDEF0' } });
    await save(submit, 'preview_review', { previewId: 'preview-file' });
    await enqueue('approve-song');
    const preview = await claim();
    await expect(save(preview, 'invoice', { approvedPreviewId: 'wrong-cut' })).rejects.toThrow(/Preview approval/);
    expect(preview.sale_id).toBeNull();
    await save(preview, 'invoice', { approvedPreviewId: 'preview-file' });
    await expect(save(preview, 'invoice', { approvedPreviewId: 'preview-file' })).rejects.toThrow(/Expired/);
    const bill = await claim();
    expect(bill.paid).toBe(false);
    expect((await query('SELECT count(*)::int n FROM suno_sales WHERE contact_id=$1', [client])).n).toBe(1);
    await db.query("INSERT INTO suno_sale_payments SELECT sale_id,id,'song','song',amount_minor FROM suno_sale_charges WHERE sale_id=$1", [bill.sale_id]);
    expect(await current(bill)).toBe(false);
    await save(bill, 'payment');
    expect((await claim()).paid).toBe(true);
});
