import {it,expect,vi,afterEach} from 'vitest';
const project='cxgynadprukyeuqbchbs';
const metrics=[
    'node_filesystem_size_bytes{mountpoint="/data"} 1000','node_filesystem_avail_bytes{mountpoint="/data"} 900',
    'node_memory_MemTotal_bytes 2000','node_memory_MemAvailable_bytes 1500',
    'node_memory_SwapTotal_bytes 0','node_memory_SwapFree_bytes 0','node_load5 0.5',
    'node_cpu_seconds_total{cpu="0",mode="idle"} 1'
].join('\n');
const sample={checked_at:'2026-12-17T00:01:10Z',resource_metrics_at:'2026-12-17T00:01:00Z',
    disk_size_bytes:1000,metrics_fresh:true,resource_metrics_fresh:true};
const args=process.argv,exitCode=process.exitCode;
afterEach(()=>{
    process.argv=args; process.exitCode=exitCode;
    vi.doUnmock('node:fs'); vi.unstubAllGlobals();vi.restoreAllMocks();vi.resetModules();
});
async function run({mode='--publish',origin=project,prior={},body=metrics}={}){
    const token=Buffer.from(JSON.stringify({ref:project,role:'service_role'})).toString('base64url');
    vi.doMock('node:fs',()=>({readFileSync:()=>[
        'NEXT_PUBLIC_SUPABASE_URL=https://'+origin+'.supabase.co','SUPABASE_SERVICE_ROLE_KEY=test.'+token+'.test'
    ].join('\n')}));
    process.argv=['node','monitor',mode];process.exitCode=0;
    vi.spyOn(console,'log').mockImplementation(()=>{});
    vi.spyOn(console,'error').mockImplementation(()=>{});
    const transport=vi.fn(async url=>{
        if(url.endsWith('/veo_storage_status'))return Response.json(prior);
        if(url.endsWith('/metrics'))return new Response(body);
        if(url.endsWith('/veo_record_storage_metrics'))return Response.json(sample);
        throw Error('Unexpected route');
    });
    vi.stubGlobal('fetch',transport);
    await import('./monitor-suno-storage.mjs');
    return transport.mock.calls;
}
it('writes only a complete Suno sample and disables redirects',async()=>{
    const calls=await run();
    expect(process.exitCode).toBe(0);
    expect(calls.map(([url])=>new URL(url).pathname)).toEqual(['/rest/v1/rpc/veo_storage_status',
        '/customer/v1/privileged/metrics','/rest/v1/rpc/veo_record_storage_metrics']);
    for(const [url,init] of calls){
        expect(new URL(url).origin).toBe('https://'+project+'.supabase.co');
        expect(init.redirect).toBe('error');
    }
    expect(JSON.parse(calls[2][1].body).p_metrics.disk_available_bytes).toBe(900);
});
it('skips fresh hosted readings',async()=>expect(await run({prior:sample})).toHaveLength(1));
it('defaults to a read-only probe',async()=>expect(await run({mode:''})).toHaveLength(2));

it('cannot write incomplete readings',async()=>{
    expect(await run({body:metrics.split('node_load5')[0]})).toHaveLength(2);
    expect(process.exitCode).toBe(1);
});
it('refuses other projects before making requests',async()=>{
    expect(await run({origin:'other'})).toHaveLength(0);
    expect(process.exitCode).toBe(1);
});
