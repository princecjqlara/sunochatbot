import {createElement} from 'react';
import {act,create,type ReactTestRenderer} from 'react-test-renderer';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const m=vi.hoisted(()=>({params:new URLSearchParams(),replace:vi.fn(),fetch:vi.fn(),imports:[] as Promise<any>[]}));
vi.mock('next/dynamic',()=>({default:(loader:()=>Promise<any>)=>{let Component:any;const pending=loader().then(mod=>{Component=mod.default;});m.imports.push(pending);return(props:any)=>{if(!Component)throw pending;return createElement(Component,props);};}}));
vi.mock('next/navigation',()=>({useSearchParams:()=>m.params,useRouter:()=>({replace:m.replace})}));
vi.mock('next/link',()=>({default:({href,children,...props}:any)=>createElement('a',{href,...props},children)}));
import Page from './page';
let view:ReactTestRenderer;
const scope=(role='member')=>({user_id:'worker',role,launch_at:'2026-11-05T00:00:00Z'});
const context=(role='member')=>({scope:scope(role),accounts:[{id:'worker',name:'Makata',role:'member',active:true,page_ids:['page-2']}],orders:[],teams:[],tomorrow:[],salary:[],submissions:[],sync:[]});
const sales=(role='member')=>({scope:scope(role),policy:{confirmed:true,song_rate:20,tip_rate:50,revision_rate:20},sales:[],totals:[],daily:[],staff:[],sale_count:0});
beforeEach(async()=>{await Promise.all(m.imports);vi.clearAllMocks();vi.useFakeTimers();vi.stubGlobal('fetch',m.fetch);});
afterEach(async()=>{if(view)await act(async()=>view.unmount());vi.useRealTimers();vi.unstubAllGlobals();});
async function render(role='member',params='view=sales'){
 m.params=new URLSearchParams(params);
 m.fetch.mockImplementation(async(url:string)=>{const q=new URL(url,'https://suno.example');
  if(q.pathname==='/api/pages')return Response.json({pages:[{id:'page-2',name:'Suno Page'}]});
  if(q.pathname==='/api/workspace/warnings')return Response.json({workers:[]});
  if(q.pathname==='/api/workspace/sales')return Response.json(sales(role));
  if(q.pathname==='/api/workspace/reports')return Response.json({version:1,scope:scope(role),from:'2026-11-20',to:'2026-11-24',launch_date:'2026-11-05',work_date:'2026-11-24',as_of:'2026-11-24T00:00:00Z',coverage:{source:'Recorded Suno sales'},money:[],daily:[],staff:[],pages:[],plans:[],budgets:[],spend:[],capacity:{},period:{},backlog:{working:0,revisions:0,oldest:[]}});
  if(q.pathname==='/api/workspace/song-work')return Response.json({scope:scope(role),items:[],total:0});
  if(q.pathname==='/api/workspace/contacts'){const search=q.searchParams.get('search')||'';return Response.json({items:!search||'searchable client'.includes(search)?[{id:'client',page_id:'page-2',page_name:'Suno Page',name:'Searchable Client',psid:'123',pipeline_stage:'new'}]:[],total:1});}
  if(q.pathname==='/api/workspace/new-clients')return Response.json(q.searchParams.has('context')?{scope:scope(role)}:{items:[],roster:[],readiness:{ready:false},total:0});
  if(q.pathname==='/api/workspace/telegram-groups')return Response.json({scope:scope(role),groups:[],teams:[],accounts:[],memberships:[],can_manage:role!=='member'});
  if(q.pathname==='/api/workspace/jaucian')return Response.json({workspace:{teams:[],accounts:[]},jaucian:{groups:[],checked_at:'2026-11-09T00:00:00Z',veo_connection:{ok:true}}});
  return Response.json(context(role));
 });
 await act(async()=>{view=create(createElement(Page));});await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
}
it('searches saved contacts before an order exists and selects the client for a direct sale',async()=>{
 await render();expect(JSON.stringify(view.toJSON())).toContain('Searchable Client');
 const input=view.root.findAllByType('input').find(i=>i.props.placeholder==='Name, client ID or saved details')!;
 await act(async()=>input.props.onChange({target:{value:'searchable'}}));await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
 expect(m.fetch.mock.calls.some(([url])=>url.startsWith('/api/workspace/contacts?')&&url.includes('search=searchable')&&!url.includes('page_id='))).toBe(true);
 await act(async()=>view.root.findAllByType('a').find(a=>a.props.href==='#create-order')!.props.onClick());
 expect(JSON.stringify(view.toJSON())).toContain('Searchable Client');expect(view.root.findAllByType('button').find(b=>b.children.includes('Save song sale'))!.props.disabled).toBe(false);
});
it.each(['clients','deals','closed','done','receipts'])('opens the Suno Sales flow for legacy %s links without milestone controls',async alias=>{
 await render('member','view='+alias);const text=JSON.stringify(view.toJSON());expect(text).toContain('New song sale');expect(text).toContain('Add a revision fee');expect(text).not.toMatch(/Closed Deal|Done Deal|35%|40%/);
 expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/sales?'))).toBe(true);expect(m.fetch.mock.calls.some(([u])=>/\/api\/workspace\/(receipts|deal-reviews)/.test(u))).toBe(false);
});
it('opens the Owner dashboard using direct Suno reports without inherited receipt-review requests',async()=>{
 await render('owner','');const text=JSON.stringify(view.toJSON());expect(text).toContain('Teams dashboard');expect(text).toContain('Switch workspace area');expect(text).toContain('Team results and song capacity');expect(text).toContain('Current production backlog');expect(text).not.toMatch(/Closed Deal|Done Deal|35%|40%/i);
 expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/reports?'))).toBe(true);
 expect(m.fetch.mock.calls.some(([u])=>/\/api\/workspace\/(operations|deal-reviews|sales)/.test(u))).toBe(false);
});
it.each(['capacity','budget','calendar','performance','rankings'])('routes %s to its own operational report instead of Sales',async area=>{
 await render('owner','view='+area);expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/reports?'))).toBe(true);
 expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/sales?'))).toBe(false);
});
it('loads Suno earnings without fetching client-search or inherited salary endpoints',async()=>{
 await render('member','view=salary');expect(JSON.stringify(view.toJSON())).toContain('Staff earnings');
 expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/contacts?'))).toBe(false);expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/operations'))).toBe(false);
});
it('routes Song work to current song assignments without financial or legacy receipt reads',async()=>{
 await render('member','view=songs');expect(JSON.stringify(view.toJSON())).toContain('Song work & revisions');expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/song-work?'))).toBe(true);
 expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/sales?')||u.startsWith('/api/workspace/receipts'))).toBe(false);
});
it('debounces client search without repeating the sales totals request',async()=>{
 await render();const before=m.fetch.mock.calls.filter(([u])=>u.startsWith('/api/workspace/sales?')).length;
 const input=view.root.findAllByType('input').find(i=>i.props.placeholder==='Name, client ID or saved details')!;
 for(const value of ['s','se','searchable'])await act(async()=>input.props.onChange({target:{value}}));
 await act(async()=>{await vi.advanceTimersByTimeAsync(249);});expect(m.fetch.mock.calls.filter(([u])=>u.includes('search=searchable'))).toHaveLength(0);
 await act(async()=>{await vi.advanceTimersByTimeAsync(1);});expect(m.fetch.mock.calls.filter(([u])=>u.includes('search=searchable'))).toHaveLength(1);
 expect(m.fetch.mock.calls.filter(([u])=>u.startsWith('/api/workspace/sales?'))).toHaveLength(before);
});
it('ignores an old client-search response after the search changes',async()=>{
 await render();const normal=m.fetch.getMockImplementation()!;let finish!:(r:Response)=>void;
 m.fetch.mockImplementation((u:string)=>u.includes('search=old')?new Promise<Response>(resolve=>{finish=resolve;}):normal(u));
 const input=view.root.findAllByType('input').find(i=>i.props.placeholder==='Name, client ID or saved details')!;
 await act(async()=>input.props.onChange({target:{value:'old'}}));await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
 await act(async()=>input.props.onChange({target:{value:'searchable'}}));await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
 await act(async()=>finish(Response.json({items:[{id:'old',name:'Stale client'}],total:1})));expect(JSON.stringify(view.toJSON())).not.toContain('Stale client');expect(JSON.stringify(view.toJSON())).toContain('Searchable Client');
});
it('opens song assignments using lightweight scope without sales or client-history reads',async()=>{
 await render('owner','view=new_clients&contact_id=client');expect(JSON.stringify(view.toJSON())).toContain('New clients');
 expect(m.fetch.mock.calls.some(([u])=>u==='/api/workspace/new-clients?context=1')).toBe(true);expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace?')||u.startsWith('/api/workspace/sales?'))).toBe(false);
});
it('keeps Telegram setup independent of financial report and client-history reads',async()=>{
 await render('owner','view=telegram&contact_id=client');expect(JSON.stringify(view.toJSON())).toContain('Fetch teams and Pages from Jaucian');
 expect(m.fetch.mock.calls.some(([u])=>u==='/api/workspace/telegram-groups')).toBe(true);expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace?')||u.startsWith('/api/workspace/sales?'))).toBe(false);
});

it.each(['manager','member'])('opens the %s dashboard with searchable contacts and a working client drawer', async role=>{
 await render(role,'');
 expect(view.root.findByType('h1').children).toEqual(['Dashboard']);
 expect(view.root.findAllByProps({'aria-label':'Workspace areas'})).toHaveLength(1);
 expect(JSON.stringify(view.toJSON())).not.toMatch(/Closed Deal|Done Deal|35%|40%|Teams dashboard/);
 const search=view.root.findByProps({placeholder:'Search client name, ID or saved details'});
 const reports=()=>m.fetch.mock.calls.filter(([url])=>url.startsWith('/api/workspace/reports?')).length;
 const before=reports();
 await act(async()=>search.props.onChange({target:{value:'searchable'}}));
 await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
 expect(m.fetch.mock.calls.some(([url])=>url.includes('search=searchable'))).toBe(true);
 expect(reports()).toBe(before);
 await act(async()=>view.root.findAllByType('button').find(b=>b.children.includes('Open client'))!.props.onClick());
 expect(view.root.findByProps({role:'dialog'})).toBeTruthy();
 expect(view.root.findAllByProps({href:'/dashboard/workspace?view=sales&contact_id=client'}).length).toBeGreaterThan(0);
});
it('uses the Team Leader’s selected Philippine date for daily results and keeps the drawer collapsed until requested',async()=>{
 await render('team_leader','view=dashboard');
 expect(view.root.findByType('h1').children).toEqual(['Teams dashboard']);
 expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace/context?view=dashboard'))).toBe(true);
 expect(m.fetch.mock.calls.some(([u])=>u.startsWith('/api/workspace?')||u.startsWith('/api/workspace/contacts?'))).toBe(false);
 await act(async()=>view.root.findByProps({type:'date'}).props.onChange({target:{value:'2026-11-20'}}));
 expect(m.fetch.mock.calls.some(([url])=>url.includes('from=2026-11-20&to=2026-11-20&date=2026-11-20'))).toBe(true);
 expect(JSON.stringify(view.toJSON())).not.toContain('Verified payments & current balances');
 await act(async()=>view.root.findAllByProps({'aria-expanded':false}).find(b=>b.findAllByType('span').some(span=>span.children.includes('Detailed team results')))!.props.onClick());
 expect(JSON.stringify(view.toJSON())).toContain('Verified payments & current balances');
});
