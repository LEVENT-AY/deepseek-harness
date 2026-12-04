import assert from 'node:assert/strict'
import { publicWorkspacePath, publicWorkspaceBindings } from './public-workspace-policy.mjs'
const root='/srv/aya-public'
const now=1800000000
const a={kind:'aya-user',identityKind:'account',subject:'account-a',plan:'PRO',expiresAt:now+30}
const b={...a,subject:'account-b'}
const g={...a,identityKind:'guest',plan:'GUEST'}
assert.notEqual(publicWorkspacePath(root,a),publicWorkspacePath(root,b))
assert.notEqual(publicWorkspacePath(root,a),publicWorkspacePath(root,g))
assert.equal(publicWorkspacePath(root,a),publicWorkspacePath(root,{...a,plan:'STARTER'}))
assert.match(publicWorkspacePath(root,{...a,subject:'../../etc'}),/^\/srv\/aya-public\/[a-f0-9]{64}$/)
assert.throws(()=>publicWorkspacePath(root,{kind:'owner'}))
assert.throws(()=>publicWorkspacePath('relative',a))
const workspaces=[{id:'a',path:publicWorkspacePath(root,a),sessionIds:['a1','a2']},{id:'b',path:publicWorkspacePath(root,b),sessionIds:['b1']},{id:'admin',path:'/admin',sessionIds:['secret']}]
for(const [principal,ids] of [[a,['a','a1','a2']],[b,['b','b1']]]){
 const bindings=publicWorkspaceBindings(root,principal,workspaces,now)
 assert.deepEqual(bindings.map(x=>x.resource.id).filter(Boolean),ids)
 assert.ok(bindings.some(x=>x.role.actions.includes('session/list')))
 for(const action of ['session/attachment','session/prompt','session/create','session/selectModel','settings/update','workspace/create','terminal/execute'])assert.ok(bindings.every(x=>!x.role.actions.includes(action)))
}
assert.deepEqual(publicWorkspaceBindings(root,a,workspaces,now+30),[])
assert.deepEqual(publicWorkspaceBindings(root,g,workspaces,now),[])
assert.deepEqual(publicWorkspaceBindings(root,a,[...workspaces,workspaces[0]],now),[])
console.log('Public workspace binding isolation PASS')
