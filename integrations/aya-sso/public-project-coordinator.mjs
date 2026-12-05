// V24 trusted Host coordinator. No browser route or worker credentials.
import {request} from 'node:http'
import {createPublicKey,createHash} from 'node:crypto'
import {isAbsolute,resolve,join} from 'node:path'
import {lstat,realpath} from 'node:fs/promises'
import {verifyPublicAssertion} from './public-assertion.mjs'
import {provisionProjectWorkspace} from './public-project-provision.mjs'
import {projectStorageKey} from './public-project-policy.mjs'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const nativeId=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys
const owns=(v,p)=>v?.ownerKind===p.identityKind&&v.ownerId===p.subject
const invalid=()=>Error('AYA_POWER_PROVISION_INVALID')

// Stable server-owned first-use request; explicit project creation will use its
// own request IDs. Archived defaults are not silently resurrected.
export function defaultPowerRequestId(principal){
 const hex=createHash('sha256').update(JSON.stringify(['aya-power-default-v1',principal.identityKind,principal.subject])).digest('hex').slice(0,32)
 return hex.slice(0,8)+'-'+hex.slice(8,12)+'-4'+hex.slice(13,16)+'-8'+hex.slice(17,20)+'-'+hex.slice(20)
}

// Only the first blank session is provisioned in this read-only phase.
export function defaultPowerSessionId(project){
 const hex=createHash('sha256').update(JSON.stringify(['aya-power-blank-session-v1',project.ownerKind,project.ownerId,project.id])).digest('hex').slice(0,32)
 return hex.slice(0,8)+'-'+hex.slice(8,12)+'-4'+hex.slice(13,16)+'-8'+hex.slice(17,20)+'-'+hex.slice(20)
}

// Serialize the whole native create + durable registration + snapshot refresh,
// not merely native agent creation. Never share an authorization result with
// a queued request: its own operation rechecks the current peer and policy.
export function createPowerSessionQueue({maxPending=8}={}){
 const queues=new Map()
 return async function run(ownerKey,operation){
  let entry=queues.get(ownerKey)
  if(!entry){entry={pending:0,tail:Promise.resolve()};queues.set(ownerKey,entry)}
  if(entry.pending>=maxPending)throw Error('AYA_POWER_SESSION_BUSY')
  entry.pending++
  const task=entry.tail.then(operation)
  entry.tail=task.then(()=>undefined,()=>undefined)
  try{return await task}finally{
   entry.pending--
   if(entry.pending===0&&queues.get(ownerKey)===entry)queues.delete(ownerKey)
  }
 }
}

export function createPowerProvisionCoordinator({root,registry,env=process.env}){
 const key=env.AYA_HARNESS_POWER_PROVISION_KEY,base=env.AYA_HARNESS_NATIVE_POLICY_URL
 if(env.AYA_HARNESS_POWER_PROVISION_PILOT!=='true'||env.AYA_HARNESS_POWER_READ_PILOT!=='true'||env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT==='true'||base!=='http://aya-native-policy-internal:3100'||! /^[a-f0-9]{64}$/.test(key??'')||key===env.AYA_HARNESS_NATIVE_RUNTIME_KEY||key===env.AYA_HARNESS_SSO_GATE_SECRET||typeof root!=='string'||!isAbsolute(root)||!registry)throw Error('AYA_POWER_PROVISION_CONFIG')
 const publicKey=createPublicKey({key:Buffer.from(env.AYA_HARNESS_SSO_PUBLIC_KEY_B64??'','base64'),format:'der',type:'spki'})
 if(publicKey.asymmetricKeyType!=='ed25519')throw Error('AYA_POWER_PROVISION_CONFIG')
 const verify=token=>{const p=verifyPublicAssertion(token,publicKey);if(!p)throw Error('AYA_POWER_PROVISION_DENIED');return p}
 async function post(token,body,signal){
  verify(token);signal?.throwIfAborted()
  const data=JSON.stringify(body)
  const deadline=AbortSignal.timeout(12000)
  return new Promise((resolve,reject)=>{
   const req=request(base+'/api/ai-builder/v5/harness/native-project-provision',{method:'POST',agent:false,signal:signal?AbortSignal.any([signal,deadline]):deadline,headers:{Host:'ayasofia.shop','Content-Type':'application/json','Content-Length':Buffer.byteLength(data),'X-AYA-Power-Provision-Key':key,'X-AYA-Harness-Assertion':token}},res=>{
    if(res.statusCode!==200){res.destroy();reject(Error(res.statusCode===409?'AYA_POWER_PROVISION_CONFLICT':res.statusCode===403||res.statusCode===404?'AYA_POWER_PROVISION_DENIED':'AYA_POWER_PROVISION_UNAVAILABLE'));return}
    let bytes=0;const chunks=[]
    res.on('error',()=>reject(Error('AYA_POWER_PROVISION_UNAVAILABLE')))
    res.on('aborted',()=>reject(Error('AYA_POWER_PROVISION_UNAVAILABLE')))
    res.on('data',chunk=>{bytes+=chunk.length;if(bytes>8192){req.destroy(invalid());return}chunks.push(chunk)})
    res.on('end',()=>{try{const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(v?.ok!==true)throw invalid();resolve(v)}catch{reject(invalid())}})
   })
   req.on('error',()=>reject(Error('AYA_POWER_PROVISION_UNAVAILABLE')));req.end(data)
  })
 }
 async function checkActive(p,r){
  const path=join(resolve(root),projectStorageKey(p.identityKind,p.subject,r.id))
  const rs=await lstat(root),ws=await lstat(path)
  if(await realpath(root)!==resolve(root)||!rs.isDirectory()||rs.isSymbolicLink()||(rs.mode&0o022)!==0||await realpath(path)!==path||!ws.isDirectory()||ws.isSymbolicLink()||(ws.mode&0o077)!==0||typeof process.getuid==='function'&&ws.uid!==process.getuid())throw invalid()
  const matches=registry.list().filter(w=>w.path===path||w.id===r.workspaceId)
  if(matches.length!==1||matches[0].id!==r.workspaceId||matches[0].path!==path)throw invalid()
 }
 return Object.freeze({async create({assertion,requestId,signal}){
  if(typeof requestId!=='string'||!uuid.test(requestId))throw invalid()
  const p=verify(assertion)
  const response=await post(assertion,{action:'reserve',requestId},signal)
  const r=response.reservation
  if(!exact(response,'ok,reservation')||!owns(r,p)||typeof r.id!=='string'||!uuid.test(r.id))throw invalid()
  signal?.throwIfAborted();verify(assertion)
  if(r.state==='active'){
   if(!exact(r,'id,ownerId,ownerKind,state,workspaceId')||typeof r.workspaceId!=='string'||!nativeId.test(r.workspaceId))throw invalid()
   await checkActive(p,r);signal?.throwIfAborted();verify(assertion);return {...r}
  }
  if(r.state!=='pending'||!exact(r,'id,ownerId,ownerKind,state'))throw invalid()
  const result=await provisionProjectWorkspace({root,principal:p,reservation:r,registry,signal})
  const final=await post(assertion,{action:'finalize',...result},signal)
  const project=final.project
  if(!exact(final,'ok,project')||!exact(project,'id,ownerId,ownerKind,state,workspaceId')||!owns(project,p)||project.id!==result.projectId||project.workspaceId!==result.workspaceId||project.state!=='active')throw invalid()
  signal?.throwIfAborted();verify(assertion)
  return {...project}
 },async registerSession({assertion,project,sessionId,signal}){
  if(env.AYA_HARNESS_POWER_SESSION_PILOT!=='true')throw Error('AYA_POWER_SESSION_DISABLED')
  const p=verify(assertion)
  if(!exact(project,'id,ownerId,ownerKind,state,workspaceId')||!owns(project,p)||project.state!=='active'||!uuid.test(project.id)||!nativeId.test(project.workspaceId)||typeof sessionId!=='string'||!nativeId.test(sessionId))throw invalid()
  await checkActive(p,project)
  const rows=registry.list()
  const members=rows.filter(w=>Array.isArray(w.sessionIds)&&w.sessionIds.includes(sessionId))
  if(members.length!==1||members[0].id!==project.workspaceId)throw invalid()
  signal?.throwIfAborted()
  const response=await post(assertion,{action:'registerSession',projectId:project.id,workspaceId:project.workspaceId,sessionId},signal)
  const s=response.session
  if(!exact(response,'ok,session')||!exact(s,'id,projectId,state,workspaceId')||s.id!==sessionId||s.projectId!==project.id||s.workspaceId!==project.workspaceId||s.state!=='active')throw invalid()
  signal?.throwIfAborted();verify(assertion)
  return {...s}
 }})
}
