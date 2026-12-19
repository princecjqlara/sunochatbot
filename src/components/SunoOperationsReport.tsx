'use client';
import Link from 'next/link';
import {useEffect,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import {requestDeadline} from '@/lib/request-deadline';
import { useHourlyReportRefresh } from '@/lib/use-hourly-report-refresh';
import {SongWorkCalendar} from './WorkspaceCalendarGrid';
import WorkspaceAreas from './WorkspaceAreas';
import VeoTeamsDashboard, {type DashboardTeam} from './VeoTeamsDashboard';
import VeoDeferredSection from './VeoDeferredSection';
const field='block w-full rounded border border-slate-300 bg-white p-2 text-sm';
const box='space-y-3 rounded-xl border bg-white p-5';
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const tomorrow=()=>new Date(Date.now()+32*3600000).toISOString().slice(0,10);
const number=(n:any)=>n==null?'Not set':new Intl.NumberFormat('en-PH',{maximumFractionDigits:2}).format(n);
const money=(n:any,c:string)=>n==null?'Unavailable':new Intl.NumberFormat('en-PH',{style:'currency',currency:c}).format(Number(n)/100);
const titles:Record<string,string>={dashboard:'Dashboard',insights:'Business Insights',capacity:'Capacity & quotas',budget:'Page ad budget',performance:'Staff performance',rankings:'Staff rankings',calendar:'Sales & work calendar'};
export default function SunoOperationsReport({view='insights', dashboard}:{view?:string; dashboard?:{day:string;page:string;teams:DashboardTeam[]}}){
 const params=useSearchParams();
 const [start,setFrom]=useState(''),[end,setTo]=useState(''),[selectedPage,setPage]=useState(params.get('page_id')||''),[planningDate,setDay]=useState(today),[refresh,setRefresh]=useState(0);
 const from=dashboard?.day??start, to=dashboard?.day??end, day=dashboard?.day??planningDate, page=dashboard?.page??selectedPage;
 const [data,setData]=useState<any>(null),[pages,setPages]=useState<any[]>([]),[error,setError]=useState(''),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[notice,setNotice]=useState('');
 const [worker,setWorker]=useState(params.get('worker_id')||''),[metric,setMetric]=useState('songs_sent'),[currency,setCurrency]=useState('PHP');
 useHourlyReportRefresh(()=>{if(!saving&&!loading)setRefresh(v=>v+1);},true,JSON.stringify([view,page,from,to,day]));
 const key=JSON.stringify([from,to,page,day,refresh]),current=data?.request_key===key?data:null;
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError('');setNotice('');
  const query=new URLSearchParams({...(from?{from}:{}),...(to?{to}:{}),...(page?{page_id:page}:{}),date:day});
  void requestDeadline(async signal=>{const r=await fetch('/api/workspace/reports?'+query,{signal,cache:'no-store'}),b=await r.json();if(!r.ok)throw Error(b.error||'Report unavailable');
   if(!b.scope||!b.period||!Array.isArray(b.backlog?.oldest)||!Array.isArray(b.budgets)||!Array.isArray(b.spend)||b.version!==1||!Array.isArray(b.staff)||b.staff.some((person:any)=>!person?.user_id||!Array.isArray(person.money))||!Array.isArray(b.money)||!Array.isArray(b.pages)||!Array.isArray(b.daily)||!Array.isArray(b.plans)||!b.capacity||!b.coverage)throw Error('The report is incomplete. Refresh to retry.');return b;
  },20000,controller.signal).then(b=>{if(!controller.signal.aborted){setData({...b,request_key:key});setPages(previous=>page?[...new Map([...previous,...b.pages].map(p=>[p.id,p])).values()]:b.pages);}}).catch(e=>{if(!controller.signal.aborted){setData(null);setError(e.message);}}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[from,to,page,day,refresh]); // eslint-disable-line react-hooks/exhaustive-deps
 async function save(body:any){
  setSaving(true);setError('');setNotice('');
  try{const r=await fetch('/api/workspace/reports',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),b=await r.json();if(!r.ok)throw Error(b.error||'The save could not be confirmed. Refresh before retrying.');setRefresh(v=>v+1);}
  catch(e:any){setError(e.message);}finally{setSaving(false);}
 }
 const executive=current&&['owner','team_leader'].includes(current.scope.role),supervisor=current&&current.scope.role!=='member';
 const rows=(current?.staff||[]).filter((s:any)=>!worker||s.user_id===worker);
 const score=(s:any)=>metric==='songs_sent'?s.songs_sent:Number(s.money.find((m:any)=>m.currency===currency)?.commission_minor||0);
 const ranked=[...rows].sort((a:any,b:any)=>score(b)-score(a)||a.name.localeCompare(b.name));
 const currencies=[...new Set<string>((current?.money||[]).map((m:any)=>m.currency))];
 const stamp=(v:any)=>v?new Date(v).toLocaleString('en-PH',{timeZone:'Asia/Manila'})+' PHT':'Not recorded';
 const results = current && <>
   {['dashboard','insights'].includes(view)&&
    <section aria-label="Selected period results" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[['New song sales',current.period.new_sales],['Paying clients',current.period.paying_clients],['Sales with principal payments',current.period.paid_sales],['Songs first reported sent',current.period.songs_sent]].map(([label,value])=><article key={label} className={box}><p className="text-sm text-slate-600">{label}</p><p className="text-3xl font-semibold">{number(value)}</p></article>)}</section>
   }
   {['dashboard','insights','calendar'].includes(view)&&<section className={box}><h2 className="text-xl font-bold">Verified payments & current balances</h2><p className="text-sm text-slate-600">Payments and refunds use their actual payment dates. Outstanding balances cover all visible sales. Tips and additional service payments do not settle song or revision charges.</p><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{['Currency','Song payments','Revision payments','Tips','Additional services','Refunds','Net received','Staff earnings','Company share','Current balance'].map(t=><th key={t} className="whitespace-nowrap border-b p-3">{t}</th>)}</tr></thead><tbody>{current.money.map((m:any)=><tr key={m.currency}><th className="p-3">{m.currency}</th>{['song_minor','revision_minor','tip_minor','extra_minor','refunds_minor','net_received_minor','commission_minor','company_share_minor','outstanding_minor'].map(t=><td className="whitespace-nowrap p-3" key={t}>{money(m[t],m.currency)}</td>)}</tr>)}</tbody></table></div>{!current.money.length&&<p>No recorded Suno sales in this scope.</p>}<p className="text-xs text-slate-500">Song, revision, tip and additional service amounts are net of their refunds. Company share excludes advertising and other costs. Earned commission is separate from payroll paid out.</p></section>}
   {view==='calendar'&&<section className={box}><h2 className="text-xl font-bold">Daily sales & work</h2><p className="text-sm text-slate-600">Zero-activity dates are included. Sale creation, payment and first reported-sent dates are separate events.</p>
    <SongWorkCalendar daily={current.daily} provisional={current.provisional} />
    <details><summary className="cursor-pointer text-sm font-semibold">All dates in the selected range</summary><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{['PHT date','New sales','Songs first sent','Net payments / earnings'].map(t=><th key={t} className="p-3">{t}</th>)}</tr></thead><tbody>{current.daily.map((d:any)=><tr className="border-t" key={d.work_date}><td className="p-3">{d.work_date}</td><td>{d.new_sales}</td><td>{d.songs_sent}</td><td>{d.money.length?d.money.map((m:any)=><p key={m.currency}>{money(m.net_received_minor,m.currency)} / {money(m.commission_minor,m.currency)}</p>):'No recorded payments'}</td></tr>)}</tbody></table></div></details></section>}
   {['capacity','budget'].includes(view)&&<section className={box}><label className="block max-w-xs">Planning date · PHT<input type="date" className={field} min={current.launch_date} max={tomorrow()} value={day} onChange={e=>setDay(e.target.value)} /></label><p className="text-sm text-slate-600">Targets count songs first reported sent on this date. Allocate a worker’s daily capacity across their Pages. Availability is a supervisor plan, separate from attendance and live Ready declarations. Unavailable and unknown plans are excluded from available capacity.</p><div className="grid gap-3 sm:grid-cols-4">{[['Available staff',current.capacity.workers],['Allocated song capacity',current.capacity.capacity],['Song quota',current.capacity.quota],['Staff without a plan',current.capacity.unplanned_workers]].map(([t,n])=><p key={t} className="rounded bg-slate-50 p-3 text-sm">{t}<strong className="block text-2xl">{number(n)}</strong></p>)}</div><p>{current.capacity.day_sent} songs first reported sent on {day}.</p><p className="text-sm text-slate-600">A missing plan is not zero capacity. Quotas never change staff earnings.</p></section>}
   {view==='capacity'&&<>
    {current.capacity.history&&<section className={box}><h2 className="text-xl font-bold">Observed song output</h2><p>Daily average: {number(current.capacity.history.average_sent_per_day)} songs · best-three-day average: {current.capacity.history.best_three_average==null?'Insufficient history (three active dates required)':number(current.capacity.history.best_three_average)}.</p><p className="text-sm text-slate-600">Based on {current.capacity.history.completed_days} completed Philippine dates within the last 14 days since launch. The daily average includes zero-output dates. These observations inform planning; they do not create a target automatically.</p></section>}
    <section className={box}><h2 className="text-xl font-bold">Staff & Page allocations</h2><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{['Staff','Page','Availability','Songs / day','Quota','Reason'].map(t=><th className="p-3" key={t}>{t}</th>)}</tr></thead><tbody>{current.plans.map((p:any)=><tr className="border-t" key={p.worker_id+p.page_id}><td className="p-3">{p.worker_name}</td><td>{p.page_name}</td><td>{p.availability}</td><td>{p.capacity}</td><td>{p.quota}</td><td>{p.reason}</td></tr>)}</tbody></table></div>{!current.plans.length&&<p>No saved capacity or quotas for this date.</p>}</section>
    {supervisor&&day>=today()&&<CapacityForm key={key} data={current} day={day} saving={saving} save={save} />}
    <section className={box}><h2 className="text-xl font-bold">Individual progress</h2>{rows.map((s:any)=><div key={s.user_id} className="border-t pt-3"><p className="font-semibold">{s.name}</p><p className="text-sm">{s.day_sent} first sent / quota {number(s.quota)} · {s.working} working · {s.revisions} revisions</p>{s.quota>0&&<progress aria-label={s.name+' song quota'} value={Math.min(s.day_sent,s.quota)} max={s.quota} className="w-full" />}</div>)}</section>
   </>}
   {['performance','rankings'].includes(view)&&<section className={box}><h2 className="text-xl font-bold">{view==='rankings'?'Ranked staff results':'Staff workload & verified earnings'}</h2><div className="flex flex-wrap gap-3"><label>Staff<select className={field} value={worker} onChange={e=>setWorker(e.target.value)}><option value="">All staff in your scope</option>{current.staff.map((s:any)=><option key={s.user_id} value={s.user_id}>{s.name}</option>)}</select></label>{view==='rankings'&&<><label>Rank by<select className={field} value={metric} onChange={e=>setMetric(e.target.value)}><option value="songs_sent">Songs first reported sent</option><option value="commission">Verified earnings</option></select></label>{metric==='commission'&&<label>Currency<select className={field} value={currency} onChange={e=>setCurrency(e.target.value)}>{[...new Set(['PHP',...currencies])].map(c=><option key={c}>{c}</option>)}</select></label>}</>}</div><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{[...(view==='rankings'?['Position']:[]),'Staff','Working now','Revisions now','First sent in period','Verified receipts / earnings'].map(t=><th className="p-3" key={t}>{t}</th>)}</tr></thead><tbody>{(view==='rankings'?ranked:rows).map((s:any,i:number)=><tr className="border-t" key={s.user_id}>{view==='rankings'&&<td className="p-3">{1+ranked.filter((r:any)=>score(r)>score(s)).length}</td>}<th className="p-3 text-left">{s.name}</th><td>{s.working}</td><td>{s.revisions}</td><td>{s.songs_sent}</td><td>{s.money.length?s.money.map((m:any)=><p key={m.currency}>{money(m.net_received_minor,m.currency)} / {money(m.commission_minor,m.currency)}</p>):'No recorded payments'}</td></tr>)}</tbody></table></div><p className="text-sm text-slate-600">Work follows the current assignee; earnings follow the original sale’s payee. Song counts credit the assignee at the first sent event, so reopening a revision cannot add another completed song. Rankings compare one currency at a time; equal results share a position.</p></section>}
   {['dashboard','insights','budget'].includes(view)&&<section className={box}><h2 className="text-xl font-bold">Page comparison</h2><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{['Page','New sales','First sent','Open work','Available capacity / quota','Net receipts / earnings'].map(t=><th className="p-3" key={t}>{t}</th>)}</tr></thead><tbody>{current.pages.map((p:any)=><tr className="border-t" key={p.id}><th className="p-3 text-left">{p.name}</th><td>{p.new_sales}</td><td>{p.songs_sent}</td><td>{p.open_work}</td><td>{number(p.capacity)} / {number(p.quota)}</td><td>{p.money.map((m:any)=><p key={m.currency}>{money(m.net_received_minor,m.currency)} / {money(m.commission_minor,m.currency)}</p>)}</td></tr>)}</tbody></table></div></section>}
   {view==='budget'&&<section className={box}><h2 className="text-xl font-bold">Saved Page budgets</h2><p className="text-sm text-slate-600">Planning records do not change a Meta campaign or create actual spend.</p>{current.budgets.map((b:any)=><p key={b.page_id+b.currency}>{current.pages.find((p:any)=>p.id===b.page_id)?.name} · {money(b.planned_minor,b.currency)} · {b.reason}</p>)}{!current.budgets.length&&<p>No saved Page budgets for this date.</p>}{executive&&day>=today()&&<BudgetForm key={key} data={current} day={day} saving={saving} save={save} />}</section>}
   {executive&&['dashboard','insights','budget'].includes(view)&&<section className={box}><h2 className="text-xl font-bold">Recorded ad spend & coverage</h2><p className="text-sm text-slate-600">Actual collected spend for the selected period. Missing days are unavailable; a checked zero remains distinct from missing data.</p>{current.spend.map((s:any)=><p className="text-sm" key={s.page_id+s.spend_date+s.currency}>{current.pages.find((p:any)=>p.id===s.page_id)?.name} · {s.spend_date} · {money(s.amount_minor,s.currency)} · {s.complete?'Complete at last collection':'Partial / unavailable'} · checked {stamp(s.checked_at)}</p>)}{!current.spend.length&&<p>No collected spend coverage in this period.</p>}<Link className="inline-block text-sm underline" href="/dashboard/ad-quality">Open advertising performance & collection controls</Link></section>}
   {executive&&['dashboard','insights'].includes(view)&&current.readiness&&<section className={box}><h2 className="text-xl font-bold">Inquiry & attribution coverage</h2><p>{current.readiness.inquiries} recorded Page inquiries in this period · {current.readiness.verified_ad_inquiries} with a verified originating ad.</p><p className="text-sm text-slate-600">{current.readiness.contacts_without_inquiry_date} of {current.readiness.page_contacts} Page contacts have no supported inquiry date. Inquiries use their own dates; payments in the period can come from earlier inquiries, so these counts are not a cohort conversion rate.</p><Link className="inline-block text-sm underline" href="/dashboard/ad-calendar">Open inquiry-cohort calendar & analytics</Link></section>}
 </>;
 return <div className={dashboard ? 'space-y-6' : 'dashboard-page'}>
  {!dashboard && <>
  <header className="flex flex-wrap justify-between gap-3"><div><p className="text-xs uppercase tracking-widest text-slate-500">SUNO / Reports</p><h1 className="mt-2 text-3xl font-bold">{titles[view]||titles.insights}</h1><p className="mt-2 text-sm text-slate-600">Sales, song work and the records behind each result.</p></div><button className="self-start rounded border bg-white px-4 py-2 text-sm disabled:opacity-40" disabled={loading||saving} onClick={()=>setRefresh(v=>v+1)}>Refresh report</button></header>
  <WorkspaceAreas role={current?.scope.role} view={view} />
  <div className="grid gap-3 rounded-xl border bg-white p-4 sm:grid-cols-3">
   <label>From · PHT<input type="date" className={field} min={data?.launch_date} max={to||data?.to} value={from||data?.from||''} onChange={e=>setFrom(e.target.value)} /></label>
   <label>Through · PHT<input type="date" className={field} min={from||data?.from} max={today()} value={to||data?.to||''} onChange={e=>setTo(e.target.value)} /></label>
   <label>Page<select className={field} value={page} onChange={e=>{setPage(e.target.value);setWorker('');}}><option value="">All assigned Pages</option>{pages.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
  </div>
  </>}
  {loading&&<p role="status">Loading {titles[view]?.toLowerCase()}…</p>}
  {error&&<p role="alert" className="rounded border border-amber-300 bg-amber-50 p-4">{error} <button className="underline" onClick={()=>setRefresh(v=>v+1)}>Retry</button></p>}
  {notice&&<p role="status">{notice}</p>}
  {current&&<>
   {dashboard && executive && <>
    <VeoDeferredSection title="Page budgets">
     <div className="space-y-2 text-sm">
      {current.budgets.map((b:any)=><p key={b.page_id+b.currency}>{current.pages.find((p:any)=>p.id===b.page_id)?.name} · {money(b.planned_minor,b.currency)}</p>)}
      {!current.budgets.length&&<p>No saved Page budgets for this date.</p>}
      <Link className="underline" href="/dashboard/workspace?view=budget">Open Page ad budget</Link>
     </div>
    </VeoDeferredSection>
    <VeoDeferredSection title="Detailed team results"><div className="space-y-5">{results}</div></VeoDeferredSection>
    <div className="flex flex-wrap gap-4 text-sm">
     <Link className="underline" href="/dashboard/ad-calendar">Calendar &amp; Analytics</Link>
     <Link className="underline" href="/dashboard/ad-quality">Ads Performance</Link>
     <Link className="underline" href="/dashboard/insights">Business Insights</Link>
    </div>
    <VeoTeamsDashboard teams={dashboard.teams} staff={current.staff} />
   </>}
   {dashboard && !executive && <section className={box}>
    <h2 className="text-xl font-bold">Song capacity &amp; progress</h2>
    <p>{current.capacity.day_sent} first sent · Available capacity {number(current.capacity.capacity)} · Quota {number(current.capacity.quota)}</p>
    <div className="flex flex-wrap gap-4 text-sm">
     <Link className="underline" href="/dashboard/workspace?view=capacity">Capacity &amp; quotas</Link>
     <Link className="underline" href="/dashboard/workspace?view=songs">Song work &amp; revisions</Link>
     <Link className="underline" href="/dashboard/workspace?view=salary">Earnings</Link>
    </div>
   </section>}
   <div className="flex flex-wrap items-center justify-between gap-3">
   <p className="text-sm text-slate-600">{current.from} through {current.to} · Philippine time · Checked {stamp(current.as_of)}.{current.provisional?' Today is provisional.':''}</p>
    {dashboard && <button type="button" className="btn-wireframe text-sm" onClick={()=>setRefresh(v=>v+1)}>Refresh report</button>}
   </div>
   {dashboard && !executive && <VeoDeferredSection title="Daily results"><div className="space-y-5">{results}</div></VeoDeferredSection>}
   {!dashboard && results}
   {['dashboard','insights'].includes(view) &&
    <section className={box}><h2 className="text-xl font-bold">Current production backlog</h2><p>{current.backlog.working} working · {current.backlog.revisions} in revision</p><p className="text-sm text-slate-600">Oldest open sale: {stamp(current.backlog.oldest_open_at)}. Current assignments are independent of the period filter.</p>{current.backlog.oldest.map((w:any)=><p key={w.sale_id} className="text-sm"><Link className="underline" href={'/dashboard/workspace?view=songs&sale_id='+w.sale_id}>{w.description}</Link> · {w.status} · opened {stamp(w.created_at)}</p>)}</section>
   }
   <aside className="space-y-1 rounded border border-amber-200 bg-amber-50 p-4 text-xs text-slate-700"><p>{current.coverage.source}. Historical collection is incomplete; unrecorded activity is excluded.</p><p>{current.coverage.delivery}.</p><p>{current.coverage.earnings}.</p></aside>
  </>}
 </div>;
}
function CapacityForm({data,day,saving,save}:{data:any;day:string;saving:boolean;save:(body:any)=>Promise<void>}){
 const [worker,setWorker]=useState(''),[page,setPage]=useState('');
 const staff=data.staff.find((s:any)=>s.user_id===worker),plan=data.plans.find((p:any)=>p.worker_id===worker&&p.page_id===page);
 return <form className={box} onSubmit={e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));void save({...f,action:'capacity',worker_id:worker,page_id:page,work_date:day,capacity:Number(f.capacity),quota:Number(f.quota),expected_version:plan?.version||0});}}><h2 className="text-xl font-bold">Set song capacity & quota</h2><div className="grid gap-3 sm:grid-cols-2"><label>Staff<select required className={field} value={worker} onChange={e=>{setWorker(e.target.value);setPage('');}}><option value="">Choose staff</option>{data.staff.map((s:any)=><option key={s.user_id} value={s.user_id}>{s.name}</option>)}</select></label><label>Page allocation<select required className={field} value={page} onChange={e=>setPage(e.target.value)}><option value="">Choose assigned Page</option>{data.pages.filter((p:any)=>staff?.page_ids.includes(p.id)).map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div><div key={worker+page} className="grid gap-3 sm:grid-cols-3"><label>Availability<select name="availability" required className={field} defaultValue={plan?.availability||'unknown'}><option value="unknown">Not confirmed</option><option value="available">Available</option><option value="unavailable">Unavailable (zero allocation)</option></select></label><label>Allocated songs per day<input name="capacity" required type="number" min="0" max="1000" step="1" className={field} defaultValue={plan?.capacity??''} /></label><label>Song quota<input name="quota" required type="number" min="0" max="1000" step="1" className={field} defaultValue={plan?.quota??''} /></label></div><label className="block">Plan reason<input name="reason" required minLength={3} maxLength={500} className={field} /></label><button disabled={saving||!worker||!page} className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-40">Save allocation</button></form>;
}
function BudgetForm({data,day,saving,save}:{data:any;day:string;saving:boolean;save:(body:any)=>Promise<void>}){
 const [page,setPage]=useState(''),[currency,setCurrency]=useState('PHP');
 const plan=data.budgets.find((b:any)=>b.page_id===page&&b.currency===currency);
 return <form className="space-y-3 border-t pt-4" onSubmit={e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));void save({...f,action:'budget',page_id:page,currency,work_date:day,expected_version:plan?.version||0});}}><h3 className="font-semibold">Plan a Page budget</h3><div className="grid gap-3 sm:grid-cols-3"><label>Page<select required className={field} value={page} onChange={e=>setPage(e.target.value)}><option value="">Choose Page</option>{data.pages.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Currency<input className={field} required pattern="[A-Z]{3}" maxLength={3} value={currency} onChange={e=>setCurrency(e.target.value.toUpperCase())} /></label><label>Planned budget<input key={page+currency} className={field} name="amount" required type="number" min="0" step="0.01" defaultValue={plan?Number(plan.planned_minor)/100:''} /></label></div><label className="block">Plan reason<input name="reason" required minLength={3} maxLength={500} className={field} /></label><button disabled={saving||!page} className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-40">Save Page budget</button></form>;
}
