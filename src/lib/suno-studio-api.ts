import { listPublicFolderEntries } from './google-drive';
import { studioDriveRoot, validDestination } from './suno-studio-config';

// Studio is a separate project. Never pass the workspace service key to this RPC.
const ENDPOINT = 'https://vmqladgbswonudbhjeve.supabase.co/rest/v1/rpc/studio_api';
const SONG = /^SG-[A-F0-9]{8,12}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const version = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 999;

const creative = ['client','business','title','products','audience','benefit','action','message','language','sound'];
export function safeStudioText(value: unknown, max: number): value is string {
    return typeof value === 'string' && !!value.trim() && value.length <= max &&
        !/https?:|www\.|drive\.google|studio_(?:owner|automation)_|sb_secret_|[\w.+-]+@[\w.-]+\.\w+|(?:\d[ ().+-]*){10}|\b(?:gcash|payment|receipt|psid)\b|\u0000/i.test(value);
}

function allowed(verb: string, route: string, data: Record<string, unknown>, routing?: StudioRouting, requestId?: string) {
    const count = Object.keys(data).length;
    if (verb === 'GET' && count === 0 &&
        /^\/songs\/SG-[A-F0-9]{12}(?:\/(?:drive|artifacts|revisions\/[1-9]\d{0,2}\/drafts\/[1-9]\d{0,2}))?$/.test(route)) return true;
    if (verb === 'POST' && routing) {
        const clientId = 'C-' + routing.contactId.replaceAll('-', '').toUpperCase();
        if (route === '/songs') {
            return count === creative.length + 8 && data.pageId === routing.pageId &&
                typeof data.pageName === 'string' && data.pageName.endsWith(' [' + routing.pageId + ']') &&
                data.clientId === clientId && data.externalOrderId === routing.orderId &&
                data.rehearsal === false && typeof data.newClient === 'boolean' && data.clipSeconds === 30 &&
                version(data.targetSeconds) && Number(data.targetSeconds) >= 30 && Number(data.targetSeconds) <= 600 &&
                creative.every(k => safeStudioText(data[k], 4000));
        }
        const review = version(data.revision) && version(data.draft) && typeof data.reviewId === 'string' && /^[A-F0-9]{16}$/.test(data.reviewId);
        if (/^\/songs\/SG-[A-F0-9]{12}\/approvals$/.test(route)) {
            return count === 7 && review && data.decision === 'approve' && data.proceed === true &&
                data.actorId === clientId && data.eventId === requestId;
        }
        if (/^\/songs\/SG-[A-F0-9]{12}\/rewrites$/.test(route)) {
            return count === 4 && review && safeStudioText(data.feedback, 1500);
        }
    }
    const [root, group, id, action, extra] = route.split('/');
    if (root !== '' || extra !== undefined) return false;
    const size = Object.keys(data).length;
    if (verb === 'GET') {
        return size === 0 && (
            ['/health', '/worker', '/songs'].includes(route) ||
            (['jobs', 'sessions'].includes(group) && UUID.test(id) && action === undefined)
        );
    }
    if (verb !== 'POST') return false;
    if (route === '/sessions') return size === 1 && typeof data.songId === 'string' && SONG.test(data.songId);
    if (group === 'sessions' && UUID.test(id) && action === 'turns') {
        return size === 3 && Number.isSafeInteger(data.expectedVersion) && Number(data.expectedVersion) >= 1 &&
            (data.intent === 'suggest_lyrics' || data.intent === 'suggest_revision') &&
            typeof data.message === 'string' && !!data.message.trim() && [...data.message].length <= 4000;
    }
    if (group !== 'songs' || !SONG.test(id)) return false;
    if (['progress', 'verify', 'drive-plan'].includes(action)) return size === 0;
    return ['suno-submit', 'suno-collect', 'drive-sync'].includes(action) &&
        size === 2 && version(data.revision) && version(data.draft);
}

export type StudioRouting = {
    pageId: string; crmPageId: string; contactId: string; driveFolderId: string; orderId: string;
};

// Keep CRM identifiers out of lyric prompts and the strict legacy RPC data schema.
function routingHeaders(r: StudioRouting) {
    if (!validDestination(r.pageId, r.driveFolderId) ||
        ![r.crmPageId, r.contactId, r.orderId].every(value => typeof value === 'string' && UUID.test(value))) {
        throw new Error('studio_invalid_binding');
    }
    return {
        'x-studio-page-id': r.pageId, 'x-studio-crm-page-id': r.crmPageId,
        'x-studio-contact-id': r.contactId, 'x-studio-drive-folder-id': r.driveFolderId,
        'x-studio-order-id': r.orderId
    };
}

/** The caller persists a UUID for each logical write and reuses it on transport retries. */
export async function studioCall(
    verb: 'GET' | 'POST', route: string, data: Record<string, unknown> = {}, requestId?: string, routing?: StudioRouting
): Promise<any> {
    if (!allowed(verb, route, data, routing, requestId) || (verb === 'POST' && !UUID.test(requestId || ''))) {
        throw new Error('studio_invalid_request');
    }
    const automation = process.env.SUNO_STUDIO_AUTOMATION_KEY?.trim();
    const apikey = process.env.SUNO_STUDIO_PUBLISHABLE_KEY?.trim();
    if (!automation || !/^studio_automation_[A-Za-z0-9_-]{40,90}$/.test(automation) || !apikey || typeof window !== 'undefined') throw new Error('studio_not_configured');
    const metadata = routing ? routingHeaders(routing) : {};
    let response: Response;
    try {
        response = await fetch(ENDPOINT, {
            method: 'POST',
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(12000),
            headers: { apikey, 'x-studio-key': automation, 'Content-Type': 'application/json', ...metadata },
            body: JSON.stringify({ verb, route, data, request_id: verb === 'POST' ? requestId : undefined })
        });
    } catch {
        throw new Error('studio_transport_error');
    }
    // Never propagate remote text, request arguments, or transport details into staff logs.
    if (!response.ok) throw new Error(`studio_http_${response.status}`);
    const result = await response.json().catch(() => null);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('studio_invalid_response');
    return result;
}

type Entry = Awaited<ReturnType<typeof listPublicFolderEntries>>['entries'][number];

function unique(entries: Entry[], folder: boolean, match: (name: string) => boolean) {
    const matches = entries.filter(entry => entry.isFolder === folder && match(entry.name));
    if (matches.length !== 1) throw new Error('studio_drive_missing_or_ambiguous');
    const { id, url } = matches[0];
    const expected = folder ? `/drive/folders/${id}` : `/file/d/${id}/view`;
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || url.split('?')[0] !== `https://drive.google.com${expected}`) {
        throw new Error('studio_drive_invalid_entry');
    }
    return id;
}

async function children(id: string) {
    try {
        return (await listPublicFolderEntries(id, 8000)).entries;
    } catch {
        throw new Error('studio_drive_unavailable');
    }
}

/** Studio's worker reports counts, not URLs. Walk only the bound public folder path.
 * Never infer a preview from a generic file, another cut, a folder, or a full export. */
export async function studioFiles(input: {
    pageName: string; driveFolderId: string; clientId: string; songId: string; revision: number; cut: number;
}): Promise<{ previewId: string; fullId: string }> {
    const { pageName, clientId, songId, revision, cut } = input;
    if (typeof pageName !== 'string' || !pageName.trim() ||
        typeof clientId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(clientId) ||
        typeof songId !== 'string' || !SONG.test(songId) || !version(revision) || !version(cut)) {
        throw new Error('studio_invalid_binding');
    }
    const page = unique(await children(studioDriveRoot), true, name => name === pageName);
    if (page !== input.driveFolderId) throw new Error('studio_drive_page_mismatch');
    const client = unique(await children(page), true, name => name.endsWith(`-${clientId}`));
    const song = unique(await children(client), true, name => name === songId);
    const entries = await children(song);
    const label = `${songId}-R${String(revision).padStart(3, '0')}-cut${String(cut).padStart(2, '0')}`;
    const previewId = unique(entries, false, name => name === `${label}-highlight.mp3`);
    const fullId = unique(entries, false, name => name === `${label}-full.mp3`);
    if (previewId === fullId) throw new Error('studio_drive_invalid_entry');
    return { previewId, fullId };
}
