'use client';
import { useEffect, useRef, useState } from 'react';

export default function SunoHistoryLookup({ pages }: { pages: {id:string; name:string}[] }) {
    const [result, setResult] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const pending = useRef<AbortController | null>(null);
    useEffect(() => () => pending.current?.abort(), []);
    function clear() {
        pending.current?.abort();
        setBusy(false);
        setResult('');
        setError('');
    }
    async function lookup(form: HTMLFormElement) {
        clear();
        const controller = new AbortController();
        pending.current = controller;
        setBusy(true);
        try {
            const response = await fetch('/api/workspace/event-archives', {
                method:'POST', cache:'no-store', signal:controller.signal, headers:{'Content-Type':'application/json'},
                body:JSON.stringify(Object.fromEntries(new FormData(form)))
            });
            const body = await response.json();
            if (!response.ok || !body?.record) throw Error(body.error || 'History unavailable');
            if (!controller.signal.aborted) setResult(JSON.stringify(body.record,null,2));
        } catch (e) {
            if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'History unavailable');
        } finally {
            if (!controller.signal.aborted) setBusy(false);
        }
    }
    return <details className="rounded-xl border bg-white p-4 text-sm" onToggle={e => { if (!e.currentTarget.open) clear(); }}>
        <summary className="cursor-pointer font-semibold">Look up a packed event</summary>
        <p className="my-3 text-slate-600">Owners can check one archived event by its exact key. This read never replays a message.</p>
        <form autoComplete="off" className="flex flex-wrap items-end gap-3" onChange={clear}
            onSubmit={e => { e.preventDefault(); void lookup(e.currentTarget); }}>
            <label className="min-w-0 flex-1">Page<select className="mt-1 block w-full rounded border p-2" name="page_id" required>
                <option value="">Choose a Page</option>
                {pages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
            <label className="min-w-0 flex-[2]">Event key<input className="mt-1 block w-full rounded border p-2" name="event_key" maxLength={200} required /></label>
            <button className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50" disabled={busy}>{busy?'Checking…':'Look up'}</button>
        </form>
        {error && <p className="mt-3 text-amber-900" role="alert">{error}</p>}
        {result && <><button type="button" onClick={clear} className="my-3 underline">Hide record</button>
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-3 text-xs">{result}</pre></>}
    </details>;
}
