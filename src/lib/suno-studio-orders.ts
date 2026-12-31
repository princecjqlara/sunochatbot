import { safeStudioText } from './suno-studio-api'
import type { StudioData, StudioIO, StudioOrder, Transition } from './suno-studio-flow'

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const positive=(n:number)=>Number.isInteger(n) && n>0 && n<=999
const reviewKeys=['revision','draft','reviewId','songId'] as const
const sameReview=(a:StudioData,b:StudioData)=>reviewKeys.every(k=>a[k]===b[k])

export function singleSong(d:Pick<StudioData,'details'|'amountMinor'>) {
    const pkg=d.details['Agreed package']?.trim() || ''
    const price='(?:php|₱|p)?\\s*'+(d.amountMinor/100).toFixed(2).replace(/\.00$/,'(?:\\.00)?')
    const song='(?:one|1|single)\\s*(?:custom )?(?:song|kanta|jingle)'
    return new RegExp('^(?:'+song+'\\s*(?:for|at|[-:=@])?\\s*'+price+'|'+price+'\\s*(?:for|[-:=])?\\s*'+song+')$','i').test(pkg)
}

export function orderBrief(id:string,d:StudioData) {
    const b=d.details
    const combine=(...keys:string[])=>keys.map(k=>b[k]?.trim()).filter(Boolean).join('. ')
    const duration=b['Song duration']?.trim()
    const seconds=duration?.match(/^(\d{2,3})\s*(?:s|secs?|seconds?)$/i)
    const minutes=duration?.match(/^(\d(?:\.\d+)?)\s*(?:m|mins?|minutes?)$/i)
    const clock=duration?.match(/^(\d):([0-5]\d)$/)
    const targetSeconds=!duration ? 165 : seconds ? +seconds[1] : minutes ? +minutes[1]*60 :
        clock ? +clock[1]*60 + +clock[2] : 0
    if (!Number.isInteger(targetSeconds) || targetSeconds<30 || targetSeconds>600) throw Error('studio_check_duration')
    const business=b['Business name']
    return {
        pageId:d.pageId,pageName:d.pageName,rehearsal:false,externalOrderId:id,
        clientId:d.clientId,client:d.client || business,newClient:d.newClient!==false,
        business,title:business,products:combine('Business type','Main products or services','Signature product/service','Location or branch'),
        audience:b['Target audience'] || 'Customers of '+business,
        benefit:b['Business strengths'] || 'Use only the supplied product facts.',
        action:b['Song purpose'] || 'Invite listeners to discover '+business+'.',
        message:combine('Main message','Song concept or campaign idea','Tagline or slogan','Existing lyrics or script',
            'Deadline or occasion date','Additional requests') || 'Introduce '+business+' and its products.',
        language:b['Lyrics language'],sound:combine('Preferred mood/style','Vocal preference'),targetSeconds,clipSeconds:30
    }
}

async function boundOrder(id:string,d:StudioData,io:Pick<StudioIO,'call'>,checkJob=true) {
    const order=await io.call('GET','/songs/'+d.songId)
    if (order.externalOrderId!==id || order.songId!==d.songId || (checkJob && order.jobId!==d.jobId)) throw Error('studio_order_mismatch')
    return order
}

export async function savedDraft(d:StudioData,io:StudioIO) {
    const saved=await io.call('GET','/songs/'+d.songId+'/revisions/'+d.revision+'/drafts/'+d.draft)
    if (!sameReview(saved,d) || saved.clipSeconds!==30 || !Number.isInteger(saved.targetSeconds) ||
        saved.targetSeconds<30 || saved.targetSeconds>600) throw Error('studio_draft_changed')
    const title=saved.title?.replace(new RegExp('^'+d.songId+'-R'+String(d.revision).padStart(3,'0')+'\\s+'),'')
    if (!safeStudioText(title,120) || !safeStudioText(saved.lyrics,8000) || !safeStudioText(saved.styles,2000) ||
        /SG-[A-F0-9]{8,12}|C-[A-F0-9]{32}/i.test([title,saved.lyrics,saved.styles].join('\n'))) throw Error('studio_unsafe_draft')
    return {title,lyrics:saved.lyrics,styles:saved.styles,targetSeconds:saved.targetSeconds,benefit:'',action:''}
}

function driveFile(url:unknown) {
    const id=typeof url==='string' && /^https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,128})\/view$/.exec(url)?.[1]
    if (!id) throw Error('studio_invalid_link')
    return id
}

export async function orderFiles(id:string,d:StudioData,io:Pick<StudioIO,'call'>) {
    const root='/songs/'+d.songId
    const [order,job,drive,artifacts]=await Promise.all([boundOrder(id,d,io),io.call('GET','/jobs/'+d.jobId),
        io.call('GET',root+'/drive'),io.call('GET',root+'/artifacts')])
    const r=job.result
    if (!d.reviewId || !sameReview(order,d) || order.stage!=='preview_ready' ||
        job.jobId!==d.jobId || job.kind!=='OrderProduce' || job.songId!==d.songId || job.state!=='completed' ||
        !r || r.stage!=='preview_ready' || !sameReview(r,d) || !positive(r.cut) || !uuid.test(r.takeId)) throw Error('studio_production_mismatch')
    if (!Number.isSafeInteger(drive.planned) || drive.planned<1 ||
        ![drive,r.filing,order.filing].every(f=>f?.state==='confirmed' && f.planned===drive.planned && f.confirmed===drive.planned))
        throw Error('studio_filing_incomplete')
    const p=r.preview
    if (p?.type!=='highlight_mp3' || p.mimeType!=='audio/mpeg' || p.durationSeconds!==30 ||
        !Number.isSafeInteger(p.sizeBytes) || p.sizeBytes<=0 || !uuid.test(p.artifactId) || !/^[a-f0-9]{64}$/i.test(p.sha256) ||
        !Array.isArray(artifacts.items) || !artifacts.items.some((a:Record<string,unknown>)=>
            ['artifactId','type','sha256','mimeType','sizeBytes','durationSeconds'].every(k=>a[k]===p[k])))
        throw Error('studio_preview_mismatch')
    const ids=[p.url,r.fullSongUrl,r.previewVideoUrl,r.fullVideoUrl].map(driveFile)
    if (new Set(ids).size!==4) throw Error('studio_invalid_link')
    return {previewId:ids[0],fullId:ids[1],fullVideoId:ids[3],takeId:r.takeId,cut:r.cut,previewHash:p.sha256}
}

export async function orderStep(o:StudioOrder,d:StudioData,io:StudioIO):Promise<Transition> {
    const go=(stage:string,ms=0)=>({stage,data:d,next:io.now()+ms})
    const hold=(handoffReason:string)=>({stage:'staff',data:{...d,handoffReason},next:null})
    const root='/songs/'+d.songId
    if (o.stage==='api_poll') {
        const job=await io.call('GET','/jobs/'+d.jobId)
        if (job.jobId!==d.jobId || job.kind!==d.jobKind || job.songId!==d.songId) return hold('job_mismatch')
        if (io.now()-(d.jobStarted||0)>45*60000) return hold('job_timeout')
        if (['queued','running'].includes(job.state)) return go('api_poll',30000)
        if (job.state!=='completed') return hold(['waiting_for_user','waiting_for_desktop','needs_reconciliation'].includes(job.state)
            ? job.state : 'studio_job_failed')
        const order=await boundOrder(o.id,d,io)
        if (['queued','running'].includes(order.stage)) return go('api_poll',15000)
        if (job.kind==='OrderProduce') {
            if (order.stage!=='preview_ready' || !sameReview(order,d)) return hold('production_mismatch')
            return go('preview')
        }
        const r=job.result
        if (job.kind!=='OrderDraft' || order.stage!=='draft_ready' || !r || !sameReview(order,r) ||
            !positive(r.revision) || !positive(r.draft) || !/^[A-F0-9]{16}$/.test(r.reviewId) ||
            (d.reviewId && (d.reviewId===r.reviewId || r.revision!==d.revision || r.draft<=d.draft!))) return hold('draft_mismatch')
        Object.assign(d,{revision:r.revision,draft:r.draft,reviewId:r.reviewId})
        const p=await savedDraft(d,io)
        if (r.lyrics!==p.lyrics || r.styles!==p.styles || r.targetSeconds!==p.targetSeconds ||
            r.clipSeconds!==30 || r.title.replace(/^SG-[A-F0-9]{12}-R\d{3}\s+/,'')!==p.title) return hold('draft_changed')
        d.proposal=p
        d.lyricsRevision++
        delete d.feedback
        delete d.sentReview
        return go('lyrics')
    }
    let job
    const intake=o.stage==='api_intake'
    const approve=o.stage==='api_approve'
    if (intake) {
        if (!d.consentMid || !singleSong(d)) return hold('check_package')
        job=await io.call('POST','/songs',orderBrief(o.id,d),io.requestId)
    } else {
        const order=await boundOrder(o.id,d,io,false)
        if (!d.reviewId || d.sentReview!==d.reviewId || !sameReview(order,d)) return hold('draft_changed')
        if (order.jobId!==d.jobId) {
            // An approval can commit at Studio before its HTTP receipt reaches the CRM.
            // Recover only the matching production job. Never submit another generation.
            if (!approve || !d.approvalMid || !uuid.test(order.jobId)) return hold('check_studio_job')
            const current=await io.call('GET','/jobs/'+order.jobId)
            if (current.jobId!==order.jobId || current.songId!==d.songId || current.kind!=='OrderProduce') return hold('job_mismatch')
            Object.assign(d,{jobId:current.jobId,jobKind:current.kind,jobStarted:io.now()})
            return go('api_poll')
        }
        if (order.stage!=='draft_ready') return hold('draft_changed')
        const saved=await savedDraft(d,io)
        if (!d.proposal || saved.title!==d.proposal.title || saved.lyrics!==d.proposal.lyrics ||
            saved.styles!==d.proposal.styles || saved.targetSeconds!==d.proposal.targetSeconds) return hold('draft_changed')
        const review={revision:d.revision,draft:d.draft,reviewId:d.reviewId}
        if (approve) {
            if (!d.approvalMid) return hold('missing_approval')
            job=await io.call('POST',root+'/approvals',{...review,decision:'approve',proceed:true,
                actorId:d.clientId,eventId:io.requestId},io.requestId)
        } else {
            if (o.stage!=='api_rewrite' || !d.feedback) return hold('check_feedback')
            job=await io.call('POST',root+'/rewrites',{...review,feedback:d.feedback},io.requestId)
        }
    }
    if (!uuid.test(job.jobId) || !/^SG-[A-F0-9]{12}$/.test(job.songId) || (!intake && job.songId!==d.songId) ||
        job.kind!==(approve?'OrderProduce':'OrderDraft')) return hold('job_mismatch')
    Object.assign(d,{songId:job.songId,jobId:job.jobId,jobKind:job.kind,jobStarted:io.now()})
    return go('api_poll',15000)
}
