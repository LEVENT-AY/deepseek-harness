import test from 'node:test'
import assert from 'node:assert/strict'
import {admitProjectAction,projectStorageKey} from './public-project-policy.mjs'
const now=1800000000
const a={kind:'aya-user',identityKind:'account',subject:'a',expiresAt:now+30}
const b={...a,subject:'b'}
const g={...a,identityKind:'guest'}
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444']
const projects=ids.map((id,i)=>({id,ownerKind:i===3?'guest':'account',ownerId:i===2?'b':'a',workspaceId:'w'+i,state:'active'}))
const sessions=projects.map((p,i)=>({id:'s'+i,projectId:p.id,workspaceId:p.workspaceId,state:'active'}))
const artifacts=sessions.map((s,i)=>({id:'f'+i,projectId:s.projectId,sessionId:s.id,state:'published',digest:String(i).repeat(64)}))
const caps={tools:true,artifacts:true}
const input=(request,overrides={})=>({principal:a,request,projects,sessions,artifacts,capabilities:caps,now,...overrides})
const req=(action,i=0)=>({action,projectId:ids[i],...(action!=='project/read'?{sessionId:'s'+i}:{}),...(action==='artifact/read'?{artifactId:'f'+i}:{})})
const admit=(action,i=0,overrides={})=>admitProjectAction(input(req(action,i),overrides))
test('own projects have distinct storage and same owner is not a shared workspace',()=>{assert.ok(admit('project/read',0));assert.ok(admit('project/read',1));assert.notEqual(admit('project/read',0).storageKey,admit('project/read',1).storageKey)})
test('owner and guest namespaces distinct',()=>{assert.notEqual(projectStorageKey('account','a',ids[0]),projectStorageKey('guest','a',ids[0]));assert.ok(admit('project/read',3,{principal:g}));assert.equal(admit('project/read',0,{principal:g}),undefined)})
for(const action of ['project/read','session/read','session/run','session/cancel','artifact/read']){
 test(action+' own positive',()=>assert.ok(admit(action)))
 test(action+' cross-account denied',()=>assert.equal(admit(action,2),undefined))
 test(action+' expired denied',()=>assert.equal(admit(action,0,{principal:{...a,expiresAt:now}}),undefined))
 test(action+' guest/account collision denied',()=>assert.equal(admit(action,0,{principal:g}),undefined))
 test(action+' archived project denied',()=>assert.equal(admit(action,0,{projects:projects.map((p,i)=>i===0?{...p,state:'archived'}:p)}),undefined))
}
for(const action of ['session/read','session/run','session/cancel','artifact/read']){
 test(action+' sibling session denied',()=>assert.equal(admitProjectAction(input({...req(action),sessionId:'s1'})),undefined))
 test(action+' duplicate session denied',()=>assert.equal(admit(action,0,{sessions:[...sessions,sessions[0]]}),undefined))
 test(action+' mismatched workspace denied',()=>assert.equal(admit(action,0,{sessions:sessions.map((s,i)=>i===0?{...s,workspaceId:'w1'}:s)}),undefined))
}
test('revoked tools block execution but allow owner cancellation',()=>{assert.equal(admit('session/run',0,{capabilities:{tools:false}}),undefined);assert.ok(admit('session/cancel',0,{capabilities:{tools:false}}))})
test('no path or capability override from request',()=>{for(const extra of [{path:'/etc/passwd'},{workspaceId:'w1'},{tools:true},{ownerId:'b'},{permissionMode:'danger-full-access'}])assert.equal(admitProjectAction(input({...req('session/run'),...extra})),undefined)})
test('unsupported action denied',()=>assert.equal(admit('terminal/root'),undefined))
test('invalid project traversal denied',()=>assert.equal(admitProjectAction(input({...req('project/read'),projectId:'../../etc'})),undefined))
test('duplicate project and workspace denied',()=>{assert.equal(admit('project/read',0,{projects:[...projects,projects[0]]}),undefined);assert.equal(admit('project/read',0,{projects:projects.map((p,i)=>i===1?{...p,workspaceId:'w0'}:p)}),undefined)})
test('artifact scope must match both project and session',()=>{for(const id of ['f1','f2','f3','missing'])assert.equal(admitProjectAction(input({...req('artifact/read'),artifactId:id})),undefined)})
test('artifact must be published and have immutable digest',()=>{for(const patch of [{state:'pending'},{digest:'../../file'},{sessionId:'s1'},{projectId:ids[1]}])assert.equal(admit('artifact/read',0,{artifacts:artifacts.map((f,i)=>i===0?{...f,...patch}:f)}),undefined)})
test('artifact capability required and duplicates denied',()=>{assert.equal(admit('artifact/read',0,{capabilities:{}}),undefined);assert.equal(admit('artifact/read',0,{artifacts:[...artifacts,artifacts[0]]}),undefined)})
test('artifact result contains only server-owned coordinates',()=>{const result=admit('artifact/read');assert.deepEqual(Object.keys(result).sort(),['artifactId','digest','projectId','sessionId','storageKey','workspaceId'].sort());assert.equal(result.digest,artifacts[0].digest)})
