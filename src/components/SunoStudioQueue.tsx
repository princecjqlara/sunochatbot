'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { studioFilterNames, studioFilters, type StudioQueueItem } from '@/lib/suno-studio-queue';

const field = 'mt-1 w-full rounded border border-slate-300 bg-white px-3 py-2 text-slate-900';
const endpoint = '/api/workspace/studio';
const formatTime = (value: string) => new Date(value).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) + ' PHT';
const label = (value: string) => value.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());
type Report = { enabled: boolean; items: StudioQueueItem[]; total: number };

function PaidFiles({ order }: { order: StudioQueueItem }) {
    const [files, setFiles] = useState<{ audio: string; video: string } | null>(null);
    const [status, setStatus] = useState('');
    async function verify() {
        setStatus('Checking…');
        try {
            const response = await fetch(endpoint, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
                body: JSON.stringify({ action: 'files', order_id: order.id, version: order.version })
            });
            const result = await response.json();
            if (!response.ok || !result.audio || !result.video) throw Error();
            setFiles(result);
            setStatus('');
        } catch { setStatus('Check payment and Studio files, then refresh.'); }
    }
    if (!files) return <div><button className="underline" disabled={status === 'Checking…'} onClick={verify}>Verify Drive files</button> {status}</div>;
    return <div className="flex gap-4 underline">
        {[files.audio, files.video].map((id, i) => <a key={id} href={'https://drive.google.com/file/d/' + id + '/view'}
            target="_blank" rel="noopener noreferrer">{i ? 'Full video' : 'Full song'}</a>)}
    </div>;
}

function StudioStep({ order }: { order: StudioQueueItem }) {
    const manualJob = order.job_kind && ['Send', 'SunoSubmit', 'SunoCollect', 'DriveSync'].includes(order.job_kind);
    const steps: Record<string, string> = {
        api_intake: 'Sending the approved brief to Studio.',
        api_approve: 'Checking the approved draft with Studio.',
        api_rewrite: 'Studio is revising the lyrics.',
        api_poll: order.job_kind === 'OrderProduce' ? 'Studio is producing the song and filing the exports in Drive.' : 'Studio is writing the lyrics.',
        enroll: 'Use scripts/studio-desk.ps1 on the Studio desktop to enroll this order.',
        local_approval: 'Use scripts/studio-desk.ps1 on the Studio desktop to apply the approved lyrics.',
        package: 'Select the take, render, verify and package it on the Studio desktop.',
        verification: 'Staff review needed. Verify the receipt and record the payment in Sales.',
        poll: manualJob ? 'If Studio shows this job as held, run RunHeld on the Studio desktop.' : 'Waiting for the Studio worker.'
    };
    if (!steps[order.stage] && !order.song_id) return null;
    return <div className="space-y-1 break-all rounded bg-slate-50 p-3">
        {steps[order.stage] && <p className="break-normal">{steps[order.stage]}</p>}
        {order.stage === 'enroll' && <p>Order <code>{order.id}</code></p>}
        {order.song_id && <p>Song <code>{order.song_id}</code></p>}
        {order.job_id && <p>{order.job_kind || 'Studio'} job <code>{order.job_id}</code></p>}
    </div>;
}

export default function SunoStudioQueue({ page, refresh }: { page: string; refresh: number }) {
    const [filters, setFilters] = useState({ handoff: 'all', payment: 'all', preview: 'all', final: 'all' });
    const [offset, setOffset] = useState(0);
    const [attempt, setAttempt] = useState(0);
    const [report, setReport] = useState<Report | null>(null);
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        const params = new URLSearchParams({ ...filters, offset: String(offset) });
        if (page) params.set('page_id', page);
        setLoading(true);
        setError('');
        fetch(endpoint + '?' + params, { signal: controller.signal, cache: 'no-store' })
            .then(async response => {
                const body = await response.json();
                if (!response.ok) throw Error(body.error || 'Studio queue unavailable.');
                if (controller.signal.aborted) return;
                if (body.enabled && offset > 0 && offset >= body.total) {
                    setOffset(Math.max(0, offset - 25));
                    return;
                }
                setReport(body);
            })
            .catch(err => {
                if (controller.signal.aborted) return;
                setReport(null);
                setError(err.message);
            })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [page, filters, offset, refresh, attempt]);

    async function update(event: FormEvent<HTMLFormElement>, order: StudioQueueItem) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const linking = order.stage === 'staff' && !order.sale_id;
        const delivery = order.stage === 'staff' && !linking;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            const response = await fetch(endpoint, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    order_id: order.id, version: order.version, action: linking ? 'link_sale' : delivery ? 'delivered' : 'takeover',
                    sale_id: linking ? form.get('sale_id') : undefined,
                    reason: form.get('reason'), confirmed: form.get('confirmed') === 'on'
                })
            });
            const body = await response.json();
            if (!response.ok) throw Error(body.error || 'Update unconfirmed. Refresh before retrying.');
            setNotice(linking ? 'Sale linked. Payment status follows Sales.' : delivery ? 'Staff delivery recorded.' : 'Bot stopped. Staff now handle this order.');
            setAttempt(n => n + 1);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Refresh the queue before retrying.');
        } finally {
            setBusy(false);
        }
    }

    if (!report?.enabled && !error) return null;
    return <section className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4" aria-labelledby="studio-title">
        <header className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="studio-title" className="text-xl font-bold">Studio queue</h2>
            <button className="rounded border bg-white px-3 py-2 text-sm disabled:opacity-40" disabled={busy || loading}
                onClick={() => setAttempt(n => n + 1)}>Refresh queue</button>
        </header>
        <p className="text-sm text-slate-600">The Page filter above applies here. Verify payments in Sales. Delivery records distinguish bot sends from staff confirmations.</p>
        <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {studioFilterNames.map(key => <label key={key}>{studioFilters[key].label}
                <select className={field} value={filters[key]} disabled={busy} onChange={event => {
                    setFilters({ ...filters, [key]: event.target.value });
                    setOffset(0);
                    setNotice('');
                }}>
                    {Object.entries(studioFilters[key].options).map(([value, text]) =>
                        <option key={value} value={value}>{text}</option>)}
                </select>
            </label>)}
        </div>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        {notice && <p role="status" className="text-emerald-800">{notice}</p>}
        {loading && <p role="status">Loading orders…</p>}
        {!loading && report?.enabled && <>
            {report.items.map(order => {
                const staff = order.stage === 'staff';
                const linking = staff && !order.sale_id;
                const status = staff ? 'Handed to staff' : order.stage === 'verification' ? 'Payment review' : label(order.stage);
                return <article className="space-y-3 rounded-lg border bg-white p-4 text-sm" key={order.id + ':' + order.version}>
                    <header className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h3 className="text-base font-semibold">{order.contact_name || 'Client'}</h3>
                            <p className="text-slate-600">{order.page_name} · {order.assignee_name} · {formatTime(order.updated_at)}</p>
                        </div>
                        <span className="rounded bg-slate-100 px-2 py-1 font-semibold">{status}</span>
                    </header>
                    {order.handoff_reason && <p>Handoff reason — {label(order.handoff_reason)}</p>}
                    <StudioStep order={order} />
                    {order.approved_export && order.payment === 'paid' && (staff || order.stage === 'delivered') && <PaidFiles order={order} />}
                    <dl className="grid gap-3 border-y py-3 sm:grid-cols-3">
                        <div><dt className="text-slate-500">Trimmed preview</dt>
                            <dd>{order.preview_at ? formatTime(order.preview_at) : 'Not sent'}</dd></div>
                        <div><dt className="text-slate-500">Song payment</dt>
                            <dd className={order.payment === 'paid' ? 'font-semibold text-emerald-700' : ''}>
                                {studioFilters.payment.options[order.payment]}</dd></div>
                        <div><dt className="text-slate-500">Full song</dt>
                            <dd>{studioFilters.final.options[order.delivery]}{order.delivered_at && ' · ' + formatTime(order.delivered_at)}</dd></div>
                    </dl>
                    <p>Lyrics revisions {order.lyrics_revisions} · Song revisions {order.song_revisions} · Reminders sent {order.reminders}</p>
                    <nav className="flex flex-wrap gap-4 underline">
                        <Link href={`/dashboard/contacts/${order.contact_id}?pageId=${order.page_id}`}>Contact profile</Link>
                        {order.sale_id && <Link href={`/dashboard/workspace?view=sales&page_id=${order.page_id}&contact_id=${order.contact_id}&sale_id=${order.sale_id}`}>Sales & payments</Link>}
                        {linking && <Link href={`/dashboard/workspace?view=sales&page_id=${order.page_id}&contact_id=${order.contact_id}`}>Open Sales for this client</Link>}
                    </nav>
                    {order.delivery === 'pending' && (order.busy ? <p>Processing. Refresh before taking action.</p>
                        : linking && !order.matching_sales.length ? <p>No matching sale yet. Check Sales for a new PHP song sale for this client, Page, assigned Makata and quoted price, then refresh.</p>
                        : staff && !linking && order.payment !== 'paid' ? <p>Full delivery requires verified payment in full.</p>
                        : <details>
                            <summary className="cursor-pointer font-semibold">{linking ? 'Link a matching sale' : staff ? 'Record manual delivery' : 'Take over from bot'}</summary>
                            <form className="mt-3 space-y-3" onSubmit={event => update(event, order)}>
                                {linking && <label className="block">New sales matching this client, Page, Makata and price
                                    <select name="sale_id" className={field} required defaultValue="">
                                        <option disabled value="">Choose a sale</option>
                                        {order.matching_sales.map(sale => <option key={sale.sale_id} value={sale.sale_id}>
                                            {formatTime(sale.created_at)} · {sale.sale_id}
                                        </option>)}
                                    </select>
                                </label>}
                                <label className="block">Reason or delivery note
                                    <input name="reason" required minLength={3} maxLength={500} className={field} /></label>
                                <label className="flex items-start gap-2">
                                    <input type="checkbox" name="confirmed" required />
                                    {linking ? 'I checked the sale ID for this song. This link is permanent and keeps the bot stopped.'
                                        : staff ? 'I sent the full song to this client. This action records delivery only.'
                                        : 'Stop all Studio replies and reminders for this order.'}
                                </label>
                                <button disabled={busy} className="rounded bg-slate-900 px-3 py-2 text-white disabled:opacity-40">
                                    {linking ? 'Link sale' : staff ? 'Confirm manual delivery' : 'Stop bot and take over'}
                                </button>
                            </form>
                        </details>)}
                </article>;
            })}
            {!report.total && <p>No Studio orders match these filters.</p>}
            <div className="flex justify-between gap-2 text-sm">
                <button className="underline disabled:opacity-40" disabled={!offset || busy} onClick={() => setOffset(n => n - 25)}>Previous orders</button>
                <span>{report.total} Studio orders</span>
                <button className="underline disabled:opacity-40" disabled={offset + 25 >= report.total || busy} onClick={() => setOffset(n => n + 25)}>Next orders</button>
            </div>
        </>}
    </section>;
}
