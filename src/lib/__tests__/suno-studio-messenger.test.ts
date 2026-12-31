import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createHmac } from 'node:crypto';

const mocks = vi.hoisted(() => ({
    db: { from: vi.fn(), rpc: vi.fn() }, scope: vi.fn(), live: vi.fn(), send: vi.fn(), record: vi.fn(),
    retained: vi.fn(), observe: vi.fn(), enqueue: vi.fn()
}));
vi.mock('@/lib/supabase', () => ({ getSupabaseAdmin: () => mocks.db }));
vi.mock('@/lib/page-automation-scope', () => ({ getAutomationPageScope: mocks.scope }));
vi.mock('@/legacy-runtime/lib/chatbot-lead-stage', () => ({ getLiveChatbotLeadStage: mocks.live }));
vi.mock('@/lib/facebook', () => ({ sendMessage: mocks.send }));
vi.mock('@/lib/outbound-message-events', () => ({ recordOutboundMessageEvent: mocks.record }));
vi.mock('@/legacy-runtime/app/api/facebook/webhook/route', () => ({ POST: mocks.retained }));
vi.mock('@/lib/suno-retained-events', () => ({ captureRetainedEvents: mocks.observe }));
vi.mock('@/lib/suno-studio-worker', () => ({ enqueueStudioInbound: mocks.enqueue }));

import { POST } from '@/app/api/facebook/webhook/route';
import { captureStudioInbounds, checkStudioContact, sendStudioText } from '../suno-studio-messenger';

const pageId = '00000000-0000-4000-8000-000000000001';
const contactId = 'customer';
const timestamp = Date.now() - 10_000;
const at = new Date(timestamp).toISOString();
const message = { timestamp, sender: { id: 'psid' }, message: { mid: 'first', text: 'English' } };
const payload = (events: unknown[]) => ({ object: 'page', entry: [{ id: '00077', messaging: events }] });
const body = JSON.stringify(payload([message]));
function request(valid = true) {
    const signature = createHmac('sha256', 'test-only').update(body).digest('hex');
    return new NextRequest('https://app.test/api/facebook/webhook', {
        method: 'POST', body, headers: { 'x-hub-signature-256': 'sha256=' + (valid ? signature : 'invalid') }
    });
}

let rows: Record<string, any>;
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('FACEBOOK_APP_SECRET', 'test-only');
    vi.stubEnv('SUNO_RETAINED_RUNTIME_ENABLED', 'true');
    vi.stubEnv('SUNO_STUDIO_ENABLED', 'true');
    vi.stubEnv('SUNO_STUDIO_PAGES', JSON.stringify({
        [pageId]: { pageName: 'Test', pageId: '00077', driveFolderId: 'Test_Folder_01', amountMinor: 100, assigneeId: pageId, payment: 'Test' }
    }));
    rows = {
        pages: { id: pageId, fb_page_id: '00077', access_token: 'token' },
        contacts: {
            id: contactId, psid: 'psid', last_inbound_at: at, pipeline_stage_updated_at: at,
            chatbot_enabled: true, pipeline_stage: 'qualified', pipeline_stage_source: 'chatbot'
        },
        chatbot_configs: {
            enabled: true, business_domain: 'song', stop_when_details_collected: true,
            details_to_collect: ['Lyrics language'], details_completion_percent: 100
        },
        chatbot_contact_states: {
            status: 'stopped', stop_reason: 'details_collected', last_inbound_at: at,
            collected_details: { 'Lyrics language': 'English', 'Preferred mood/style': 'Pop', 'unrecognized': 'discard' }
        }
    };
    mocks.db.from.mockImplementation((table: string) => {
        const query = {
            select: () => query, eq: () => query, maybeSingle: async () => ({ data: rows[table] })
        };
        return query;
    });
    mocks.scope.mockResolvedValue([pageId]);
    mocks.retained.mockImplementation(async () => Response.json({ success: true }));
    mocks.db.rpc.mockResolvedValue({ data: 'delivery', error: null });
    mocks.send.mockResolvedValue({ message_id: 'ack' });
});
afterEach(() => { vi.unstubAllEnvs(); });

it('waits for retained intake to persist, then enqueues a fresh canonical brief', async () => {
    rows.chatbot_contact_states.status = 'active';
    mocks.retained.mockImplementation(async (req: NextRequest) => {
        expect(await req.text()).toBe(body);
        rows.chatbot_contact_states.status = 'stopped';
        return Response.json({ success: true });
    });
    expect((await POST(request())).status).toBe(200);
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith({
        pageId, contactId, at, mid: 'first', text: 'English', attachment: false,
        details: { 'Lyrics language': 'English', 'Preferred mood/style': 'Pop' }
    });
});

it('rejects invalid signatures, suppresses failed intake, and requests redelivery if persistence fails', async () => {
    expect((await POST(request(false))).status).toBe(401);
    expect(mocks.retained).not.toHaveBeenCalled();
    mocks.retained.mockResolvedValueOnce(new Response('', { status: 503 }));
    expect((await POST(request())).status).toBe(503);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    mocks.enqueue.mockRejectedValueOnce(new Error('database unavailable'));
    expect((await POST(request())).status).toBe(503);
    expect(mocks.enqueue).toHaveBeenCalledOnce();
});

it('preserves the retained route when disabled and ignores unconfigured pages', async () => {
    vi.stubEnv('SUNO_STUDIO_ENABLED', 'false');
    expect((await POST(request(false))).status).toBe(200);
    expect(mocks.observe).toHaveBeenCalledOnce();
    expect(mocks.db.from).not.toHaveBeenCalled();
    vi.stubEnv('SUNO_STUDIO_ENABLED', 'true');
    vi.stubEnv('SUNO_STUDIO_PAGES', '{}');
    expect((await POST(request())).status).toBe(200);
    expect(mocks.enqueue).not.toHaveBeenCalled();
});

it('keeps only inbound messages and postbacks, including holds, opt outs and image-only receipts', async () => {
    rows.chatbot_contact_states.human_pause_status = 'held';
    await captureStudioInbounds(payload([
        { ...message, sender: { id: '00077' } }, { ...message, recipient: { id: 'another' } },
        { ...message, message: { ...message.message, is_echo: true } },
        { ...message, message: { mid: 'stop', text: 'STOP' } },
        { ...message, message: { mid: 'proof', attachments: [{ type: 'image', payload: { url: 'https://private.test' } }] } },
        { ...message, message: undefined, postback: { mid: 'revision', title: 'Revise' } }
    ]), mocks.enqueue);
    expect(mocks.enqueue.mock.calls.map(([item]) => item)).toEqual([
        { pageId, contactId, at, mid: 'stop', text: 'STOP', attachment: false, details: null },
        { pageId, contactId, at, mid: 'proof', text: '', attachment: true, details: null },
        { pageId, contactId, at, mid: 'revision', text: 'Revise', attachment: false, details: null }
    ]);
});

it('never enrolls an old qualification or a stop request, even if the legacy stop rule was disabled', async () => {
    rows.contacts.pipeline_stage_updated_at = new Date(timestamp - 1000).toISOString();
    rows.chatbot_contact_states.stop_reason = 'qualified';
    await captureStudioInbounds(payload([message]), mocks.enqueue);
    rows.contacts.pipeline_stage_updated_at = at;
    await captureStudioInbounds(payload([{ ...message, message: { mid: 'stop', text: 'Stop' } }]), mocks.enqueue);
    expect(mocks.enqueue.mock.calls.map(([item]) => item.details)).toEqual([null, null]);
});

it.each([
    ['chatbot_contact_states', { conversation_price_quote: 'Custom package' }],
    ['contacts', { chatbot_enabled: false }], ['contacts', { pipeline_stage_source: 'messenger' }],
    ['contacts', { pipeline_stage: 'opted_out' }], ['contacts', { last_inbound_at: new Date(timestamp - 86400000).toISOString() }],
    ['chatbot_contact_states', { human_pause_status: 'paused' }], ['chatbot_contact_states', { human_pause_status: 'checking' }],
    ['chatbot_contact_states', { human_pause_status: 'held' }], ['chatbot_contact_states', { stop_reason: 'refusal' }],
    ['chatbot_contact_states', { status: 'active' }], ['chatbot_configs', { enabled: false }],
    ['chatbot_configs', { trial_mode_enabled: true, trial_contact_id: 'other' }]
])('respects %s controls %j before reserving or generating', async (table, changes) => {
    Object.assign(rows[table], changes);
    await expect(checkStudioContact(pageId, contactId)).rejects.toThrow('unavailable');
    await expect(sendStudioText(pageId, contactId, 'Preview', 'order1')).rejects.toThrow('unavailable');
    expect(mocks.db.rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
});

it('checks page ownership and live lead changes again after reserving', async () => {
    mocks.scope.mockResolvedValueOnce([]);
    await expect(checkStudioContact(pageId, contactId)).rejects.toThrow('unavailable');
    mocks.live.mockResolvedValueOnce(null).mockResolvedValueOnce('qualified');
    await expect(sendStudioText(pageId, contactId, 'Preview', 'order1')).rejects.toThrow('unavailable');
    expect(mocks.db.rpc).toHaveBeenCalledOnce();
    expect(mocks.send).not.toHaveBeenCalled();
});

it('lets the worker suppress an obsolete payment reminder immediately before sending', async () => {
    const guard = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Paid'));
    await expect(sendStudioText(pageId, contactId, 'Reminder', 'order1', guard)).rejects.toThrow('Paid');
    expect(guard).toHaveBeenCalledTimes(2);
    expect(mocks.send).not.toHaveBeenCalled();
});

it('records provider acknowledgment with a stable per-revision key and only uses RESPONSE', async () => {
    rows.chatbot_contact_states.stop_reason = 'qualified';
    expect(await sendStudioText(pageId, contactId, 'Preview', 'order1:rev2')).toBe('ack');
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith('00077', 'token', 'psid', 'Preview', 'RESPONSE');
    expect(mocks.db.rpc).toHaveBeenCalledWith('reserve_chatbot_message', expect.objectContaining({
        p_source_key: 'studio:order1:rev2', p_allow_repeat: true
    }));
    expect(mocks.db.rpc).toHaveBeenCalledWith('finish_chatbot_message', { p_delivery_id: 'delivery', p_message_id: 'ack' });
    expect(mocks.record).toHaveBeenCalledWith(mocks.db, expect.objectContaining({
        pageId, contactId, messageId: 'ack', sourceType: 'chatbot'
    }));
});
