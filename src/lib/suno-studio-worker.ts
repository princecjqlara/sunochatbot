import { createHash } from 'node:crypto'
import { getSupabaseAdmin } from './supabase'
import { singleSong } from './suno-studio-orders'
import { studioCall, studioFiles, type StudioRouting } from './suno-studio-api'
import { studioPage, studioPages, type StudioPage } from './suno-studio-config'
import { advanceStudio, type StudioInbound, type StudioOrder, type Transition } from './suno-studio-flow'
import { checkStudioContact, sendStudioText } from './suno-studio-messenger'

async function rpc(name:string, params:Record<string,unknown>) {
    const {data,error}=await getSupabaseAdmin().rpc('suno_studio_'+name,params)
    if (error) throw Error('Studio checkpoint unavailable')
    return data
}

export async function enqueueStudioInbound(event:StudioInbound) {
    const p=studioPage(event.pageId)
    if (!p || !event.mid || !Number.isFinite(Date.parse(event.at))) return
    const details=event.details as Record<string,string> | null
    const skip=p.orderApi && details && !singleSong({details,amountMinor:p.amountMinor})
    await rpc('enqueue',{p_event:skip?{...event,details:null}:event,p_setup:{pageName:p.pageName,assigneeId:p.assigneeId,amountMinor:p.amountMinor,orderApi:p.orderApi===true}})
}

const claim = (desk:boolean,limit:number):Promise<StudioOrder[]> =>
    rpc('claim',{p_pages:Object.keys(studioPages()),p_desk:desk,p_limit:limit})

const identity = (o:StudioOrder) => ({p_id:o.id,p_lease:o.lease,p_mid:o.incoming?.mid??null})
async function current(o:StudioOrder) {
    const valid = await rpc('current',{...identity(o),p_paid:o.sale_id?o.paid:null})
    if (!valid) throw Error('stale_order')
}

async function finish(o:StudioOrder,t:Transition) {
    await rpc('finish',{...identity(o),p_stage:t.stage,p_data:t.data,p_next:t.next===null?null:new Date(t.next).toISOString()})
}

// A stable request id survives both a lost RPC response and a reclaimed lease.
export function studioRequestId(id:string,version:number) {
    const hex=createHash('sha256').update('studio:'+id+':'+version).digest('hex')
    return [hex.slice(0,8),hex.slice(8,12),'4'+hex.slice(13,16),'a'+hex.slice(17,20),hex.slice(20,32)].join('-')
}

export function studioChunks(text:string) {
    const chunks:string[]=[]
    while (text.length>1950) {
        let n=text.lastIndexOf('\n',1950)
        if (n<900) n=1950
        if (/[\uD800-\uDBFF]/.test(text[n-1])) n--
        chunks.push(text.slice(0,n))
        text=text.slice(n)
    }
    if (text.trim()) chunks.push(text)
    return chunks
}

function routingFor(o:StudioOrder,page:StudioPage|null):StudioRouting {
    const alias='C-'+o.contact_id.replaceAll('-','').toUpperCase()
    if (!page || page.pageId!==o.data.pageId || page.pageName!==o.data.pageName ||
        (o.data.clientId!==alias && o.data.clientId!==o.contact_id)) throw Error('studio_invalid_binding')
    return {pageId:page.pageId,crmPageId:o.page_id,contactId:o.contact_id,driveFolderId:page.driveFolderId,orderId:o.id}
}

async function run(o:StudioOrder) {
    const page=studioPage(o.page_id)
    if (!page) return
    const version=o.data.retryVersion??o.version
    // New inbound messages can increment the queue version during a transport retry.
    const writeKey=o.data.orderApi && ['api_intake','api_approve','api_rewrite'].includes(o.stage)
        ? studioRequestId([o.id,o.stage,o.data.reviewId || 'first'].join(':'),1) : studioRequestId(o.id,version)
    let result:Transition
    try {
        const routing=routingFor(o,page)
        // Reads and receipt checks can wait, but an expired window, manual hold or
        // withdrawn authorization must also stop production before another write.
        if (o.incoming || !['verification','payment','poll','api_poll'].includes(o.stage)) {
            await checkStudioContact(o.page_id,o.contact_id)
        }
        result=await advanceStudio(o,page,{
            now:Date.now,requestId:writeKey,files:studioFiles,
            call:async (verb,route,data,id)=>{
                if (verb==='POST') await current(o)
                return studioCall(verb,route,data,id,routing)
            },
            send:async text=>{
                const ids:string[]=[]
                for (const part of studioChunks(text)) {
                    ids.push(await sendStudioText(o.page_id,o.contact_id,part,
                        [o.id,version,ids.length].join(':'),()=>current(o)))
                }
                if (!ids.length || ids.some(id=>!id)) throw Error('missing_ack')
                return ids
            }
        })
        delete result.data.retryVersion
        delete result.data.attempts
    } catch(error) {
        const reason=error instanceof Error ? error.message : ''
        const attempts=(o.data.attempts||0)+1
        const retryable=/^studio_(transport_error|http_(429|5\d\d)|drive_unavailable|drive_missing_or_ambiguous)$/.test(reason)
        if (retryable && attempts<=3) {
            result={stage:o.stage,data:{...o.data,attempts,retryVersion:version},next:Date.now()+30000*2**attempts}
        } else {
            const handoffReason=/^studio_(order_mismatch|check_duration|draft_changed|unsafe_draft|production_mismatch|filing_incomplete|preview_mismatch|invalid_link|http_409)$/.test(reason) ? reason :
                reason==='Studio contact is unavailable'?'messaging_hold_or_window':
                reason==='stale_order'?'check_new_activity':retryable?'provider_unavailable':'check_workflow'
            result={stage:'staff',data:{...o.data,handoffReason},next:null}
        }
    }
    // No replay of an ambiguous send. Messenger reservations survive an interrupted save.
    try {
        await finish(o,result)
    } catch (err) {
        // The sale and transition commit together. A reused lease cannot overwrite a
        // successful commit if its response got lost. A policy rejection needs staff.
        if (result.stage!=='invoice') throw err
        await finish(o,{stage:'staff',data:{...result.data,handoffReason:'check_sales_policy'},next:null})
    }
}

export async function runStudioQueue() {
    let count=0, failed=0
    const deadline=Date.now()+40000
    for (let i=0;i<4 && Date.now()<deadline;i++) {
        const batch=await claim(false,4)
        if (!batch.length) break
        const results=await Promise.allSettled(batch.map(run))
        failed+=results.filter(r=>r.status==='rejected').length
        count+=batch.length
        if (failed) break
    }
    return {count,failed}
}

export async function claimDesktopTask() {
    const [o]=await claim(true,1)
    if (!o) return null
    let routing:StudioRouting
    try {
        routing=routingFor(o,studioPage(o.page_id))
        await checkStudioContact(o.page_id,o.contact_id)
        await current(o)
    } catch {
        await finish(o,{stage:'staff',data:{...o.data,handoffReason:'desktop_hold'},next:null})
        return null
    }
    const {pageName,client,clientId,songId,details,proposal,revision,songRevision,approvalMid,feedback}=o.data
    return {id:o.id,lease:o.lease,stage:o.stage,data:{...routing,pageName,client,clientId,songId,details,proposal,revision,songRevision,approvalMid,feedback}}
}

export async function finishDesktopTask(input: Record<string,unknown>) {
    await rpc('desk_finish',{p_id:input.id,p_lease:input.lease,p_ok:input.ok===true,
        p_revision:input.revision??null,p_draft:input.draft??null,p_review:input.reviewId??null})
}
