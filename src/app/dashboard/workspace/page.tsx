'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import WorkspaceAreas from '@/components/WorkspaceAreas';
import { canonicalView, salesViews, dashboardLocation } from '@/lib/suno-navigation';
import type { WorkspaceContact } from '@/components/VeoWorkspaceContacts';
import VeoPageState from '@/components/VeoPageState';
import { createSearchSchedule } from '@/lib/search-schedule';
import { startAdaptivePolling } from '@/lib/adaptive-polling';
import {sunoReportViews} from '@/lib/suno-report-views';
const PanelLoading = () => <VeoPageState title="Opening section" />;
const VeoWorkspaceContacts = dynamic(() => import('@/components/VeoWorkspaceContacts'), { loading: PanelLoading });
const VeoTelegramProfile = dynamic(() => import('@/components/VeoTelegramProfile'), { loading: PanelLoading });
const VeoJaucianIntegration = dynamic(() => import('@/components/VeoJaucianIntegration'), { loading: PanelLoading });
const VeoStaffOffboarding = dynamic(() => import('@/components/VeoStaffOffboarding'), { loading: PanelLoading });
const VeoStaffWarnings = dynamic(() => import('@/components/VeoStaffWarnings'), { loading: PanelLoading });
const VeoContactIdentitySync = dynamic(() => import('@/components/VeoContactIdentitySync'), { loading: PanelLoading });
const VeoAccountAccess = dynamic(() => import('@/components/VeoAccountAccess'), { loading: PanelLoading });
const VeoMemberSupervisors = dynamic(() => import('@/components/VeoMemberSupervisors'), { loading: PanelLoading });
const VeoNewClients = dynamic(() => import('@/components/VeoNewClients'), { loading: PanelLoading });
const VeoTelegramGroups = dynamic(() => import('@/components/VeoTelegramGroups'), { loading: PanelLoading });
const VeoClientDrawer = dynamic(() => import('@/components/VeoClientDrawer'), { loading: PanelLoading });
const VeoStorageHealth = dynamic(() => import('@/components/VeoStorageHealth'), { loading: PanelLoading });
const SunoHistoryLookup = dynamic(() => import('@/components/SunoHistoryLookup'), { loading: PanelLoading });
const SunoSalesWorkspace = dynamic(() => import('@/components/SunoSalesWorkspace'), { loading: PanelLoading });
const SunoSongWork = dynamic(() => import('@/components/SunoSongWork'), { loading: PanelLoading });
const SunoOperationsReport = dynamic(() => import('@/components/SunoOperationsReport'), { loading: PanelLoading });

const field = 'border border-slate-300 rounded px-3 py-2 bg-white text-slate-900 w-full';
const button = 'rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-40';
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const label = (v: string) => v.replaceAll('_', ' ').replace(/\b\w/g, m => m.toUpperCase());

export default function WorkspacePage() {
    return <Suspense fallback={<p className="p-8">Loading SUNO…</p>}><SunoWorkspaceRouter /></Suspense>;
}

function SunoWorkspaceRouter() {
    const params = useSearchParams(), view = canonicalView(params.get('view') || '');
    if (view === 'songs') return <SunoSongWork />;
    if (sunoReportViews.includes(view)) return <SunoOperationsReport key={view} view={view} />;
    if (salesViews.includes(view) || view === 'salary') return <SunoSalesWorkspace key={view} view={view} />;
    const area = ['accounts', 'sync', 'new_clients', 'telegram', 'profile', 'warnings'].includes(view) ? view : 'dashboard';
    return <Workspace key={area} view={area} />;
}
function Workspace({ view }: { view: string }) {
    const params = useSearchParams();
    const [data, setData] = useState<any>(null), [pages, setPages] = useState<any[]>([]), [page, setPage] = useState(params.get('page_id') || '');
    const [contactError, setContactError] = useState('');
    const [retryableLoad, setRetryableLoad] = useState(false);
    const [loadError, setLoadError] = useState(''), [retry, setRetry] = useState(0);
    const [day, setDay] = useState(today()), [query, setQuery] = useState(params.get('search') || ''), [contacts, setContacts] = useState<WorkspaceContact[]>([]);
    const [contactOffset, setContactOffset] = useState(0), [contactTotal, setContactTotal] = useState(0), [contactsLoading, setContactsLoading] = useState(true);
    const [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
    const [drawerContact, setDrawerContact] = useState('');
    const [role, setRole] = useState('member'), [parent, setParent] = useState(''), [assigned, setAssigned] = useState<string[]>([]);
    const pendingRequests = useRef(new Map<string, string>());
    const refreshGeneration = useRef(0);
    const contactSearchSchedule = useRef(createSearchSchedule(query));
    async function refresh(signal?: AbortSignal) {
        const generation = ++refreshGeneration.current;
        const lightweight = ['new_clients', 'telegram'].includes(view);
        const endpoint = lightweight ? '/api/workspace/new-clients?context=1'
            : ['accounts', 'sync'].includes(view) ? '/api/workspace?view=' + view
            : '/api/workspace/context?view=' + view + (view === 'profile' ? '&accounts=1' : '');
        const r = await fetch(endpoint, { signal, cache: 'no-store' });
        const body = await r.json();
        if (signal?.aborted || generation !== refreshGeneration.current) return;
        if (!r.ok) {
            if (r.status === 401 || r.status === 403) setData(null);
            throw Object.assign(new Error(body.error), { status: r.status });
        }
        const next = lightweight ? { scope: body.scope, accounts: [], tomorrow: [] } : body;
        setData((previous: any) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
        setLoadError('');
        setRetryableLoad(false);
    }
    useEffect(() => {
        const controller = new AbortController();
        fetch('/api/pages', { signal: controller.signal }).then(async r => {
            const body = await r.json(); if (!r.ok) throw new Error(body.error);
            if (!controller.signal.aborted) setPages(body.pages || []);
        }).catch(e => { if (e.name !== 'AbortError') setMessage(e.message); });
        return () => controller.abort();
    }, []);
    useEffect(() => {
        const controller = new AbortController();
        setLoadError('');
        setRetryableLoad(false);
        void refresh(controller.signal).catch(e => {
            if (!controller.signal.aborted) {
                setLoadError(e.message || 'The workspace could not be loaded.');
                setRetryableLoad(e.status >= 500 || e instanceof TypeError);
            }
        });
        return () => controller.abort();
        // Area context does not use client search, page or pagination filters.
        // Those controls refresh their own complete lists instead of reloading team finances.
    }, [view, retry]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        if (!loadError || !retryableLoad || data) return;
        const timer = setTimeout(() => setRetry(value => value + 1), 30000);
        return () => clearTimeout(timer);
    }, [loadError, retryableLoad, data, view]);
    const dashboardRole = data?.scope.role;
    useEffect(() => {
        if (!dashboardRole || ['owner', 'team_leader'].includes(dashboardRole) || view !== 'dashboard') return;
        setContactsLoading(true);
        setContacts([]); setContactTotal(0); setContactError('');
        let stop: (() => void) | undefined;
        const timer = setTimeout(() => {
            stop = startAdaptivePolling(async signal => {
                try {
                    const filters = new URLSearchParams({ search: query, offset: String(contactOffset), ...(page ? { page_id: page } : {}) });
                    const r = await fetch('/api/workspace/contacts?' + filters, { signal, cache: 'no-store' });
                    const b = await r.json();if (!r.ok) throw Error(b.error);
                    if (!signal.aborted) { setContactError('');setContacts(b.items || []);setContactTotal(b.total || 0);setContactsLoading(false); }
                } catch (e:any) { if (!signal.aborted) { setContactsLoading(false);setContactError(e.message || 'Contact search unavailable.'); }throw e; }
            }, { intervalMs: 30000, immediate: true });
        }, contactSearchSchedule.current(query));
        return () => { clearTimeout(timer);stop?.(); };
    }, [page, query, contactOffset, view, dashboardRole]);
    useEffect(() => {
        if (!['sync', 'dashboard'].includes(view)) return;
        return startAdaptivePolling(async signal => {
            try { await refresh(signal); }catch (e:any) { if (!signal.aborted) setLoadError(e.message);throw e; }
        }, { intervalMs: view === 'sync' ? 30000 : 60000 });
    }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
    async function submit(body: any) {
        setBusy(true); setMessage('');
        const key = body instanceof FormData ? null : JSON.stringify(body);
        if (key && !pendingRequests.current.has(key)) pendingRequests.current.set(key, crypto.randomUUID());
        try {
            const r = await fetch('/api/workspace', body instanceof FormData ? { method: 'POST', body } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: pendingRequests.current.get(key!), ...body }) });
            const b = await r.json(); if (!r.ok) throw new Error(b.error);
            if (key) pendingRequests.current.delete(key);
            setMessage('Saved.'); await refresh(); return b.saved;
        } catch (e: any) { setMessage(e.message); return null; } finally { setBusy(false); }
    }
    if (!data) return <VeoPageState title="SUNO workspace" error={loadError} onRetry={() => setRetry(value => value + 1)} />;
    const isOwner = data.scope.role === 'owner';
    const executive = ['owner', 'team_leader'].includes(data.scope.role), supervisor = data.scope.role !== 'member';
    const location = dashboardLocation(data.scope.role, '/dashboard/workspace', new URLSearchParams({ view }));
    const workDate = view === 'dashboard' && <label className="block max-w-xs">Philippine work date<input type="date" className={field}
        value={day} min={new Date(Date.parse(data.scope.launch_at) + 8 * 3600000).toISOString().slice(0, 10)}
        max={today()} onChange={e => setDay(e.target.value || today())} /></label>;
    const formData = (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); return Object.fromEntries(new FormData(e.currentTarget)); };
    return <div className="dashboard-page">
        <header><p className="text-xs uppercase tracking-widest">CJ Lara / SUNO / {label(data.scope.role)}</p>
            <h1 className="text-3xl font-bold mt-2">{location.label}</h1>
            <p className="mt-2 text-sm text-slate-600">Launch: {new Date(data.scope.launch_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })} PHT. All work dates use Philippine time.</p>
        </header>
        <WorkspaceAreas role={data.scope.role} view={view} />
        {view === 'dashboard' && (executive ? workDate : <div className="grid gap-3 md:grid-cols-3">
            <label>Page<select className={field} value={page} onChange={e => { setPage(e.target.value); setContactOffset(0); setDrawerContact(''); }}>
                <option value="">All assigned pages</option>{pages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
            <label>Client search<input className={field} value={query} maxLength={200}
                onChange={e => { setQuery(e.target.value); setContactOffset(0); }} placeholder="Search client name, ID or saved details" /></label>
            {workDate}
        </div>)}
        {message && <p role="status" className="rounded border bg-amber-50 p-3">{message}</p>}
        {loadError && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"><p>{loadError} These are the last loaded results.</p><button type="button" className="btn" onClick={() => setRetry(value => value + 1)}>Try again</button></div>}
        {isOwner && ['dashboard', 'sync'].includes(view) && <VeoStorageHealth compact={view === 'dashboard'} />}
        {isOwner && view === 'sync' && <SunoHistoryLookup pages={pages} />}
        {view === 'new_clients' && <VeoNewClients scope={data.scope} pages={pages} initialContactId={params.get('contact_id') || ''} onOpenClient={setDrawerContact} />}
        {view === 'telegram' && <VeoTelegramGroups />}
        {['warnings', 'dashboard'].includes(view) && <VeoStaffWarnings compact={view === 'dashboard'} refreshToken={data} />}
        {view === 'dashboard' && <>
            <SunoOperationsReport view="dashboard" dashboard={{ day, page: executive ? '' : page, teams: data.teams }} />
            {!executive && contactError && <p role="alert" className="rounded border bg-amber-50 p-3">{contactError} Contact search will retry automatically.</p>}
            {!executive && !contactError && <VeoWorkspaceContacts drawer items={contacts} total={contactTotal} offset={contactOffset}
                loading={contactsLoading} onOffset={setContactOffset} onSelect={c => setDrawerContact(c.id)} />}
        </>}
        {view === 'accounts' && supervisor && <section className="space-y-5"><form className="rounded border bg-white p-5 space-y-3" onSubmit={async e => { const f = formData(e); await submit({ ...f, action: 'create_account', role, parent_id: parent, page_ids: assigned }); }}><h2 className="font-bold text-xl">Create account</h2><p className="text-sm text-slate-600">A team only needs a team leader. To add members without a manager, choose the team leader as their supervisor below.</p><div className="grid md:grid-cols-2 gap-3"><label>Name<input name="name" required className={field} /></label><label>Email<input name="email" required type="email" className={field} /></label><label>Password<input name="password" required type="password" autoComplete="new-password" className={field} /></label><label>Role<select className={field} value={role} onChange={e => { setRole(e.target.value); setParent(''); setAssigned([]); }}>{['member', ...(['owner', 'team_leader'].includes(data.scope.role) ? ['manager'] : []), ...(data.scope.role === 'owner' ? ['team_leader'] : [])].map(r => <option key={r} value={r}>{label(r)}</option>)}</select></label><label>Supervisor<select required className={field} value={parent} onChange={e => { setParent(e.target.value); setAssigned([]); }}><option value="">Select supervisor</option>{data.accounts.filter((a: any) => a.active !== false && (role === 'member' ? ['manager', 'team_leader'].includes(a.role) : role === 'manager' ? ['owner', 'team_leader'].includes(a.role) : a.role === 'owner')).map((a: any) => <option key={a.id} value={a.id}>{a.name} ({label(a.role)})</option>)}</select></label></div><fieldset><legend className="font-semibold">{role === 'member' ? 'Initial Pages (optional; verified Telegram membership adds team Pages automatically)' : 'Assigned Pages (required)'}</legend>{pages.filter(p => data.accounts.find((a: any) => a.id === parent)?.page_ids?.includes(p.id)).map(p => <label key={p.id} className="flex gap-2 py-1"><input type="checkbox" checked={assigned.includes(p.id)} onChange={e => setAssigned(old => e.target.checked ? [...old, p.id] : old.filter(id => id !== p.id))} />{p.name}</label>)}</fieldset><button className={button} disabled={busy || (!assigned.length && role !== 'member')}>Create account</button></form>
        {data.accounts.filter((a: any) => a.active !== false && a.id !== data.scope.user_id).map((a: any) => <form key={a.id} className="border rounded bg-white p-5" onSubmit={async e => { e.preventDefault(); const f = new FormData(e.currentTarget); await submit({ action: 'assign_pages', user_id: a.id, page_ids: f.getAll('page_ids') }); }}><h3 className="font-bold">{a.name} · {label(a.role)}</h3>{['manager', 'member'].includes(a.role) && <Link className="inline-block text-sm underline my-2" href={"/dashboard/workspace?view=performance&worker_id=" + encodeURIComponent(a.id)}>View staff performance, earnings and graphs</Link>}<p className="text-sm text-slate-500">{a.email}</p><p className="text-sm text-slate-500">Telegram: {a.telegram_username ? '@' + a.telegram_username : a.telegram_profile_completed_at ? 'No username declared' : 'Not provided yet'}</p><div className="flex flex-wrap gap-4 my-3">{pages.map(p => <label key={p.id} className="flex gap-2"><input name="page_ids" value={p.id} type="checkbox" defaultChecked={a.page_ids?.includes(p.id)} />{p.name}</label>)}</div><button className={button} disabled={busy}>Update page assignments</button><p className="text-xs text-slate-500 mt-2">Removing a supervisor’s page also revokes it from their descendants and blocks queued sends.</p></form>)}
        <VeoStaffOffboarding accounts={data.accounts} scope={data.scope} busy={busy} submit={submit} />
        {data.scope.role === 'owner' && <><Link className="underline" href="/dashboard/workspace?view=telegram">Open Telegram groups, Pages and people</Link><VeoJaucianIntegration submit={submit} busy={busy} editable={false} /></>}
        </section>}
        {view === 'accounts' && isOwner && <VeoAccountAccess onSaved={refresh} />}
        {view === 'accounts' && <VeoMemberSupervisors accounts={data.accounts} scope={data.scope} busy={busy} submit={submit} />}
        {view === 'sync' && isOwner && <VeoContactIdentitySync pages={pages} />}
        {view === 'sync' && <section className="rounded border bg-white p-5"><h2 className="font-bold text-xl">Collection health</h2>{data.sync.map((s: any) => <article className="py-4 border-t" key={s.page_id}><h3 className="font-semibold">{pages.find(p => p.id === s.page_id)?.name || 'Unknown page'}</h3><p>Last recorded event: {s.last_event_at ? new Date(s.last_event_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) : 'Unavailable'} · pending {s.pending} · errors {s.errors}</p><p className="text-sm">Oldest pending: {s.oldest_pending_at ? new Date(s.oldest_pending_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) : 'None'} · Automatic contact sync: {s.identity_sync_at ? new Date(s.identity_sync_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) : 'Waiting for first scan'}</p>{s.identity_sync_error&&<p className="text-sm text-amber-800">{s.identity_sync_error}</p>}<p className="text-sm text-slate-500">{s.coverage}</p></article>)}</section>}
        {view === 'profile' && <VeoTelegramProfile />}
        {['accounts', 'profile'].includes(view) && <form className="rounded border bg-white p-5 space-y-3" onSubmit={async e => { const f = formData(e); await submit({ ...f, action: 'password' }); e.currentTarget?.reset(); }}><h2 className="font-bold">Email sign-in password</h2><label className="block">Account<select name="user_id" className={field}>{data.accounts.filter((a: any) => view !== 'profile' || a.id === data.scope.user_id).map((a: any) => <option key={a.id} value={a.id}>{a.name} · {a.email || 'Email unavailable'}</option>)}</select></label><label className="block">New password<input name="password" required type="password" autoComplete="new-password" className={field} /></label><button className={button} disabled={busy}>Set password</button></form>}
        {isOwner && view === 'accounts' && <section className="rounded border bg-slate-50 p-5"><h2 className="font-bold">Read-only history archive</h2><p className="text-sm mt-2">Earlier records are preserved and excluded from this workspace’s targets, capacity and salary. Verified retained payments remain part of each contact’s labelled lifetime value.</p><div className="flex flex-wrap gap-3 mt-3">{[['contacts', 'Contacts'], ['campaigns', 'Campaigns'], ['contact_purchases', 'Orders'], ['contact_verified_payments', 'Verified payments'], ['page_activity_history', 'Activity']].map(([table, title]) => <a key={table} href={`/api/workspace/archive?table=${table}`} target="_blank" rel="noreferrer" className="text-sm underline">View archived {title.toLowerCase()}</a>)}</div></section>}
        {drawerContact && <VeoClientDrawer contactId={drawerContact} onClose={() => setDrawerContact('')} />}
    </div>;
}
