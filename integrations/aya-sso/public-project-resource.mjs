// Candidate native WebServer resource adapter; registration is explicit.
// No production registration until authoritative storage/peer wiring passes QA.
import {createHash} from 'node:crypto'
import {admitProjectAction} from './public-project-policy.mjs'
const route='/_aya_project_v1'
const maxBytes=8*1024*1024
const headers={'cache-control':'no-store','x-content-type-options':'nosniff'}
const error=(status)=>new Response(null,{status,headers})
const reply=value=>Response.json(value,{headers})
const keys={ 'project/read':['action','projectId'], 'session/read':['action','projectId','sessionId'], 'artifact/read':['action','projectId','sessionId','artifactId'] }
function parse(request){
 const params=new URL(request.url).searchParams
 const action=params.get('action')
 const fields=Object.hasOwn(keys,action)?keys[action]:undefined
 if(!fields||[...params.keys()].length!==fields.length||fields.some(k=>params.getAll(k).length!==1))return undefined
 return Object.fromEntries(fields.map(k=>[k,params.get(k)]))
}
export function createProjectResource({claimFor,loadSnapshot,readPublished,clock=()=>Math.floor(Date.now()/1000)}){
 if([claimFor,loadSnapshot,readPublished,clock].some(f=>typeof f!=='function'))throw Error('AYA_PROJECT_CONFIG')
 async function authorize(peer,request,signal){
  signal.throwIfAborted()
  const principal=claimFor(peer)
  if(peer?.signal?.aborted||!principal||principal.expiresAt<=clock())return undefined
  const snapshot=await loadSnapshot(principal,request.projectId,signal)
  signal.throwIfAborted()
  const current=claimFor(peer)
  if(!current||peer?.signal?.aborted||current.identityKind!==principal.identityKind||current.subject!==principal.subject||current.plan!==principal.plan)return undefined
  return admitProjectAction({...snapshot,principal:current,request,now:clock()})
 }
 return async (request,peer)=>{
  if(request.method!=='GET')return error(405)
  if(!peer||peer.signal?.aborted||!claimFor(peer))return error(401)
  const input=parse(request)
  if(!input)return error(400)
  const signal=peer.signal?AbortSignal.any([request.signal,peer.signal]):request.signal
  try{
   const scope=await authorize(peer,input,signal)
   if(!scope)return error(404)
   if(input.action!=='artifact/read')return reply({projectId:scope.projectId,...(scope.sessionId?{sessionId:scope.sessionId}:{})})
   // The store must return a bounded immutable byte snapshot, not an arbitrary path.
   const raw=await readPublished(scope,{signal,maxBytes})
   if(!(raw instanceof Uint8Array)||raw.byteLength>maxBytes)return error(404)
   const bytes=Buffer.from(raw)
   if(createHash('sha256').update(bytes).digest('hex')!==scope.digest)return error(404)
   const latest=await authorize(peer,input,signal)
   if(!latest||['projectId','workspaceId','sessionId','artifactId','storageKey','digest'].some(k=>latest[k]!==scope[k]))return error(404)
   signal.throwIfAborted()
   return new Response(bytes,{headers:{...headers,'content-type':'application/octet-stream','content-disposition':'attachment; filename="artifact.bin"','content-length':String(bytes.length)}})
  }catch{return error(503)}
 }
}
export function registerProjectResource(webServer,dependencies){
 return webServer.register({kind:'exact',path:route,auth:'required',methods:['GET'],resource:createProjectResource(dependencies)})
}
