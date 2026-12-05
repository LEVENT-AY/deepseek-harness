import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { generateKeyPairSync,randomBytes,sign } from 'node:crypto'
import { apply } from './public-admission.mjs'
import { publicWorkspacePath } from './public-workspace-policy.mjs'
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const root='/srv/aya-public'
const values={
 AYA_HARNESS_PUBLIC_READ_PILOT:'true',
 AYA_HARNESS_PUBLIC_WORKSPACE_ROOT:root,
 AYA_HARNESS_SSO_PUBLIC_KEY_B64:publicKey.export({type:'spki',format:'der'}).toString('base64'),
}
const old=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]))
Object.assign(process.env,values)
let auth,policy,cleanup,webCleanup,leaseRoute,webListeners={},created=0
const workspaces=['a','b'].map(subject=>({id:subject,path:publicWorkspacePath(root,{kind:'aya-user',identityKind:'account',subject}),sessionIds:[subject+'-session']}))
const ctx={
 effect(fn){cleanup=fn()},
 inject(services,fn){assert.deepEqual(services,['webServer']);fn({webServer:{register(route){leaseRoute=route;return()=>{}}},effect(f){webCleanup=f()},on(name,handler){webListeners[name]=handler}})},
 on(name,handler){assert.equal(name,'aya-public/workspace');assert.equal(typeof handler,'function')},
 remoteAccess:{registerPolicy(kind,p){assert.equal(kind,'aya-user');policy=p},invalidate(){}},
 workspaceRegistry:{list:()=>workspaces},
 connection:{
  authentication:{register(p){auth=p.authenticate}},
  createPeer(options){created++;const c=new AbortController();return {...options,signal:c.signal,async dispose(){c.abort()}}},
 },
}
function issue(sub,plan='PRO',iat=Math.floor(Date.now()/1000)){
 const body='v1.'+Buffer.from(JSON.stringify({iss:'aya-sofia',aud:'aya-harness-public',sub,kind:'account',plan,iat,exp:iat+30,jti:randomBytes(16).toString('base64url')})).toString('base64url')
 return {headers:{'x-aya-harness-assertion':body+'.'+sign(null,Buffer.from(body),privateKey).toString('base64url')}}
}
try{
 apply(ctx)
 assert.equal(auth({headers:{}}),undefined)
 const req=issue('a'),a=auth(req),b=auth(issue('b'))
 assert.equal(a.principal.kind,'aya-user');assert.equal(a.interactions,'answer');assert.equal(b.interactions,'answer')
 assert.ok(policy.bindings(a.principal).every(binding=>binding.role.actions.every(action=>!action.startsWith('event:')&&!action.startsWith('directoryPicker/')&&!action.startsWith('connectorAccounts/'))))
 assert.equal(auth(req),a);assert.equal(created,2)
 assert.equal(leaseRoute.path,'/_aya_lease_v1')
 assert.equal(leaseRoute.auth,'required')
 const table=[],otherTable=[]
 webListeners['webserver/index-inject'](table,a)
 webListeners['webserver/index-inject'](otherTable,b)
 const nonce=table[0].text.match(/const nonce="([a-f0-9]{32})"/)[1]
 const otherNonce=otherTable[0].text.match(/const nonce="([a-f0-9]{32})"/)[1]
 assert.notEqual(nonce,otherNonce)
 function lease(peer,value,method='GET'){
  let status
  leaseRoute.handler({method,headers:{'x-aya-page-lease':value}},{writeHead(n){status=n},end(){}},peer)
  return status
 }
 assert.equal(lease(a,nonce),204)
 assert.equal(lease(b,nonce),409)
 assert.equal(lease(a,'invalid'),409)
 assert.equal(lease(a,nonce,'POST'),405)
 assert.equal(lease(undefined,nonce),409)
 const oldTime=Date.now
 // A near-expiry socket has only the remainder of its own 30s claim even
 // when fresh HTTP admission renews the shared Peer.
 const now=Math.floor(oldTime()/1000)
 Date.now=()=>now*1000+990
 const socket=new EventEmitter()
 socket.destroyed=false
 socket.destroy=function(){this.destroyed=true;this.emit('close')}
 try{
  const nearExpiry=issue('a','PRO',now-29)
  assert.equal(auth(nearExpiry),a)
  let delegated=false
  await webListeners['webserver/upgrade'](nearExpiry,socket,Buffer.alloc(0),a,async()=>{delegated=true})
  assert.equal(delegated,true)
  assert.equal(auth(issue('a','PRO',now)),a)
  await new Promise(r=>setTimeout(r,30))
  assert.equal(socket.destroyed,true)
  assert.equal(a.signal.aborted,false)
  assert.equal(lease(a,nonce),204)
  const wrong=new EventEmitter()
  wrong.destroy=function(){this.destroyed=true}
  await webListeners['webserver/upgrade'](issue('b'),wrong,Buffer.alloc(0),a,async()=>{throw Error('identity mismatch delegated')})
  assert.equal(wrong.destroyed,true)
 }finally{Date.now=oldTime}
 assert.deepEqual(policy.bindings(a.principal).map(x=>x.resource.id).filter(Boolean),['a','a-session'])
 assert.deepEqual(policy.bindings(b.principal).map(x=>x.resource.id).filter(Boolean),['b','b-session'])
 assert.deepEqual(policy.bindings({...a.principal,subject:'missing'}),[])
 assert.equal(auth({...req,signal:AbortSignal.abort()}),undefined)
 assert.equal(auth(issue('a','GUEST',Math.floor(Date.now()/1000)-1)),undefined)
 assert.equal(a.signal.aborted,true)
 assert.deepEqual(policy.bindings(a.principal),[])
 cleanup()
 assert.equal(b.signal.aborted,true)
 assert.deepEqual(policy.bindings(b.principal),[])
 console.log('Public admission and native policy integration PASS (mock Host)')
}finally{
 webCleanup?.()
 cleanup?.()
 for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v}
}
