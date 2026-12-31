import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { studioEnabled } from '@/lib/suno-studio-config'
import { runStudioQueue } from '@/lib/suno-studio-worker'

export const dynamic='force-dynamic'
export const maxDuration=300

// The scheduler cannot choose a page, inject work or claim a desktop task.
export async function POST(request:NextRequest) {
    const reply=(status:number,body:object={})=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}})
    const key=process.env.SUNO_STUDIO_TICK_SECRET
    const expected=Buffer.from('Bearer '+key)
    const token=Buffer.from(request.headers.get('authorization')||'')
    if (!key || key.length<32 || expected.length!==token.length || !timingSafeEqual(token,expected)) return reply(401)
    if (!studioEnabled() || process.env.SUNO_RETAINED_RUNTIME_ENABLED!=='true' ||
        Date.parse(process.env.VEO_BACKGROUND_PAUSED_UNTIL||'')>Date.now()) return reply(503)
    try {
        const result=await runStudioQueue()
        return reply(result.failed?503:200,result)
    } catch {return reply(503)}
}
