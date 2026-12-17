import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/get-session';
import { getSupabaseAdmin } from '@/lib/supabase';
import { workspaceScope, uuid } from '@/lib/veo-workspace';
import { historyOwner } from '@/lib/suno-history-owner.mjs';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) => NextResponse.json(data, {
    status, headers: { 'Cache-Control': 'private, no-store' }
});

// Keep the exact event key out of the URL, referrers and browser history.
export async function POST(request: NextRequest) {
    if (request.headers.get('origin') !== request.nextUrl.origin) return reply({ error: 'Same origin required' }, 403);
    try {
        const actor = (await getSessionFromRequest(request))?.user?.id;
        if (!actor) return reply({ error: 'Sign in required' }, 401);
        const body = await request.json().catch(() => null);
        const page = body?.page_id, key = body?.event_key;
        if (!uuid(page) || typeof key !== 'string' || !key || key.length > 200) return reply({ error: 'Page and event key required' }, 400);
        const scope = await workspaceScope(actor);
        if (scope?.role !== 'owner' || !scope.launch_at || !scope.page_ids.includes(page)) return reply({ error: 'Owner access required' }, 403);
        const db = getSupabaseAdmin(request.signal);
        const lookup = () => db.from('veo_event_inbox').select('suno_slot,suno_batch,received_at,occurred_at')
            .eq('page_id',page).eq('event_key',key).eq('status','done').maybeSingle();
        const { data: row, error } = await lookup();
        if (error) throw error;
        if (!row || !row.suno_batch) return reply({ error: 'No packed event found' }, 404);
        let payload;
        if (process.env.SUNO_HISTORY_OWNER_READS === 'true' && row.suno_slot >= 512) {
            const raw = await historyOwner().read({ tenant:scope.tenant_id, page, key, slot:row.suno_slot, batch:row.suno_batch },request.signal);
            if (raw !== null) payload = JSON.parse(raw);
        }
        if (payload === undefined) {
            const result = await db.from('suno_event_history').select('payload').eq('page_id',page).eq('event_key',key).single();
            if (result.error || !result.data?.payload) throw Error();
            payload = result.data.payload;
        }
        const check = await lookup();
        if (check.error || check.data?.suno_batch !== row.suno_batch || check.data?.suno_slot !== row.suno_slot) throw Error();
        const current = await workspaceScope(actor);
        if (current?.role !== 'owner' || current.tenant_id !== scope.tenant_id || !current.launch_at || !current.page_ids.includes(page))
            return reply({ error: 'Access changed' }, 403);
        return reply({ archived:true, record:{ page_id:page, event_key:key, occurred_at:row.occurred_at, received_at:row.received_at, payload } });
    } catch {
        return reply({ error:'History unavailable. Check the archive and retry.' },503);
    }
}
