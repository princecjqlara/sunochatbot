'use client';
import WorkspaceAreas from './WorkspaceAreas';
import SunoStudioQueue from './SunoStudioQueue';
import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
const field='w-full rounded border border-slate-300 bg-white px-3 py-2 text-slate-900';
const names:Record<string,string>={working:'Working',revision:'Revision requested',sent:'Reported sent'};
export default function SunoSongWork(){
 const params=useSearchParams(),saleId=params.get('sale_id')||'';
 const [report,setReport]=useState<any>(null),[pages,setPages]=useState<any[]>([]),[accounts,setAccounts]=useState<any[]>([]);
 const [page,setPage]=useState(''),[status,setStatus]=useState('all'),[offset,setOffset]=useState(0),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0);
 const requests=useRef(new Map<string,string>());
 useEffect(()=>{const c=new AbortController();Promise.all([
  fetch('/api/pages',{signal:c.signal}).then(async r=>{const b=await r.json();if(!r.ok)throw Error(b.error||'Pages unavailable');return b.pages||[];}),
  fetch('/api/workspace/context?view=sales&accounts=1',{signal:c.signal}).then(async r=>{const b=await r.json();if(!r.ok)throw Error(b.error||'Staff unavailable');return b.accounts||[];})
 ]).then(([p,a])=>{if(!c.signal.aborted){setPages(p);setAccounts(a);}}).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[retry]);
 useEffect(()=>{const c=new AbortController();setReport(null);setError('');const q=new URLSearchParams({status,offset:String(offset),...(page?{page_id:page}:{}),...(saleId?{sale_id:saleId}:{})});
 fetch('/api/workspace/song-work?'+q,{signal:c.signal}).then(async r=>{const b=await r.json();if(!r.ok)throw Error(b.error||'Song work unavailable');return b;}).then(b=>{if(!c.signal.aborted)setReport(b);}).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[page,status,saleId,offset,retry]);
 async function save(item:any,form:HTMLFormElement){
  const body={...Object.fromEntries(new FormData(form)),sale_id:item.sale_id,expected_version:item.version};const key=JSON.stringify(body);let request_id=requests.current.get(key);if(!request_id){request_id=crypto.randomUUID();requests.current.set(key,request_id);}
  setBusy(true);setError('');setNotice('');try{const r=await fetch('/api/workspace/song-work',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,request_id})});const b=await r.json();if(!r.ok)throw Error(b.error||'Update could not be confirmed. Refresh before retrying.');requests.current.delete(key);setNotice('Song work updated. Payments and recorded earnings are unchanged.');setRetry(v=>v+1);}catch(e:any){setError(e.message);}finally{setBusy(false);}
 }
 return <div className="dashboard-page space-y-6"><header><p className="text-xs uppercase tracking-widest">SUNO / Song work</p><h1 className="mt-2 text-3xl font-bold">Song work & revisions</h1><p className="mt-2 text-sm text-slate-600">Track work on recorded song sales. Reported sent is a staff declaration; it does not confirm client receipt or verify payment.</p></header>
 <WorkspaceAreas role={report?.scope?.role} view={'songs'} />
 <div className="grid gap-3 sm:grid-cols-3"><label>Page<select className={field} value={page} onChange={e=>{setPage(e.target.value);setOffset(0);}}><option value="">All assigned Pages</option>{pages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Work status<select className={field} value={status} onChange={e=>{setStatus(e.target.value);setOffset(0);}}><option value="all">All statuses</option>{Object.entries(names).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><button className="self-end rounded border px-4 py-2 disabled:opacity-40" disabled={busy} onClick={()=>setRetry(v=>v+1)}>Refresh work</button></div>
 {!saleId&&<SunoStudioQueue key={page} page={page} refresh={retry} />}
 {saleId&&<Link className="text-sm underline" href="/dashboard/workspace?view=songs">Show all songs</Link>}
 <h2 className="text-xl font-bold">Recorded song work</h2>
 {error&&<p role="alert" className="rounded border border-red-200 p-4 text-red-700">{error} <button className="underline" onClick={()=>setRetry(v=>v+1)}>Retry</button></p>}{notice&&<p role="status" className="rounded border border-green-200 p-4">{notice}</p>}
 {!report&&!error&&<p role="status">Loading song work…</p>}
 {report&&<>{report.items.map((item:any)=><article className="space-y-4 rounded border bg-white p-5" key={item.sale_id}><header><h2 className="text-xl font-bold">{item.contact_name||'Client'} · {item.description}</h2><p className="mt-2 text-sm">{item.page_name} · Current Makata: {item.assignee_name} · {names[item.status]}</p><p className="mt-1 text-xs text-slate-500">Sale ID: {item.sale_id}. Recorded earnings recipient: {item.payee_name}. A work reassignment keeps the sale’s original financial attribution.</p></header>
 <div className="flex gap-4 text-sm underline"><Link href={`/dashboard/contacts/${item.contact_id}?pageId=${item.page_id}`}>Contact profile</Link><Link href={`/dashboard/workspace?view=sales&contact_id=${item.contact_id}`}>Payments & revision fees</Link></div>
 <form key={item.version} className="space-y-3 border-t pt-4" onSubmit={e=>{e.preventDefault();void save(item,e.currentTarget);}}><div className="grid gap-3 sm:grid-cols-2"><label>New work status<select className={field} name="status" defaultValue={item.status}>{Object.entries(names).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>{report.scope.role!=='member'&&<label>Current work assignee<select className={field} name="assignee_id" defaultValue={item.assignee_id}><option value={item.assignee_id}>{item.assignee_name}</option>{accounts.filter(a=>a.id!==item.assignee_id&&a.active!==false&&a.is_active!==false&&a.page_ids?.includes(item.page_id)).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}</div><label className="block">Update reason<input className={field} name="reason" required minLength={3} maxLength={500} placeholder="What changed in the song work?" /></label><button disabled={busy} className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-40">Save work update</button></form>
 <p className="text-xs text-slate-500">A revision request does not create a fee. Record any agreed extra revision charge and its payment separately in Sales.</p>
 <details><summary className="cursor-pointer text-sm font-semibold">Recent work history ({item.history.length})</summary><p className="mt-2 text-sm">Latest update: {new Date(item.updated_at).toLocaleString('en-PH',{timeZone:'Asia/Manila'})} PHT · {item.reason}</p>{item.history.map((h:any)=><p className="mt-2 text-sm" key={h.id}>{new Date(h.created_at).toLocaleString('en-PH',{timeZone:'Asia/Manila'})} PHT · {names[h.old_status]||h.old_status} → {names[h.status]||h.status} · {h.source} · {h.reason}</p>)}</details>
 </article>)}{!report.items.length&&<p className="rounded border p-5 text-slate-600">No recorded songs match your current assignments and filters.</p>}<div className="flex justify-between text-sm"><button className="underline disabled:opacity-40" disabled={!offset} onClick={()=>setOffset(v=>Math.max(0,v-25))}>Previous songs</button><span>{report.total} songs</span><button className="underline disabled:opacity-40" disabled={offset+25>=report.total} onClick={()=>setOffset(v=>v+25)}>Next songs</button></div></>}
 </div>;
}
