import assert from 'node:assert/strict'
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
let auth,policy,cleanup,created=0
const workspaces=['a','b'].map(subject=>({id:subject,path:publicWorkspacePath(root,{kind:'aya-user',identityKind:'account',subject}),sessionIds:[subject+'-session']}))
const ctx={
 effect(fn){cleanup=fn()},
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
 assert.equal(a.principal.kind,'aya-user');assert.equal(a.interactions,'none')
 assert.equal(auth(req),a);assert.equal(created,2)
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
 cleanup?.()
 for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v}
}
