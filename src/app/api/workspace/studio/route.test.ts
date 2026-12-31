import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({ session: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/get-session', () => ({ getSessionFromRequest: mocks.session }));
vi.mock('@/lib/supabase', () => ({ getSupabaseAdmin: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/veo-report-read', () => ({ readVeoRpc: (_db: unknown, name: string, args: unknown) => mocks.rpc(name, args) }));

const id = '00000000-0000-4000-8000-000000000001';
const base = 'https://studio.example/api/workspace/studio';
const action = { action: 'delivered', order_id: id, version: 4, reason: ' Sent manually ', confirmed: true };
const post = (params = {}, origin = 'https://studio.example') => POST(new NextRequest(base, {
    method: 'POST', headers: { origin }, body: JSON.stringify({ ...action, ...params })
}));

beforeEach(() => {
    vi.stubEnv('SUNO_STUDIO_ENABLED', 'true');
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({ user: { id } });
    mocks.rpc.mockResolvedValue({ data: { items: [], total: 0 }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

it('hides the queue and prevents staff actions while disabled', async () => {
    vi.stubEnv('SUNO_STUDIO_ENABLED', 'false');
    expect(await (await GET(new NextRequest(base))).json()).toEqual({ enabled: false });
    expect((await post()).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
});

it('requires sign-in and same-origin writes', async () => {
    mocks.session.mockResolvedValue(null);
    expect((await GET(new NextRequest(base))).status).toBe(401);
    expect((await post()).status).toBe(401);
    expect((await post({}, 'https://other.example')).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
});

it('uses the signed identity for combined filters and omits unrelated fields', async () => {
    const r = await GET(new NextRequest(base + '?actor=other&page_id=' + id + '&payment=unpaid&preview=sent&final=pending&handoff=staff&offset=25'));
    expect(mocks.rpc).toHaveBeenCalledWith('suno_studio_report', {
        p_actor: id, p_page: id, p_payment: 'unpaid', p_preview: 'sent', p_final: 'pending', p_handoff: 'staff', p_offset: 25
    });
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(await r.json()).toEqual({ enabled: true, items: [], total: 0 });
});

it('rejects unknown filters and unconfirmed or invalid actions', async () => {
    for (const query of ['preview=paid', 'payment=__proto__', 'page_id=me', 'final=sent', 'offset=-1', 'handoff=done']) {
        expect((await GET(new NextRequest(base + '?' + query))).status).toBe(400);
    }
    for (const params of [{ confirmed: false }, { version: 0 }, { reason: ' ' }, { action: 'paid' }, { order_id: 'other' }]) {
        expect((await post(params)).status).toBe(400);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
});

it('supplies only staff action fields to the database, never financial flags or files', async () => {
    expect((await post({ actor: 'other', paid: true, file: 'other', sale_id: id })).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith('suno_studio_staff_action', {
        p_actor: id, p_order: id, p_version: 4, p_action: 'delivered', p_reason: 'Sent manually', p_sale: null
    });
});

it.each([['40001', 409], ['42501', 403], ['22023', 400], ['PGRST202', 503]])('returns safe errors for %s', async (code, status) => {
    mocks.rpc.mockResolvedValue({ error: { code, message: 'private field' } });
    const response = await post();
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain('private field');
});
