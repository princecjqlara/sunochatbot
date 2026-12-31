import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studioCall, studioFiles } from '../suno-studio-api';

const request = '12345678-fabc-41cd-9b8f-234567890123';
const session = 'deadbeef-0001-4000-a000-000000000001';
const automation = 'studio_automation_' + 'a'.repeat(48);
const input = { driveFolderId: 'page', pageName: 'Tea & Coffee 2', clientId: 'C-001', songId: 'SG-0123ABCD', revision: 2, cut: 3 };
const fetchMock = vi.fn();

beforeEach(() => {
    vi.stubEnv('SUNO_STUDIO_AUTOMATION_KEY', automation);
    vi.stubEnv('SUNO_STUDIO_PUBLISHABLE_KEY', 'public-test');
    vi.stubGlobal('fetch', fetchMock.mockReset());
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('Studio automation RPC', () => {
    it('keeps the exact contact UUID and Page routing outside the creative message', async () => {
        const routing = { pageId: '00077', crmPageId: session, orderId: request, driveFolderId: 'Test_Folder_01',
            contactId: 'ba000000-0000-4000-8000-000000000003' };
        const data = { expectedVersion: 1, intent: 'suggest_lyrics', message: 'Tea shop' };
        fetchMock.mockResolvedValueOnce(Response.json({ jobId: request }));
        await studioCall('POST', `/sessions/${session}/turns`, data, request, routing);
        const options = fetchMock.mock.calls[0][1];
        expect(options.headers).toMatchObject({
            'x-studio-page-id': routing.pageId, 'x-studio-crm-page-id': session,
            'x-studio-contact-id': routing.contactId, 'x-studio-drive-folder-id': routing.driveFolderId,
            'x-studio-order-id': request
        });
        expect(options.body).not.toContain(routing.contactId);
        await expect(studioCall('GET', `/jobs/${request}`, {}, undefined, { ...routing, contactId: 'PSID' }))
            .rejects.toThrow('studio_invalid_binding');
        expect(fetchMock).toHaveBeenCalledOnce();
    });
    it('refuses an owner credential in the automation slot', async () => {
        vi.stubEnv('SUNO_STUDIO_AUTOMATION_KEY', 'studio_owner_' + 'a'.repeat(48));
        await expect(studioCall('GET', '/health')).rejects.toThrow('studio_not_configured');
        expect(fetchMock).not.toHaveBeenCalled();
    });
    it('uses a fixed project and stable request UUID, then polls without a write token', async () => {
        const accepted = { songId: input.songId, jobId: request, sessionId: session, state: 'queued' };
        fetchMock.mockImplementation(() => Promise.resolve(Response.json(accepted)));
        const data = { expectedVersion: 1, intent: 'suggest_lyrics', message: 'Tea shop' };
        const route = `/sessions/${session}/turns`;
        await expect(studioCall('POST', route, data, request)).resolves.toEqual(accepted);
        await studioCall('POST', route, data, request);
        await studioCall('GET', `/jobs/${request}`);
        const [url, options] = fetchMock.mock.calls[0];
        expect(url).toBe('https://vmqladgbswonudbhjeve.supabase.co/rest/v1/rpc/studio_api');
        expect(options).toMatchObject({
            method: 'POST', redirect: 'error', cache: 'no-store',
            headers: { apikey: 'public-test', 'x-studio-key': automation, 'Content-Type': 'application/json' }
        });
        expect(JSON.parse(options.body)).toEqual({ verb: 'POST', route, data, request_id: request });
        expect(fetchMock.mock.calls[1][1].body).toBe(options.body);
        expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ verb: 'GET', route: `/jobs/${request}`, data: {} });
    });

    it('rejects missing UUIDs, stale inputs, wrong owner operations and oversized turns locally', async () => {
        const song = `/songs/${input.songId}`;
        for (const call of [
            studioCall('POST', '/sessions', { songId: input.songId }),
            studioCall('POST', '/device/claim', {}, request),
            studioCall('GET', '/documents'),
            studioCall('GET', '/jobs/../worker'),
            studioCall('POST', `${song}/suno-submit`, { revision: 0, draft: 1 }, request),
            studioCall('POST', `${song}/drive-sync`, { revision: 1, draft: 2, url: 'untrusted' }, request),
            studioCall('POST', `/sessions/${session}/turns`, {
                expectedVersion: 2, intent: 'suggest_revision', message: 'a'.repeat(4001)
            }, request)
        ]) await expect(call).rejects.toThrow('studio_invalid_request');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('redacts transport errors, provider messages and invalid responses', async () => {
        fetchMock.mockRejectedValueOnce(new Error('private-test'))
            .mockResolvedValueOnce(new Response('private-test', { status: 401 }))
            .mockResolvedValueOnce(new Response('private-test'));
        await expect(studioCall('GET', '/health')).rejects.toThrow(/^studio_transport_error$/);
        await expect(studioCall('GET', '/health')).rejects.toThrow(/^studio_http_401$/);
        await expect(studioCall('GET', '/health')).rejects.toThrow(/^studio_invalid_response$/);
        vi.stubEnv('SUNO_STUDIO_AUTOMATION_KEY', '');
        await expect(studioCall('GET', '/health')).rejects.toThrow(/^studio_not_configured$/);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
});

const entry = (path: string, name: string) =>
    `<a href="https://drive.google.com/${path}" target="_blank"><div class="flip-entry-title">${name}</div></a>`;
const folder = (id: string, name: string) => entry('drive/folders/' + id, name);
const listing = (html: string) => new Response(`<div class="flip-entries">${html}</div>`);
const label = 'SG-0123ABCD-R002-cut03';
const file = (id: string, name: string) => entry(`file/d/${id}/view?usp=drive_web`, name + '.mp3');
const preview = file('preview', label + '-highlight');
const full = file('full', label + '-full');

function bindDrive(files: string) {
    fetchMock.mockResolvedValueOnce(listing(folder('wrong-page', 'Tea &amp; Coffee') + folder('page', 'Tea &amp; Coffee 2')))
        .mockResolvedValueOnce(listing(folder('wrong-client', 'Alex-C-0011') + folder('client', 'Alex-C-001')))
        .mockResolvedValueOnce(listing(folder('wrong-song', 'SG-11223344') + folder('song', input.songId)))
        .mockResolvedValueOnce(listing(files));
}

describe('Studio Drive export selection', () => {
    it('refuses a same-name replacement folder before reading contacts', async () => {
        bindDrive(full + preview);
        await expect(studioFiles({...input, driveFolderId:'different'})).rejects.toThrow('studio_drive_page_mismatch');
        expect(fetchMock).toHaveBeenCalledOnce();
    });
    it('walks the exact bound tree without sending Studio headers or downloading audio', async () => {
        bindDrive(file('old', 'SG-0123ABCD-R001-cut03-highlight') + full + preview);
        await expect(studioFiles(input)).resolves.toEqual({ previewId: 'preview', fullId: 'full' });
        expect(fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get('id'))).toEqual([
            '1UbWBIzz2wr-rv-0n2L_LIQpY_5dlfE9j', 'page', 'client', 'song'
        ]);
        for (const [, options] of fetchMock.mock.calls) expect(options.headers).not.toHaveProperty('x-studio-key');
    });
    it.each([
        ['missing highlight', full],
        ['previous cut', full + file('old', 'SG-0123ABCD-R002-cut02-highlight')],
        ['wrong song', full + file('wrong', 'SG-11223344-R002-cut03-highlight')],
        ['duplicate', full + preview + file('other', label + '-highlight')],
        ['same file id', full + file('full', label + '-highlight')],
        ['folder', full + folder('folder', label + '-highlight.mp3')],
        ['unexpected host', full + preview.replace('drive.google.com', 'example.invalid')]
    ])('withholds exports on %s', async (_, files) => {
        bindDrive(files);
        await expect(studioFiles(input)).rejects.toThrow('studio_drive_');
    });
    it('stops on ambiguous client matches', async () => {
        fetchMock.mockResolvedValueOnce(listing(folder('page', 'Tea &amp; Coffee 2')))
            .mockResolvedValueOnce(listing(folder('a', 'Alex-C-001') + folder('b', 'Bea-C-001')));
        await expect(studioFiles(input)).rejects.toThrow('studio_drive_missing_or_ambiguous');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
