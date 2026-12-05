import assert from 'node:assert/strict'
import { publicWorkspacePath, publicWorkspaceBindings } from './public-workspace-policy.mjs'
import { installPublicSessionHooks, publicPromptSections, publicSessionRequest, publicTextPrompt, publicCatalog } from './public-session-policy.mjs'
const root='/srv/aya-public'
const a={kind:'aya-user',identityKind:'account',subject:'a',plan:'PRO'}
const b={...a,subject:'b'}
const wa={id:'wa',path:publicWorkspacePath(root,a),sessionIds:['a1']}
const wb={id:'wb',path:publicWorkspacePath(root,b),sessionIds:['b1']}
const entries=new Map([a,b].map(p=>[p,{peer:{principal:p,signal:new AbortController().signal},claim:{...p,expiresAt:Math.floor(Date.now()/1000)+30}}]))
const policies={a:{models:['harness:p/m'],defaultModel:'harness:p/m',modelLabels:{'harness:p/m':'AYA Text'},remaining:3,globalSystemPrompt:'Global',planSystemPrompt:'Pro'},b:{models:['harness:q/n'],defaultModel:'harness:q/n',remaining:2,globalSystemPrompt:'Global',planSystemPrompt:'Basic'}}
const catalog={default:{provider:'q',model:'n'},groups:[{id:'p',name:'P',models:[{id:'m',name:'M'},{id:'secret',name:'Secret'}]},{id:'q',name:'Q',models:[{id:'n',name:'N'}]}],failures:[{id:'private',message:'internal'}]}
const hooks=new Map()
const ctx={workspaceRegistry:{list:()=>[wa,wb]},on(name,fn){hooks.set(name,fn)}}
installPublicSessionHooks(ctx,root,p=>entries.get(p),{async policy(w){return policies[w.id]}})
const call=(name,...args)=>hooks.get(name)(...args,async()=>undefined)
assert.deepEqual(await call('aya-public/session-create',a,{}),{request:{workspaceId:'wa',agentPreset:'aya-public-text'},selection:{provider:'p',model:'m'}})
for(const request of [{workspaceId:'wb'},{cwd:'/etc'},{sessionId:'b1'},{agentPreset:'minimal'}])assert.equal(await call('aya-public/session-create',a,request),undefined)
assert.equal((await call('aya-public/catalog',a,catalog)).groups[0].models[0].name,'AYA Text')
assert.deepEqual((await call('aya-public/catalog',b,catalog)).routableProviders,['q'])
assert.deepEqual(publicCatalog(catalog,policies.a).failures,[])
assert.equal(await call('aya-public/model-select',a,{sessionId:'a1',provider:'p',model:'m'}),true)
assert.equal(await call('aya-public/model-select',a,{sessionId:'b1',provider:'p',model:'m'}),false)
assert.equal(await call('aya-public/model-select',a,{sessionId:'a1',provider:'q',model:'n'}),false)
const request={sessionId:'a1',content:[{type:'text',text:'Hello'}]}
assert.equal(await call('aya-public/prompt',a,request,new AbortController().signal),true)
assert.equal(publicTextPrompt(wa,{...request,sessionId:'b1'}),false)
assert.equal(publicTextPrompt(wa,{...request,content:[{type:'file',receiptId:'x'}]}),false)
assert.equal(publicTextPrompt(wa,{...request,content:[{type:'text',text:'x'.repeat(16001)}]}),false)
policies.a.remaining=0
assert.equal(await call('aya-public/prompt',a,request,new AbortController().signal),false)
policies.a.models=['harness:q/n'];policies.a.defaultModel='harness:q/n';policies.a.planSystemPrompt='Changed without restart'
assert.deepEqual((await call('aya-public/catalog',a,catalog)).routableProviders,['q'])
assert.equal(publicPromptSections(policies.a)[1].text,'Changed without restart')
assert.equal(publicPromptSections({...policies.a,planSystemPrompt:'{{model}}'})[1].interpolate,false)
assert.equal(await call('aya-public/model-select',a,{sessionId:'a1',provider:'p',model:'m'}),false)
assert.equal(publicSessionRequest(wa,{sessionId:'a1'},policies.a).request.sessionId,'a1')
const principal={...a,expiresAt:Math.floor(Date.now()/1000)+30}
const read=publicWorkspaceBindings(root,principal,[wa,wb])
const write=publicWorkspaceBindings(root,principal,[wa,wb],Math.floor(Date.now()/1000),true)
assert.ok(read.every(x=>!x.role.actions.includes('session/prompt')))
assert.ok(write.some(x=>x.resource.id==='a1'&&x.role.actions.includes('session/prompt')))
assert.ok(write.every(x=>x.resource.id!=='b1'&&!x.role.actions.includes('session/attachment')))
console.log('Native session policy and dynamic changes PASS (mock Host)')

// Demand-driven refresh must precede catalog construction and model admission.
let refreshes=0,offline=false,available=true
ctx.llm={async isModelInCatalog(provider,model){return available&&provider==='q'&&model==='n'}}
installPublicSessionHooks(ctx,root,p=>entries.get(p),{async policy(w){return policies[w.id]}},async()=>{refreshes++;if(offline)throw Error('relay offline')})
assert.equal(await call('aya-public/catalog-refresh',a),true)
assert.equal(refreshes,1)
assert.equal((await call('aya-public/session-create',a,{})).selection.provider,'q')
assert.equal(await call('aya-public/model-select',a,{sessionId:'a1',provider:'q',model:'n'}),true)
assert.equal(refreshes,3)
available=false
assert.equal(await call('aya-public/session-create',a,{}),undefined)
assert.equal(await call('aya-public/model-select',a,{sessionId:'a1',provider:'q',model:'n'}),false)
const before=refreshes
assert.equal(await call('aya-public/model-select',a,{sessionId:'b1',provider:'q',model:'n'}),false)
assert.equal(refreshes,before)
offline=true
await assert.rejects(call('aya-public/catalog-refresh',a),/relay offline/)
await assert.rejects(call('aya-public/session-create',a,{}),/relay offline/)
await assert.rejects(call('aya-public/prompt',a,request,new AbortController().signal),/relay offline/)
console.log('Dynamic registry refresh precedes admission; unavailable routes and foreign sessions denied PASS')
