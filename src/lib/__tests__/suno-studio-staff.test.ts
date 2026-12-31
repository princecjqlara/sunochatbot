import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/workspace/studio/route';
import SunoStudioQueue from '@/components/SunoStudioQueue';

const { rpc, session } = vi.hoisted(() => ({ rpc: vi.fn(), session: vi.fn() }));
vi.mock('@/lib/get-session', () => ({ getSessionFromRequest: session }));
vi.mock('@/lib/supabase', () => ({ getSupabaseAdmin: () => ({ rpc }) }));
vi.mock('next/link', () => ({ default: 'a' }));

const actor = '00000000-0000-4000-8000-000000000001';
const page = '00000000-0000-4000-8000-000000000002';
const order = '00000000-0000-4000-8000-000000000003';
const origin = 'https://example.test';
const url = origin + '/api/workspace/studio';
const post = (data: object, source = origin) => POST(new NextRequest(url, {
    method: 'POST', headers: { origin: source }, body: JSON.stringify(data)
}));
const delivery = { order_id: order, version: 5, action: 'delivered', reason: '  Delivery sent  ', confirmed: true };
let view: ReturnType<typeof create> | undefined;

beforeEach(() => {
    vi.stubEnv('SUNO_STUDIO_ENABLED', 'true');
    session.mockResolvedValue({ user: { id: actor } });
});
afterEach(() => {
    if (view) act(() => view?.unmount());
    view = undefined;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
});

it('does not query CRM when disabled, unauthenticated, cross-origin or improperly filtered', async () => {
    vi.stubEnv('SUNO_STUDIO_ENABLED', 'false');
    expect(await (await GET(new NextRequest(url))).json()).toEqual({ enabled: false });
    expect((await post(delivery)).status).toBe(404);
    vi.stubEnv('SUNO_STUDIO_ENABLED', 'true');
    session.mockResolvedValueOnce(null);
    expect((await GET(new NextRequest(url))).status).toBe(401);
    expect((await post(delivery, 'https://another.example'))).toHaveProperty('status', 403);
    for (const filter of ['preview=full', 'payment=toString', 'offset=-1', 'page_id=oops']) {
        expect((await GET(new NextRequest(url + '?' + filter))).status).toBe(400);
    }
    for (const change of [{ confirmed: false }, { version: 0 }, { reason: ' ' }, { action: 'paid' }]) {
        expect((await post({ ...delivery, ...change })).status).toBe(400);
    }
    expect(rpc).not.toHaveBeenCalled();
});

it('sends combined filters and versioned delivery updates using only the signed-in actor', async () => {
    rpc.mockResolvedValueOnce({ data: { total: 0, items: [] } });
    const list = await GET(new NextRequest(url + '?payment=paid&preview=sent&final=pending&handoff=staff&offset=25&page_id=' + page));
    expect(list.headers.get('cache-control')).toContain('no-store');
    expect(await list.json()).toEqual({ enabled: true, total: 0, items: [] });
    expect(rpc).toHaveBeenCalledWith('suno_studio_report', {
        p_actor: actor, p_page: page, p_offset: 25, p_payment: 'paid', p_preview: 'sent', p_final: 'pending', p_handoff: 'staff'
    });
    rpc.mockResolvedValueOnce({ error: { code: '40001', message: 'sensitive database error' } });
    const response = await post({ ...delivery, actor: order, paid: true });
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain('sensitive');
    expect(rpc).toHaveBeenCalledWith('suno_studio_staff_action', {
        p_actor: actor, p_order: order, p_version: 5, p_action: 'delivered', p_reason: 'Delivery sent', p_sale: null
    });
});

it('requires an explicit confirmed manual sale link and passes only the selected sale to the private action', async () => {
    const link = { ...delivery, action: 'link_sale' };
    expect((await post(link)).status).toBe(400);
    expect((await post({ ...link, sale_id: actor, confirmed: false })).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { stage: 'staff', version: 6 } });
    expect((await post({ ...link, sale_id: actor })).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('suno_studio_staff_action', {
        p_actor: actor, p_order: order, p_version: 5, p_action: 'link_sale', p_reason: 'Delivery sent', p_sale: actor
    });
});

it('renders the queue filters, separates paid delivery from unpaid review and scopes sales links', async () => {
    const record = {
        id: order, page_id: page, sale_id: 'sale', contact_id: 'client', version: 1, stage: 'staff',
        payment: 'unpaid', delivery: 'pending', updated_at: '2026-10-01T08:00:00Z', reminders: 2
    };
    const request = vi.fn().mockImplementation(async () => Response.json({ enabled: true, total: 1, items: [record] }));
    vi.stubGlobal('fetch', request);
    await act(async () => { view = create(createElement(SunoStudioQueue, { page, refresh: 0 })); });
    const root = view!.root;
    expect(root.findAllByType('select')).toHaveLength(4);
    expect(root.findAllByType('form')).toHaveLength(0);
    expect(root.findAllByType('a').some(a => a.props.href.includes('page_id=' + page + '&contact_id=client&sale_id=sale'))).toBe(true);
    record.payment = 'paid';
    await act(async () => { root.findAllByType('select')[1].props.onChange({ target: { value: 'paid' } }); });
    expect(request.mock.lastCall?.[0]).toContain('payment=paid');
    expect(request.mock.lastCall?.[0]).toContain('page_id=' + page);
    expect(root.findByType('summary').children.join('')).toBe('Record manual delivery');
    expect(root.findByProps({ name: 'confirmed' }).props.required).toBe(true);
    record.stage = 'verification';
    await act(async () => { root.findAllByType('select')[0].props.onChange({ target: { value: 'verification' } }); });
    expect(root.findByType('summary').children.join('')).toBe('Take over from bot');
    Object.assign(record, { stage: 'staff', payment: 'unbilled', sale_id: null,
        matching_sales: [{ sale_id: actor, created_at: record.updated_at }] });
    await act(async () => { root.findAllByType('select')[0].props.onChange({ target: { value: 'staff' } }); });
    expect(root.findByType('summary').children.join('')).toBe('Link a matching sale');
    expect(root.findByProps({ name: 'sale_id' }).props.required).toBe(true);
});
