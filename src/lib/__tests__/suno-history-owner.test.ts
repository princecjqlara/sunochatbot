import { expect,it,vi } from 'vitest';
import { historyOwner } from '../suno-history-owner.mjs';
const ref='a'.repeat(20), token=Buffer.from(JSON.stringify({ref,role:'service_role'})).toString('base64url');
const env={NODE_ENV:'test' as const,SUNO_HISTORY_OWNER_REF:ref,SUNO_HISTORY_OWNER_SERVICE_KEY:'test.'+token+'.test',
    NEXT_PUBLIC_SUPABASE_URL:'https://cxgynadprukyeuqbchbs.supabase.co',
    SUNO_HISTORY_DATA_KEY:Buffer.alloc(32,1).toString('base64url')};
const pointer={tenant:'test-tenant',page:'test-page',slot:750,key:'test-message',batch:14};
it('checks remote identity and keeps the lower half on Core',async()=>{
    const transport=vi.fn();
    expect(()=>historyOwner({...env,SUNO_HISTORY_OWNER_REF:'b'.repeat(20)},transport)).toThrow();
    expect(()=>historyOwner({...env,SUNO_HISTORY_DATA_KEY:''},transport)).toThrow();
    await expect(historyOwner(env,transport).read({...pointer,slot:511})).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
});
it('verifies immutable retries, keeps identity opaque and rejects substitution',async()=>{
    let stored:any;
    const transport=vi.fn(async(url:any,init?:any)=>{
        expect(String(url)).toMatch(/^https:\/\/a{20}\.supabase\.co\//);
        if(init.method==='POST'){
            if(stored)return new Response('',{status:409});
            stored=JSON.parse(init.body);
            return new Response('',{status:201});
        }
        return Response.json(stored?[stored]:[]);
    });
    const replica=historyOwner(env,transport);
    const raw=JSON.stringify({text:'Kumusta 🎵',number:'0010'});
    expect(await replica.read(pointer)).toBeNull();
    await replica.publish(pointer,raw);
    await replica.publish(pointer,raw);
    expect(await replica.read(pointer)).toBe(raw);
    expect(JSON.stringify(stored)).not.toMatch(/test-page|test-message|Kumusta/);
    await expect(replica.publish(pointer,'{}')).rejects.toThrow();
    for(const changed of [{page:'wrong'},{tenant:'wrong'},{batch:16},{key:'other'},{slot:999}])
        await expect(replica.read({...pointer,...changed})).rejects.toThrow();
    stored.ciphertext='a'.repeat(120);
    await expect(replica.read(pointer)).rejects.toThrow();
});
