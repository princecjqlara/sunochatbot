import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/get-session';
import { getSupabaseAdmin } from '@/lib/supabase';
import { studioFilterNames, studioFilters } from '@/lib/suno-studio-queue';
import { readVeoRpc } from '@/lib/veo-report-read';
import { studioCall } from '@/lib/suno-studio-api';
import { studioPage } from '@/lib/suno-studio-config';
import { orderFiles } from '@/lib/suno-studio-orders';
import { uuid } from '@/lib/veo-workspace';

export const dynamic = 'force-dynamic';

const reply = (data: unknown, status = 200) =>
    NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

function failure(error: unknown) {
    const code = (error as { code?: string })?.code;
    if (code === '42501' || code === 'ACCOUNT_SUSPENDED') return reply({ error: 'Studio assignment access required.' }, 403);
    if (code === '40001' || code === '23505') return reply({ error: 'This order changed or is being processed. Refresh before retrying.' }, 409);
    if (code === '22023') return reply({ error: 'Check the order stage and verified balance before continuing.' }, 400);
    return reply({ error: 'Studio queue unavailable. Refresh before retrying.' }, 503);
}

export async function GET(request: NextRequest) {
    if (process.env.SUNO_STUDIO_ENABLED !== 'true') return reply({ enabled: false });
    try {
        const actor = (await getSessionFromRequest(request))?.user.id;
        if (!actor) return reply({ error: 'Sign in required.' }, 401);
        const params = request.nextUrl.searchParams;
        const page = params.get('page_id'), offset = Number(params.get('offset') ?? 0);
        const filter = (key: keyof typeof studioFilters) => params.get(key) ?? 'all';
        if ((page !== null && !uuid(page)) || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000000 ||
            studioFilterNames.some(key => !Object.hasOwn(studioFilters[key].options, filter(key)))) {
            return reply({ error: 'Invalid Studio filters.' }, 400);
        }
        const result = await readVeoRpc(getSupabaseAdmin(), 'suno_studio_report', {
            p_actor: actor, p_page: page, p_offset: offset, p_handoff: filter('handoff'),
            p_payment: filter('payment'), p_preview: filter('preview'), p_final: filter('final')
        });
        return result.error ? failure(result.error) : reply({ enabled: true, items: result.data.items, total: result.data.total });
    } catch (error) {
        return failure(error);
    }
}

export async function POST(request: NextRequest) {
    if (process.env.SUNO_STUDIO_ENABLED !== 'true') return reply({ enabled: false }, 404);
    if (request.headers.get('origin') !== request.nextUrl.origin) return reply({ error: 'Same-origin request required.' }, 403);
    try {
        const actor = (await getSessionFromRequest(request))?.user.id;
        if (!actor) return reply({ error: 'Sign in required.' }, 401);
        const data = await request.json().catch(() => null);
        if (data?.action === 'files' && uuid(data.order_id) && Number.isSafeInteger(data.version) && data.version > 0) {
            const access = () => getSupabaseAdmin().rpc('suno_studio_delivery', {
                p_actor: actor, p_order: data.order_id, p_version: data.version
            });
            const first = await access();
            if (first.error) return failure(first.error);
            const d = first.data.data;
            const page = studioPage(first.data.page);
            if (!page?.orderApi || d.pageId !== page.pageId || d.pageName !== page.pageName) return reply({}, 403);
            const files = await orderFiles(data.order_id, d, { call: studioCall });
            if (Object.entries(files).some(([key, value]) => d[key] !== value)) return reply({ error: 'Files changed. Check Studio.' }, 409);
            const current = await access();
            if (current.error) return failure(current.error);
            return reply({ audio: files.fullId, video: files.fullVideoId });
        }
        if (!uuid(data?.order_id) || !Number.isSafeInteger(data.version) || data.version < 1 || data.version > 2147483647 ||
            !['takeover', 'delivered', 'link_sale'].includes(data.action) || typeof data.reason !== 'string' ||
            data.reason.trim().length < 3 || data.reason.trim().length > 500 ||
            (data.action === 'link_sale' && !uuid(data.sale_id)) || data.confirmed !== true) {
            return reply({ error: 'Choose a current order, action and reason. Confirm the action.' }, 400);
        }
        const result = await getSupabaseAdmin().rpc('suno_studio_staff_action', {
            p_actor: actor, p_order: data.order_id, p_version: data.version,
            p_action: data.action, p_reason: data.reason.trim(), p_sale: data.action === 'link_sale' ? data.sale_id : null
        });
        return result.error ? failure(result.error) : reply(result.data);
    } catch (error) {
        return failure(error);
    }
}
