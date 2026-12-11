import test from 'node:test'
import assert from 'node:assert/strict'
import {projectStorageKey} from './public-project-policy.mjs'
import {projectRemoteBindings} from './public-project-remote.mjs'
const now=1800000000,root='/srv/aya/projects'
const a={kind:'aya-user',identityKind:'account',subject:'a',plan:'PRO',expiresAt:now+30}
const b={...a,subject:'b'}
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333']
const projects=ids.map((id,i)=>({id,ownerKind:'account',ownerId:i===2?'b':'a',workspaceId:'w'+i,state:'active'}))
const sessions=projects.map((p,i)=>({id:'s'+i,projectId:p.id,workspaceId:p.workspaceId,state:'active'}))
const workspaces=projects.map((p,i)=>({id:p.workspaceId,path:root+'/'+projectStorageKey(p.ownerKind,p.ownerId,p.id),sessionIds:['s'+i]}))
const snapshot={ownerKind:'account',ownerId:'a',plan:'PRO',validUntil:now+5,projects,sessions,artifacts:[]}
const input={root,principal:a,snapshot,workspaces,now}
const bindings=(patch={})=>projectRemoteBindings({...input,...patch})
const granted=(patch={})=>bindings(patch).map(x=>x.resource.id).filter(Boolean)
test('two owned projects only',()=>assert.deepEqual(granted(),['w0','s0','w1','s1']))
test('other owner and guest cannot use snapshot',()=>{assert.deepEqual(granted({principal:b}),[]);assert.deepEqual(granted({principal:{...a,identityKind:'guest'}}),[])})
test('plan change, expired snapshot or peer removes grants',()=>{assert.deepEqual(granted({principal:{...a,plan:'STARTER'}}),[]);assert.deepEqual(granted({now:now+5}),[]);assert.deepEqual(granted({principal:{...a,expiresAt:now}}),[])})
test('native registry must match derived project storage path',()=>assert.deepEqual(granted({workspaces:workspaces.map((w,i)=>i===0?{...w,path:'/wrong'}:w)}),['w1','s1']))
test('duplicate native workspace ID or path rejected',()=>{assert.deepEqual(granted({workspaces:[...workspaces,workspaces[0]]}),['w1','s1']);assert.deepEqual(granted({workspaces:[...workspaces,{...workspaces[0],id:'other'}]}),['w1','s1'])})
test('native session must belong to exactly one workspace',()=>assert.deepEqual(granted({workspaces:workspaces.map((w,i)=>i===1?{...w,sessionIds:['s1','s0']}:w)}),['w0','w1','s1']))
test('unregistered or archived session gets no grant',()=>{assert.deepEqual(granted({snapshot:{...snapshot,sessions:sessions.map((s,i)=>i===0?{...s,state:'archived'}:s)}}),['w0','w1','s1']);assert.deepEqual(granted({workspaces:workspaces.map((w,i)=>i===0?{...w,sessionIds:[]}:w)}),['w0','w1','s1'])})
test('archived project removes all its grants',()=>assert.deepEqual(granted({snapshot:{...snapshot,projects:projects.map((p,i)=>i===0?{...p,state:'archived'}:p)}}),['w1','s1']))
test('no tool execution, attachments, global lookup bypass or permission escalation',()=>{const all=bindings().flatMap(b=>b.role.actions);for(const action of ['session/attachment','session/prompt','session/create','session/cancel','workspace/create','terminal/execute','directoryPicker/list','session/selectModel','settings/update'])assert.ok(!all.includes(action));assert.ok(all.includes('session/events'));assert.equal(bindings().filter(b=>b.resource.kind==='global').length,1)})
test('snapshot cannot substitute the verified principal or request',()=>assert.deepEqual(granted({snapshot:{...snapshot,principal:b,request:{action:'project/read',projectId:ids[2]},now:0}}),['w0','s0','w1','s1']))

test('opt-in first-use bootstrap grants only safe initialization with a fresh empty owner snapshot',()=>{
 const empty={...snapshot,projects:[],sessions:[],artifacts:[]}
 assert.deepEqual(bindings({snapshot:empty}),[])
 const grant=bindings({snapshot:empty,bootstrap:true})
 assert.equal(grant.length,1)
 assert.ok(grant[0].role.actions.includes('workspace/initializeDefault'))
 for(const action of ['workspace/create','directoryPicker/list','session/create','session/prompt'])assert.ok(!grant[0].role.actions.includes(action))
 assert.deepEqual(bindings({snapshot:empty,bootstrap:true,principal:b}),[])
 assert.deepEqual(bindings({snapshot:empty,bootstrap:true,now:now+5}),[])
 assert.deepEqual(bindings({snapshot:empty,bootstrap:true,principal:{...a,expiresAt:now}}),[])
 assert.ok(!bindings({bootstrap:true}).flatMap(b=>b.role.actions).includes('workspace/initializeDefault'))
})

test('session provisioning grants are opt-in and never grant execution',()=>{
 const all=bindings({sessionProvision:true})
 assert.ok(all.some(b=>b.resource.kind==='workspace'&&b.role.actions.includes('session/create')))
 assert.ok(all.some(b=>b.resource.kind==='global'&&b.role.actions.includes('session/create')))
 for(const a of ['session/prompt','session/selectModel','session/cancel','directoryPicker/list','workspace/create'])assert.ok(!all.flatMap(b=>b.role.actions).includes(a))
 assert.deepEqual(bindings({sessionProvision:true,now:now+5}),[])
 assert.ok(!bindings({sessionProvision:true,snapshot:{...snapshot,projects:[],sessions:[]},bootstrap:true}).flatMap(b=>b.role.actions).includes('session/create'))
})

test('V28 model metadata and selection only: no execution or tools',()=>{
 const active=bindings({sessionProvision:true,projectModels:true})
 assert.ok(active.some(b=>b.resource.kind==='global'&&b.role.actions.includes('session/modelCatalog')))
 assert.ok(active.some(b=>b.resource.kind==='session'&&b.role.actions.includes('session/selectModel')))
 assert.ok(active.every(b=>b.resource.kind==='session'||!b.role.actions.includes('session/selectModel')))
 assert.ok(!active.flatMap(b=>b.role.actions).some(a=>['session/prompt','session/cancel','directoryPicker/list','terminal/run'].includes(a)))
 assert.ok(!bindings({projectModels:true}).flatMap(b=>b.role.actions).includes('session/selectModel'))
 assert.deepEqual(bindings({sessionProvision:true,projectModels:true,now:now+5}),[])
})

test('POWER ENGINE text grants remain session scoped and opt-in',()=>{
 const active=bindings({sessionProvision:true,projectModels:true,projectText:true})
 assert.ok(active.some(b=>b.resource.kind==='session'&&b.role.actions.includes('session/prompt')&&b.role.actions.includes('session/cancel')))
 assert.ok(active.every(b=>b.resource.kind==='session'||!b.role.actions.includes('session/prompt')))
 assert.ok(!active.flatMap(b=>b.role.actions).some(a=>['terminal/run','workspace/create','session/attachment','directoryPicker/list'].includes(a)))
 assert.ok(!bindings({sessionProvision:true,projectText:true}).flatMap(b=>b.role.actions).includes('session/prompt'))
 assert.deepEqual(bindings({sessionProvision:true,projectModels:true,projectText:true,now:now+5}),[])
})

test('signed task admission grants the native prompt and cancel RPCs only on an owned session',()=>{
 const flags={sessionProvision:true,projectModels:true,projectNativeTask:true}
 const active=bindings(flags)
 assert.equal(active.filter(b=>b.role.actions.includes('session/prompt')).length,2)
 assert.ok(active.filter(b=>b.role.actions.includes('session/prompt')).every(b=>b.resource.kind==='session'&&b.role.actions.includes('session/cancel')))
 assert.deepEqual(bindings({...flags,principal:b}),[])
 assert.ok(!active.flatMap(b=>b.role.actions).some(a=>['terminal/run','session/attachment','workspace/create'].includes(a)))
})
