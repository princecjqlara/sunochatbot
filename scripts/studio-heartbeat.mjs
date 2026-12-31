// Run every minute from a trusted scheduler. No customer data or Studio API key leaves this machine.
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

const env=parseEnv(readFileSync(new URL('../.env.local',import.meta.url),'utf8'))
const key=env.SUNO_STUDIO_TICK_SECRET
if (!key || key.length<32) throw Error('Missing Studio tick secret')
if (process.argv.includes('--check')) {
    console.log('Studio scheduler configured. Dispatch enabled: '+(env.SUNO_STUDIO_ENABLED==='true'))
} else if (env.SUNO_STUDIO_ENABLED==='true') {
    try {
        const result=await fetch('https://sunoworkspace.vercel.app/api/studio/tick',{
            method:'POST',headers:{authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(48000)
        })
        const data=await result.json()
        if (!result.ok || data.failed!==0 || !Number.isInteger(data.count)) process.exitCode=1
    } catch {process.exitCode=1}
}
