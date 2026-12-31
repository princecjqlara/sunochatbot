import { after, NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import { studioEnabled } from '@/lib/suno-studio-config'
import { claimDesktopTask, finishDesktopTask, runStudioQueue } from '@/lib/suno-studio-worker'

export const dynamic='force-dynamic'
export const maxDuration=300
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}})

export async function POST(request:NextRequest) {
    const key=process.env.SUNO_STUDIO_DESK_SECRET
    if (!studioEnabled() || process.env.SUNO_RETAINED_RUNTIME_ENABLED!=='true' || !key || key.length<32) return reply({},503)
    const token=Buffer.from(request.headers.get('authorization')||'')
    const expected=Buffer.from('Bearer '+key)
    if (token.length!==expected.length || !timingSafeEqual(token,expected)) return reply({},401)
    const body=await request.json().catch(()=>null)
    try {
        if (body?.action==='claim') {
            const task=await claimDesktopTask()
            after(async()=>{
                try {
                    const result=await runStudioQueue()
                    if (result.failed) console.warn('Studio checkpoints pending',result.failed)
                } catch {console.warn('Studio queue unavailable')}
            })
            return reply({task})
        }
        if (body?.action==='finish' && body.id && body.lease && typeof body.ok==='boolean') {
            await finishDesktopTask(body)
            return reply({success:true})
        }
        return reply({},400)
    } catch { return reply({error:'Could not save or claim Studio work'},503) }
}
