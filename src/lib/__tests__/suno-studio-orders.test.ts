import { afterEach, expect, it, vi } from 'vitest'
import { advanceStudio, type StudioOrder } from '../suno-studio-flow'
import { studioCall } from '../suno-studio-api'
import { orderBrief, singleSong } from '../suno-studio-orders'

const id='00000000-0000-4000-8000-000000000001'
const contact='00000000-0000-4000-8000-000000000002'
const requestId='00000000-0000-4000-8000-000000000003'
const songId='SG-123456789ABC'
const page={pageId:'00123',pageName:'Page [00123]',driveFolderId:'Test_Folder_01',assigneeId:id,
    autoDeliver:false,staffBilling:true,amountMinor:39900,payment:'',reminders:[],orderApi:true}
const details={'Business name':'Lamp Shop','Main products or services':'Lamps','Preferred mood/style':'Pop',
    'Lyrics language':'English','Agreed package':'1 song for PHP 399','Customer name':'Private name','phone':'09999999999'}
const review={songId,draft:1,revision:1,reviewId:'0123456789ABCDEF'}
const draft={...review,title:songId+'-R001 Lamp',lyrics:'A bright lamp',styles:'Pop',clipSeconds:30,targetSeconds:165}
const filing={planned:5,confirmed:5,state:'confirmed'}
const file=(id:string)=>'https://drive.google.com/file/d/'+id+'/view'
const artifact={artifactId:contact,type:'highlight_mp3',mimeType:'audio/mpeg',durationSeconds:30,sha256:'b'.repeat(64),sizeBytes:999}
const media={...review,stage:'preview_ready',filing,takeId:contact,cut:1,preview:{...artifact,url:file('short_audio')},
    fullSongUrl:file('complete_audio'),previewVideoUrl:file('short_video'),fullVideoUrl:file('complete_video')}
function setup(){
    const order:StudioOrder={id,page_id:id,contact_id:contact,lease:id,paid:false,sale_id:null,version:1,incoming:null,stage:'offer',
        data:{songId:'',orderApi:true,pageId:page.pageId,pageName:page.pageName,clientId:'C-'+contact.replaceAll('-',''),
            client:'Client',amountMinor:39900,lyricsRevision:0,songRevision:0,reminderCount:0,details}}
    const send=vi.fn(async(_text:string)=>['ack'])
    const files=vi.fn()
    const call=vi.fn()
    let now=1_000_000
    const step=async(text?:string,delay=1)=>{
        now+=delay
        order.incoming=text?{text,at:new Date(now).toISOString(),mid:String(now),contactId:contact,pageId:id,attachment:false,details:null}:null
        const t=await advanceStudio(order,page,{call,files,send,requestId,now:()=>now})
        Object.assign(order,{stage:t.stage,data:JSON.parse(JSON.stringify(t.data))})
        return t.stage
    }
    return {step,call,files,send,order}
}

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})

it('uses one OrderProduce for a delivered draft, waits past 12 minutes, then sends only the verified preview',async()=>{
    const {step,call,order,send,files}=setup()
    expect(await step()).toBe('consent')
    expect(await step('YES')).toBe('api_intake')
    const accepted={songId,jobId:id,kind:'OrderDraft'}
    const saved={...review,jobId:id,externalOrderId:id,stage:'draft_ready'}
    call.mockResolvedValueOnce(accepted)
    expect(await step()).toBe('api_poll')
    expect(call).toHaveBeenCalledWith('POST','/songs',expect.objectContaining({pageId:page.pageId,business:'Lamp Shop',externalOrderId:id}),requestId)
    expect(JSON.stringify(call.mock.calls)).not.toMatch(/Private name|09999999999|399/)
    call.mockResolvedValueOnce({...accepted,state:'completed',result:draft}).mockResolvedValueOnce(saved).mockResolvedValueOnce(draft)
    expect(await step()).toBe('lyrics')
    expect(await step()).toBe('lyrics_review')
    expect(send.mock.calls[1][0]).toContain(draft.lyrics)
    expect(send.mock.calls[1][0]).not.toContain(songId)
    expect(await step('APPROVE',0)).toBe('lyrics_review')
    expect(await step('APPROVE lyrics')).toBe('api_approve')
    const production={songId,jobId:contact,kind:'OrderProduce'}
    call.mockResolvedValueOnce(saved).mockResolvedValueOnce(draft).mockResolvedValueOnce(production)
    expect(await step()).toBe('api_poll')
    expect(call).toHaveBeenLastCalledWith('POST','/songs/'+songId+'/approvals',
        {draft:1,revision:1,reviewId:review.reviewId,decision:'approve',actorId:order.data.clientId,proceed:true,eventId:requestId},requestId)
    call.mockResolvedValueOnce({...production,state:'running'})
    expect(await step(undefined,14*60000)).toBe('api_poll')
    const done={...production,state:'completed',result:media}
    const ready={...saved,jobId:contact,stage:'preview_ready',filing}
    call.mockResolvedValueOnce(done).mockResolvedValueOnce(ready)
    expect(await step()).toBe('preview')
    call.mockResolvedValueOnce(ready).mockResolvedValueOnce(done).mockResolvedValueOnce(filing).mockResolvedValueOnce({items:[artifact]})
    expect(await step()).toBe('preview_review')
    expect(send.mock.calls[2][0]).toContain(file('short_audio'))
    expect(JSON.stringify(send.mock.calls)).not.toContain('complete_')
    expect(await step('APPROVE preview')).toBe('staff')
    expect(order.data.handoffReason).toBe('preview_approved_staff_billing')
    expect(call.mock.calls.filter(([verb])=>verb==='POST')).toHaveLength(2)
    expect(files).not.toHaveBeenCalled()
})

it('blocks mixed offers, uncertain consent, missing sends and stale approval',async()=>{
    const {step,call,order}=setup()
    for (const pkg of ['2 songs for ₱699','1 song','1 song 399 + deposit','399','']) {
        expect(singleSong({...order.data,details:{'Agreed package':pkg}})).toBe(false)
    }
    expect(singleSong({...order.data,details:{'Agreed package':'₱399 - 1 song'}})).toBe(true)
    await step()
    expect(await step('okay')).toBe('staff')
    Object.assign(order.data,review,{sentReview:review.reviewId,jobId:id,approvalMid:'m'})
    order.stage='api_approve'
    call.mockResolvedValueOnce({...review,jobId:id,externalOrderId:id,stage:'draft_ready',draft:2})
    expect(await step()).toBe('staff')
    expect(call).toHaveBeenCalledTimes(1)
    const second=setup()
    second.send.mockResolvedValueOnce([])
    await expect(second.step()).rejects.toThrow('missing_ack')
})

it('reconciles an accepted production job after a lost approval response without posting again',async()=>{
    const {step,call,order}=setup()
    Object.assign(order.data,review,{sentReview:review.reviewId,jobId:id,approvalMid:'m'})
    order.stage='api_approve'
    call.mockResolvedValueOnce({...review,jobId:contact,externalOrderId:id,stage:'queued'})
        .mockResolvedValueOnce({songId,jobId:contact,kind:'OrderProduce'})
    expect(await step()).toBe('api_poll')
    expect(order.data.jobId).toBe(contact)
    expect(call.mock.calls.every(([verb])=>verb==='GET')).toBe(true)
})

it('holds mismatched Drive data and manual jobs without releasing anything',async()=>{
    const {step,call,order,send}=setup()
    Object.assign(order.data,review,{jobId:contact,jobKind:'OrderProduce',approvalMid:'m',jobStarted:1_000_000})
    order.stage='api_poll'
    call.mockResolvedValueOnce({songId,jobId:contact,kind:'OrderProduce',state:'needs_reconciliation'})
    expect(await step()).toBe('staff')
    expect(order.data.handoffReason).toBe('needs_reconciliation')
    order.stage='preview'
    call.mockResolvedValueOnce({...review,filing,jobId:contact,externalOrderId:id,stage:'preview_ready'})
        .mockResolvedValueOnce({songId,jobId:contact,kind:'OrderProduce',state:'completed',result:media})
        .mockResolvedValueOnce(filing).mockResolvedValueOnce({items:[{...artifact,sha256:'c'.repeat(64)}]})
    await expect(step()).rejects.toThrow('studio_preview_mismatch')
    expect(call.mock.calls.every(([verb])=>verb==='GET')).toBe(true)
    expect(send).not.toHaveBeenCalled()
})

it('rejects cross-order requests, added contact fields and unauthorized approval writes before fetch',async()=>{
    const fetcher=vi.fn(async()=>Response.json({songId}))
    vi.stubGlobal('fetch',fetcher)
    vi.stubEnv('SUNO_STUDIO_AUTOMATION_KEY','studio_automation_'+'x'.repeat(48))
    vi.stubEnv('SUNO_STUDIO_PUBLISHABLE_KEY','test')
    const {order}=setup()
    const payload=orderBrief(id,order.data)
    const binding={crmPageId:id,contactId:contact,orderId:id,pageId:page.pageId,driveFolderId:page.driveFolderId}
    for (const change of [{rehearsal:true},{psid:'1'},{externalOrderId:contact},{pageId:'123'},{message:'call 09999999999'}]) {
        await expect(studioCall('POST','/songs',{...payload,...change},requestId,binding)).rejects.toThrow()
    }
    const approval={draft:1,revision:1,reviewId:review.reviewId,decision:'approve',actorId:order.data.clientId,proceed:true,eventId:requestId}
    await expect(studioCall('POST','/songs/'+songId+'/approvals',approval,requestId)).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
    await studioCall('POST','/songs',payload,requestId,binding)
    await studioCall('POST','/songs/'+songId+'/approvals',approval,requestId,binding)
    expect(fetcher).toHaveBeenCalledTimes(2)
})
