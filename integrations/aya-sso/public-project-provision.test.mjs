import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,symlink,chmod,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {provisionProjectWorkspace} from './public-project-provision.mjs'
import {projectStorageKey} from './public-project-policy.mjs'
const id='11111111-1111-4111-8111-111111111111',now=100
const principal={kind:'aya-user',identityKind:'account',subject:'a',expiresAt:200}
const reservation={id,ownerKind:'account',ownerId:'a',state:'pending'}
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'aya-power-v21-'))
 t.after(()=>rm(root,{recursive:true,force:true}))
 const rows=[]
 const registry={list:()=>rows,async create(path){let row=rows.find(r=>r.path===path);if(!row){row={id:'ws-'+rows.length,path};rows.push(row)}return row}}
 const input={root,principal,reservation,registry,now}
 const path=join(root,projectStorageKey('account','a',id))
 return {root,rows,registry,input,path}
}
test('native path derivation and retry idempotency',async t=>{
 const f=await fixture(t)
 const a=await provisionProjectWorkspace(f.input),b=await provisionProjectWorkspace(f.input)
 assert.deepEqual(a,b);assert.equal(f.rows.length,1);assert.equal(f.rows[0].path,f.path)
})
test('concurrent retry uses native registry idempotency',async t=>{
 const f=await fixture(t)
 const rows=await Promise.all(Array.from({length:8},()=>provisionProjectWorkspace(f.input)))
 assert.equal(new Set(rows.map(r=>r.workspaceId)).size,1);assert.equal(f.rows.length,1)
})
test('reject untrusted ownership, path fields, expired and nonpending claims',async t=>{
 const {input,rows}=await fixture(t)
 for(const override of [{principal:{...principal,subject:'b'}},{principal:{...principal,expiresAt:now}},{reservation:{...reservation,state:'active'}},{reservation:{...reservation,path:'/tmp'}},{reservation:{...reservation,id:'../../escape'}}]){
  await assert.rejects(provisionProjectWorkspace({...input,...override}))
 }
 assert.equal(rows.length,0)
})
test('reject symlink, broad permissions and root symlink',async t=>{
 const f=await fixture(t),target=join(f.root,'target')
 await mkdir(target,{mode:0o700});await symlink(target,f.path)
 await assert.rejects(provisionProjectWorkspace(f.input),/WORKSPACE_INVALID/)
 await rm(f.path);await mkdir(f.path,{mode:0o755})
 await assert.rejects(provisionProjectWorkspace(f.input),/WORKSPACE_INVALID/)
 await chmod(f.path,0o700)
 const link=join(f.root,'link');await symlink(f.root,link)
 await assert.rejects(provisionProjectWorkspace({...f.input,root:link}),/ROOT_INVALID/)
 assert.equal(f.rows.length,0)
})
test('reject duplicate or mismatched registry coordinates',async t=>{
 const f=await fixture(t)
 f.rows.push({id:'a',path:f.path},{id:'b',path:f.path})
 await assert.rejects(provisionProjectWorkspace(f.input),/REGISTRY_CONFLICT/)
 f.rows.splice(0)
 await assert.rejects(provisionProjectWorkspace({...f.input,registry:{list:()=>[],async create(){return {id:'x',path:f.path}}}}),/REGISTRY_CONFLICT/)
})
test('cancel after creation can retry without duplicate workspace',async t=>{
 const f=await fixture(t),controller=new AbortController()
 const registry={list:f.registry.list,async create(path){const w=await f.registry.create(path);controller.abort();return w}}
 await assert.rejects(provisionProjectWorkspace({...f.input,registry,signal:controller.signal}),/abort/i)
 assert.equal(f.rows.length,1)
 const result=await provisionProjectWorkspace(f.input);assert.equal(result.workspaceId,f.rows[0].id)
})


// The native agent's own creation lock does not cover attachment/DB publication.
test('V27.2 full owner transaction queues re-checks, isolates other owners and drains after failure',async()=>{
 const {createPowerSessionQueue}=await import('./public-project-coordinator.mjs')
 const run=createPowerSessionQueue({maxPending:2})
 const order=[]
 let release
 const gate=new Promise(resolve=>{release=resolve})
 const one=run('a',async()=>{order.push('a:start');await gate;order.push('a:commit');throw Error('synthetic rollback')})
 const observed=assert.rejects(one,/synthetic rollback/)
 const two=run('a',async()=>{order.push('a:retry');return 'retry'})
 await assert.rejects(run('a',()=>{throw Error('must not run')}),/AYA_POWER_SESSION_BUSY/)
 assert.equal(await run('b',async()=>{order.push('b:independent');return 'b'}),'b')
 assert.deepEqual(order,['a:start','b:independent'])
 release()
 await observed
 assert.equal(await two,'retry')
 assert.deepEqual(order,['a:start','b:independent','a:commit','a:retry'])
 assert.equal(await run('a',()=> 'new'),'new')
})
