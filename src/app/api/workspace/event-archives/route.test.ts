import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const m = vi.hoisted(() => ({session:vi.fn(),scope:vi.fn(),from:vi.fn()}));
vi.mock('@/lib/get-session',()=>({getSessionFromRequest:m.session}));
vi.mock('@/lib/veo-workspace',()=>({workspaceScope:m.scope,uuid:(p:string)=>p==='page'}));
vi.mock('@/lib/supabase',()=>({getSupabaseAdmin:()=>m}));
import {POST} from './route';

const page={page_id:'page',event_key:'event'};
const owner={role:'owner',page_ids:['page'],tenant_id:'tenant',launch_at:'2026-01-01'};
const request=()=>new NextRequest('https://suno.test/api/workspace/event-archives',{
    method:'POST',headers:{origin:'https://suno.test'},body:JSON.stringify(page)
});
beforeEach(()=>{
    vi.resetAllMocks();
    m.session.mockResolvedValue({user:{id:'owner'}});
    m.scope.mockResolvedValue(owner);
    m.from.mockImplementation((table:string)=>{
        const filters:Record<string,string>={};
        const query={select:()=>query,eq:(k:string,v:string)=>{filters[k]=v;return query;},
            maybeSingle:async()=>({data:{suno_slot:13,suno_batch:4}}),
            single:async()=>{
                expect(table).toBe('suno_event_history');
                expect(filters).toEqual(page);
                return {data:{payload:{test:true}}};
            }};
        return query;
    });
});
it('requires a signed-in Owner and an authorized Page',async()=>{
    m.session.mockResolvedValueOnce(null);
    expect((await POST(request())).status).toBe(401);
    for(const scope of [{...owner,role:'member'},{...owner,page_ids:[]}]){
        m.scope.mockResolvedValueOnce(scope);
        expect((await POST(request())).status).toBe(403);
    }
    expect(m.from).not.toHaveBeenCalled();
});
it('rechecks scope after resolving history and never caches the result',async()=>{
    m.scope.mockResolvedValueOnce(owner).mockResolvedValueOnce({...owner,page_ids:[]});
    const denied=await POST(request());
    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain('payload');
    const response=await POST(request());
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(await response.json()).toMatchObject({archived:true,record:{...page,payload:{test:true}}});
});
