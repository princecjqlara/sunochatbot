import { NextRequest } from 'next/server'
import { beforeEach, afterEach, it, vi, expect } from 'vitest'

const mocks=vi.hoisted(()=>({
    rpc:vi.fn(),send:vi.fn(),check:vi.fn(),call:vi.fn(),after:vi.fn()
}))
vi.mock('next/server',async importOriginal=>({...await importOriginal<typeof import('next/server')>(),after:mocks.after}))
vi.mock('@/lib/supabase',()=>({getSupabaseAdmin:()=>({rpc:mocks.rpc})}))
vi.mock('@/lib/suno-studio-messenger',()=>({checkStudioContact:mocks.check,sendStudioText:mocks.send}))
vi.mock('@/lib/suno-studio-api',()=>({studioCall:mocks.call,studioFiles:vi.fn()}))

import { runStudioQueue } from '../suno-studio-worker'
import { POST } from '@/app/api/studio/desk/route'
import { POST as tick } from '@/app/api/studio/tick/route'
const id='00000000-0000-4000-8000-000000000001'
const secret='a'.repeat(48)
const contactId='ab000000-0000-4000-8000-000000000002'
const page={pageId:'00123',driveFolderId:'Test_Folder_01',pageName:'Page',amountMinor:50000,assigneeId:id,payment:'Account'}
const order={id,page_id:id,contact_id:contactId,lease:id,stage:'offer',incoming:null,version:1,paid:false,sale_id:null,
    data:{pageName:'Page',pageId:page.pageId,amountMinor:50000,songId:'SG-AABB11223344',clientId:'C-'+contactId.replaceAll('-','').toUpperCase(),details:{'Business name':'Example'}}}
beforeEach(()=>{
    vi.resetAllMocks()
    vi.stubEnv('SUNO_RETAINED_RUNTIME_ENABLED','true')
    vi.stubEnv('SUNO_STUDIO_ENABLED','true')
    vi.stubEnv('SUNO_STUDIO_DESK_SECRET',secret)
    vi.stubEnv('SUNO_STUDIO_PAGES',JSON.stringify({[id]:page}))
})
afterEach(()=>vi.unstubAllEnvs())

it('accepts only the scheduler secret for a bounded server queue pass',async()=>{
    vi.stubEnv('SUNO_STUDIO_TICK_SECRET','b'.repeat(48))
    expect((await tick(request(secret))).status).toBe(401)
    expect(mocks.rpc).not.toHaveBeenCalled()
    mocks.rpc.mockResolvedValueOnce({data:[]})
    expect(await (await tick(request('b'.repeat(48)))).json()).toEqual({count:0,failed:0})
    expect(mocks.rpc).toHaveBeenCalledWith('suno_studio_claim',expect.objectContaining({p_desk:false}))
    vi.stubEnv('SUNO_STUDIO_ENABLED','false')
    expect((await tick(request('b'.repeat(48)))).status).toBe(503)
    expect(mocks.rpc).toHaveBeenCalledOnce()
})
function request(token:string) {
    return new NextRequest('https://app.test/api/studio/desk',{method:'POST',
        headers:{Authorization:'Bearer '+token},body:JSON.stringify({action:'claim'})})
}
it('requires the desktop credential, excludes payment data and triggers background processing',async()=>{
    expect((await POST(request('wrong'))).status).toBe(401)
    expect(mocks.rpc).not.toHaveBeenCalled()
    mocks.rpc.mockResolvedValueOnce({data:[{...order,stage:'enroll'}]}).mockResolvedValueOnce({data:true})
    const res=await POST(request(secret))
    expect(res.status).toBe(200)
    const data=await res.json()
    expect(data.task.stage).toBe('enroll')
    expect(data.task.data).toMatchObject({contactId,crmPageId:id,driveFolderId:page.driveFolderId})
    expect(data.task.data.amountMinor).toBeUndefined()
    expect(mocks.after).toHaveBeenCalledOnce()
    vi.stubEnv('SUNO_STUDIO_ENABLED','false')
    expect((await POST(request(secret))).status).toBe(503)
})
it('rechecks payment immediately before sending and never repeats an uncertain delivery',async()=>{
    const invoice={...order,stage:'invoice',sale_id:id,data:{...order.data,previewId:'file',approvedPreviewId:'file'}}
    let sent=0
    mocks.send.mockImplementation(async(_p,_c,_text,_ref,guard)=>{await guard();sent++;return 'receipt'})
    mocks.rpc.mockResolvedValueOnce({data:[invoice]}).mockResolvedValueOnce({data:false})
        .mockResolvedValueOnce({data:null}).mockResolvedValueOnce({data:[]})
    await runStudioQueue()
    expect(sent).toBe(0)
    expect(mocks.rpc.mock.calls[1][1].p_paid).toBe(false)
    expect(mocks.rpc.mock.calls[2][1].p_stage).toBe('staff')
})
it.each([{pageId:'00124'},{clientId:'C-ABC'},{pageName:'Another'}])('holds a conflicting identity before dispatch %o',async mismatch=>{
    mocks.rpc.mockResolvedValueOnce({data:[{...order,stage:'start',data:{...order.data,...mismatch}}]})
        .mockResolvedValueOnce({data:null}).mockResolvedValueOnce({data:[]})
    await runStudioQueue()
    expect(mocks.call).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.rpc.mock.calls[1][1].p_stage).toBe('staff')
})
it('keeps the original write key across a provider timeout',async()=>{
    mocks.rpc.mockResolvedValueOnce({data:[{...order,stage:'start'}]}).mockResolvedValueOnce({data:true})
        .mockResolvedValueOnce({data:null}).mockResolvedValueOnce({data:[]})
    mocks.call.mockRejectedValueOnce(Error('studio_transport_error'))
    await runStudioQueue()
    const retry=mocks.rpc.mock.calls[2][1].p_data
    expect(retry.retryVersion).toBe(1)
    mocks.rpc.mockResolvedValueOnce({data:[{...order,stage:'start',version:2,data:retry}]}).mockResolvedValueOnce({data:true})
        .mockResolvedValueOnce({data:null}).mockResolvedValueOnce({data:[]})
    mocks.call.mockResolvedValueOnce({jobId:id,kind:'Start',sessionId:id,songId:order.data.songId})
    await runStudioQueue()
    for (const args of mocks.call.mock.calls) expect(args[4]).toEqual({contactId,crmPageId:id,pageId:'00123',orderId:id,driveFolderId:page.driveFolderId})
    expect(mocks.call.mock.calls[1][3]).toBe(mocks.call.mock.calls[0][3])
    expect(mocks.rpc.mock.calls[6][1].p_stage).toBe('poll')
})
