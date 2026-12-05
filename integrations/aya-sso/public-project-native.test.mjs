// Executed against the actual packaged Harness runtime in POWER LAB, not a mocked service.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {projectRemoteBindings} from './public-project-remote.mjs'
import {projectStorageKey} from './public-project-policy.mjs'
const require=createRequire('/opt/aya-runtime/package.json')
const load=name=>import(pathToFileURL(require.resolve(name)).href)
const {Context}=await load('@deepseek-ai/cordis')
const {default:TypertRegistry}=await load('@deepseek-ai/dsh-typert-registry')
const {default:RemoteAccessService}=await load('@deepseek-ai/dsh-api-remote-access')
test('actual native RemoteAccess grants and revokes project-scoped resources',async()=>{
 const ctx=new Context()
 try{
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  const now=1800000000, root='/srv/projects'
  const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333']
  const projects=ids.map((id,i)=>({id,ownerKind:'account',ownerId:i===2?'b':'a',workspaceId:'w'+i,state:'active'}))
  const sessions=projects.map((p,i)=>({id:'s'+i,projectId:p.id,workspaceId:p.workspaceId,state:'active'}))
  const workspaces=projects.map((p,i)=>({id:p.workspaceId,path:root+'/'+projectStorageKey(p.ownerKind,p.ownerId,p.id),sessionIds:['s'+i]}))
  const a={kind:'aya-user',identityKind:'account',subject:'a',plan:'PRO'},b={...a,subject:'b'}
  let clock=now
  let snapshots=new Map([['a',{ownerKind:'account',ownerId:'a',plan:'PRO',validUntil:now+5,projects:projects.slice(0,2),sessions:sessions.slice(0,2),artifacts:[]}],['b',{ownerKind:'account',ownerId:'b',plan:'PRO',validUntil:now+5,projects:projects.slice(2),sessions:sessions.slice(2),artifacts:[]}]])
  ctx.remoteAccess.registerPolicy('aya-user',{bindings(principal){return projectRemoteBindings({root,principal:{...principal,expiresAt:now+30},snapshot:snapshots.get(principal.subject),workspaces,now:clock})}})
  const ask=(principal,action,...resources)=>ctx.remoteAccess.decide({principal,action,resources})
  const global={kind:'global'},w=i=>({kind:'workspace',id:'w'+i}),s=i=>({kind:'session',id:'s'+i})
  assert.equal(ask(a,'workspace/follow',global).kind,'allow')
  assert.equal(ask(a,'workspace/follow',w(0)).kind,'allow')
  assert.equal(ask(a,'workspace/follow',w(1)).kind,'allow')
  assert.equal(ask(a,'workspace/follow',w(2)).kind,'deny')
  assert.equal(ask(b,'workspace/follow',w(2)).kind,'allow')
  assert.equal(ask(b,'session/events',s(0)).kind,'deny')
  assert.equal(ask(a,'session/events',s(0)).kind,'allow')
  assert.equal(ask(a,'session/events',s(0),s(2)).kind,'deny')
  for(const action of ['session/prompt','session/attachment','session/cancel','session/selectModel','terminal/execute'])assert.equal(ask(a,action,s(0)).kind,'deny')
  assert.equal(ask(a,'workspace/create',global).kind,'deny')
  snapshots.set('a',{...snapshots.get('a'),projects:[{...projects[0],state:'archived'},projects[1]]})
  ctx.remoteAccess.invalidate(a)
  assert.equal(ask(a,'session/events',s(0)).kind,'deny')
  assert.equal(ask(a,'session/events',s(1)).kind,'allow')
  clock=now+5
  assert.equal(ask(a,'session/events',s(1)).kind,'deny')
  assert.equal(ask(b,'workspace/follow',w(2)).kind,'deny')
 }finally{await ctx.fiber.dispose()}
})
