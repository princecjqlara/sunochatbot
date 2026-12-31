import { expect, it, vi } from 'vitest'
import { advanceStudio, type StudioOrder } from '../suno-studio-flow'
import { studioChunks, studioRequestId } from '../suno-studio-worker'

const page={assigneeId:'worker',pageId:'01',driveFolderId:'Test_Folder_01',pageName:'Page',amountMinor:50000,payment:'Use your configured account',
    reminders:[240,720],autoDeliver:true}
function harness() {
    let now=100000
    const order:StudioOrder={id:'order',page_id:'page',contact_id:'contact',version:1,lease:'lease',stage:'offer',
        incoming:null,paid:false,sale_id:null,data:{
            songId:'SG-0123456789AB',pageName:'Page',pageId:'01',client:'Test client',clientId:'C-123',
            amountMinor:50000,lyricsRevision:0,songRevision:0,reminderCount:0,
            details:{'Business name':'Store','Preferred mood/style':'Warm','Customer name':'Private name'}
        }}
    const send=vi.fn(async(text:string)=>['ack'])
    const files=vi.fn(async()=>({previewId:'trimmed',fullId:'full'}))
    const job={songId:order.data.songId,sessionId:'session',jobId:'job',kind:'Start',state:'queued',result:{} as any}
    const call=vi.fn(async (verb:string,path:string,args?:Record<string,unknown>)=>{
        if (path==='/sessions/session') return {...job,state:'idle',version:4}
        if (verb==='POST') {
            job.kind=path.endsWith('turns')?'Send':path.endsWith('suno-submit')?'SunoSubmit':path.endsWith('suno-collect')?'SunoCollect':
                path.endsWith('progress')?'Progress':path.endsWith('drive-plan')?'DrivePlan':path.endsWith('drive-sync')?'DriveSync':'Start'
            job.state='queued'
        }
        return {...job}
    })
    const step=async(text?:string,age=0)=>{
        now+=1000
        order.incoming=text===undefined?null:{text,mid:'m'+now,at:new Date(now-age).toISOString(),attachment:false,
            pageId:'page',contactId:'contact',details:null}
        const t=await advanceStudio(order,page,{call,send,files,now:()=>now,requestId:'stable'})
        order.stage=t.stage
        order.data=t.data
        return t.stage
    }
    const done=(result:unknown)=>{job.state='completed';job.result=result;return step()}
    const proposal={message:JSON.stringify({title:'Title',lyrics:'[Verse]\nA sample line',styles:'Warm',action:'Visit',benefit:'Fun',targetSeconds:165})}
    return {order,step,done,job,send,files,call,proposal,tick:(minutes:number)=>now+=minutes*60000}
}

it('requires affirmative consent and new approvals, keeps the brief and all feedback, and only invoices after preview approval',async()=>{
    const {step,order,call,send,done,proposal}=harness()
    expect(await step()).toBe('consent')
    expect(call).not.toHaveBeenCalled()
    expect(await step('yes')).toBe('enroll')
    order.stage='start' // desktop enrollment receipt
    expect(await step()).toBe('poll')
    expect(await done({})).toBe('turn')
    expect(await step()).toBe('poll')
    const first=call.mock.calls.at(-1)![2]!
    expect(first.intent).toBe('suggest_lyrics')
    expect(first.message).toContain('Warm')
    expect(first.message).not.toContain('Private name')
    expect(await done(proposal)).toBe('lyrics')
    expect(await step()).toBe('lyrics_review')
    expect(await step('approve',5000)).toBe('lyrics_review')
    expect(await step('approve but change line 1')).toBe('turn')
    expect(await step()).toBe('poll')
    expect(call.mock.calls.at(-1)![2]?.message).toContain('change line 1')
    await done(proposal)
    expect(await step()).toBe('lyrics_review')
    expect(await step('approve lyrics')).toBe('local_approval')
    expect(call.mock.calls.some(x=>x[1].endsWith('suno-submit'))).toBe(false)
    Object.assign(order.data,{revision:1,draft:1,reviewId:'1234567890ABCDEF'})
    order.stage='submit'
    const result={SongId:order.data.songId,Revision:1,Draft:1}
    expect(await step()).toBe('poll')
    expect(await done({...result,Stage:'submitted'})).toBe('collect')
    await step()
    expect(await done({...result,Stage:'found'})).toBe('package')
    await step()
    expect(await done({...result,Stage:'packaged',Drive:'Pending'})).toBe('sync')
    await step()
    expect(await done({...result,Stage:'packaged',Drive:'Confirmed',ConfirmedFiles:5,PlannedFiles:5})).toBe('plan')
    await step()
    expect(await done({songId:order.data.songId,offline:false,files:['full','highlight'].map(name=>({name:order.data.songId+'-R001-cut01-'+name+'.mp3'}))})).toBe('preview')
    expect(await step()).toBe('preview_review')
    expect(send.mock.calls.at(-1)![0]).toContain('/trimmed/view')
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/\/full\/|configured account|coffee/)
    expect(await step('approve preview')).toBe('invoice')
    order.sale_id='sale'
    expect(await step()).toBe('payment')
    expect(send.mock.calls.at(-1)![0]).toMatch(/coffee tip.*optional/)
    expect(await step('paid na po')).toBe('verification')
    expect(JSON.stringify(send.mock.calls)).not.toContain('/full/')
    order.paid=true
    expect(await step()).toBe('delivered')
    expect(send.mock.calls.at(-1)![0]).toContain('/full/view')
    expect(order.data.deliveredAt).toBeTruthy()
})

it('stops reminders at the configured limit and leaves subsequent messages with staff',async()=>{
    const {step,order,send,tick}=harness()
    order.stage='invoice'
    order.sale_id='sale'
    Object.assign(order.data,{approvedPreviewId:'a',previewId:'a'})
    await step()
    tick(239)
    await step()
    expect(send).toHaveBeenCalledTimes(1)
    tick(2)
    await step()
    tick(480)
    expect(await step()).toBe('staff')
    expect(order.data.reminderCount).toBe(2)
    expect(await step('paid')).toBe('staff')
    expect(send).toHaveBeenCalledTimes(3)
})
it('asks for the requested recording changes and requires a new review',async()=>{
    const {order,step,call,proposal,done}=harness()
    order.stage='preview_review'
    Object.assign(order.data,{sessionId:'session',revision:1,lyricsRevision:1,reviewSentAt:new Date(0).toISOString()})
    expect(await step('revise')).toBe('song_changes')
    expect(await step('A softer lead voice')).toBe('turn')
    expect(await step()).toBe('poll')
    const args=call.mock.calls.at(-1)![2]!
    expect(args.intent).toBe('suggest_revision')
    expect(args.message).toContain('A softer lead voice')
    expect(await done(proposal)).toBe('lyrics')
    expect(await step()).toBe('lyrics_review')
    expect(order.data.songRevision).toBe(1)
})
it('rejects another song, ambiguous files, missing approval, opt outs and Drive links embedded in a proposal',async()=>{
    const {order,step,send,job,done,files,proposal}=harness()
    order.stage='submit'
    expect(await step()).toBe('staff')
    order.stage='preview'
    files.mockResolvedValueOnce({previewId:'a',fullId:'a'})
    expect(await step()).toBe('staff')
    order.stage='poll'
    expect(await done({})).toBe('staff')
    order.stage='poll'
    Object.assign(order.data,{sessionId:job.sessionId,jobId:job.jobId,jobKind:'Send'})
    job.kind='Send'
    await expect(done({message:proposal.message.replace('Title','https://drive.google.com')})).rejects.toThrow()
    expect(await step('STOP')).toBe('staff')
    expect(send).not.toHaveBeenCalled()
})
it('keeps request identity stable and splits text safely for Messenger',()=>{
    expect(studioRequestId('id',2)).toBe(studioRequestId('id',2))
    expect(studioRequestId('id',2)).not.toBe(studioRequestId('id',3))
    const text='a'+'🎵'.repeat(2900)
    const pieces=studioChunks(text)
    expect(pieces.every(t=>t.length<=2000&&!/[\uD800-\uDBFF]$/.test(t))).toBe(true)
    expect(pieces.join('')).toBe(text)
})
