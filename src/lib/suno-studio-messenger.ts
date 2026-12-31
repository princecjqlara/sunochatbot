import { getChatbotInboundInquiry } from '@/legacy-runtime/lib/chatbot-inbound';
import {
    classifyChatbotStopIntent, getChatbotContactState, hasReachedChatbotDetailTarget, isChatbotContactAllowed
} from '@/legacy-runtime/lib/chatbot-control';
import { isChatbotHumanPaused } from '@/legacy-runtime/lib/chatbot-human-takeover';
import { getLiveChatbotLeadStage } from '@/legacy-runtime/lib/chatbot-lead-stage';
import { STANDARD_REPLY_WINDOW_MS } from './human-agent-window';
import { messengerTimestamp } from './messenger-timestamp';
import { recordOutboundMessageEvent } from './outbound-message-events';
import { getAutomationPageScope } from './page-automation-scope';
import { getSupabaseAdmin } from './supabase';
import { isSunoSongConfig, normalizeSunoDetails } from './suno-business';
import { sendSunoMessage } from './suno-message-send';
import { studioEnabled, studioPage } from './suno-studio-config';

type Inbound = {
    pageId: string; contactId: string; mid: string; text: string; at: string;
    details: Record<string, string> | null; attachment: boolean;
};

function unavailable(): never {
    throw new Error('Studio contact is unavailable');
}

async function loadContact(pageId: string, key: 'id' | 'psid', value: string) {
    const db = getSupabaseAdmin();
    const [person, settings] = await Promise.all([
        db.from('contacts').select('id,psid,last_inbound_at,chatbot_enabled,pipeline_stage,pipeline_stage_source,pipeline_stage_updated_at')
            .eq('page_id', pageId).eq(key, value).maybeSingle(),
        db.from('chatbot_configs').select('enabled,trial_mode_enabled,trial_contact_id,business_domain,instructions,details_to_collect,details_completion_percent,stop_when_details_collected')
            .eq('page_id', pageId).maybeSingle()
    ]);
    if (person.error || settings.error || !person.data) unavailable();
    const contact = person.data;
    const config = settings.data;
    const state = await getChatbotContactState(db, pageId, contact.id);
    const lastInbound = Date.parse(contact.last_inbound_at);
    const elapsed = Date.now() - lastInbound;
    // Retained intake sets details_collected on completion. On the next turn its
    // pipeline guard relabels that same stopped conversation as qualified.
    const eligible = !!state && state.status === 'stopped' &&
        (state.stop_reason === 'details_collected' || state.stop_reason === 'qualified') &&
        contact.pipeline_stage === 'qualified' && contact.pipeline_stage_source === 'chatbot' &&
        contact.chatbot_enabled === true && !isChatbotHumanPaused(state) &&
        // A negotiated quote may cover multiple songs, deposits or other work.
        // Keep those conversations with the person who set the terms.
        !state.conversation_price_quote?.trim() &&
        config?.enabled === true && config.stop_when_details_collected === true &&
        isSunoSongConfig(config) && isChatbotContactAllowed(config, contact.id) &&
        (!state.history_start_at || Date.parse(state.history_start_at) <= lastInbound) &&
        elapsed >= 0 && elapsed < STANDARD_REPLY_WINDOW_MS - 60_000;
    return { contact, config, state, eligible, lastInbound };
}

/** Run only after the signed retained handler has saved the intake and all holds.
 * Keep replies in provider order, including stop requests for existing orders. */
export async function captureStudioInbounds(payload: any, enqueue: (event: Inbound) => Promise<unknown>) {
    if (!studioEnabled() || payload?.object !== 'page' || !Array.isArray(payload.entry)) return;
    const db = getSupabaseAdmin();
    for (const entry of payload.entry) {
        if (!entry?.id || !Array.isArray(entry.messaging)) continue;
        const events = entry.messaging.filter((event: any) =>
            event?.sender?.id && event.sender.id !== entry.id &&
            (!event.recipient?.id || event.recipient.id === entry.id) &&
            !event.message?.is_echo && (event.message || event.postback));
        if (!events.length) continue;
        const { data, error } = await db.from('pages').select('id').eq('fb_page_id', entry.id).maybeSingle();
        if (error) unavailable();
        if (!data || studioPage(data.id)?.pageId !== entry.id) continue;
        for (const event of events) {
            const stamp = messengerTimestamp(event.timestamp ?? entry.time);
            const senderId = event.sender.id;
            const inquiry = getChatbotInboundInquiry(event, {
                facebookPageId: entry.id, senderId, entryTimestamp: entry.time
            });
            if (stamp === null || !inquiry) continue;
            const { contact, state, config, eligible, lastInbound } = await loadContact(data.id, 'psid', senderId);
            const text = event.message ? (event.message.text || '').trim() : inquiry.text;
            const stop = classifyChatbotStopIntent(text, { stopOnOptOut: true, stopOnRefusal: true });
            // An old qualified lead must never be enrolled just for writing back.
            // A retry can see 'qualified' already, but its original event still
            // predates the durable transition and matches the saved intake.
            const fresh = eligible && config && state && !stop && stamp === lastInbound &&
                stamp === Date.parse(state.last_inbound_at || '') &&
                stamp <= Date.parse(contact.pipeline_stage_updated_at) &&
                hasReachedChatbotDetailTarget(config, state.collected_details);
            const brief = fresh ? normalizeSunoDetails(state.collected_details) : {};
            await enqueue({
                pageId: data.id, contactId: contact.id, mid: inquiry.id, at: new Date(stamp).toISOString(),
                text, attachment: !!event.message?.attachments?.length,
                details: Object.keys(brief).length ? brief : null
            });
        }
    }
}

async function deliveryContext(pageId: string, contactId: string) {
    const route = studioPage(pageId);
    if (!studioEnabled() || !route) unavailable();
    const db = getSupabaseAdmin();
    const [page, scope, context] = await Promise.all([
        db.from('pages').select('fb_page_id,access_token').eq('id', pageId).maybeSingle(),
        getAutomationPageScope(db),
        loadContact(pageId, 'id', contactId)
    ]);
    if (page.error || !page.data?.access_token || page.data.fb_page_id !== route.pageId ||
        (scope && !scope.includes(pageId)) || !context.eligible || !context.contact.psid) unavailable();
    const historyStartAt = context.state?.history_start_at || null;
    const { fb_page_id: facebookPageId, access_token: accessToken } = page.data;
    const psid = context.contact.psid;
    return { facebookPageId, accessToken, psid, historyStartAt, lastInbound: context.lastInbound };
}

export async function checkStudioContact(pageId: string, contactId: string): Promise<void> {
    if (await getLiveChatbotLeadStage(await deliveryContext(pageId, contactId))) unavailable();
}

export async function sendStudioText(
    pageId: string, contactId: string, text: string, reference: string, guard?: () => Promise<void>
): Promise<string> {
    if (!text.trim() || text.length > 2000 || !reference.trim()) throw new Error('Invalid Studio message');
    const supabase = getSupabaseAdmin();
    const initial = await deliveryContext(pageId, contactId);
    let beforeReservation = true;
    const result = await sendSunoMessage({
        supabase, pageId, contactId, message: text, historyStartAt: initial.historyStartAt,
        // Different revisions may contain identical chunks. Deduplicate by the
        // stable version and part reference, including ambiguous provider sends.
        sourceKey: 'studio:' + reference, allowRepeat: true,
        args: [initial.facebookPageId, initial.accessToken, initial.psid, text, 'RESPONSE'],
        checkDelivery: async () => {
            const current = beforeReservation ? initial : await deliveryContext(pageId, contactId);
            beforeReservation = false;
            if (current.historyStartAt !== initial.historyStartAt || current.lastInbound !== initial.lastInbound ||
                current.facebookPageId !== initial.facebookPageId || current.psid !== initial.psid ||
                current.accessToken !== initial.accessToken) unavailable();
            if (await getLiveChatbotLeadStage(current)) unavailable();
            await guard?.();
        }
    });
    await recordOutboundMessageEvent(supabase, {
        pageId, contactId, sourceType: 'chatbot', sourceName: 'Suno Studio', messageKind: 'text', messageId: result.message_id
    });
    return result.message_id;
}
