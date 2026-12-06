// Private Native Host projection, not enabled by the public text profile.
// The process-local native loop marker is necessary, not sufficient: only a
// trusted run resolver can bind this request to an authenticated project.
import {isDeepStrictEqual} from 'node:util'
const obj=x=>!!x&&typeof x==='object'&&!Array.isArray(x)
const exact=(x,keys)=>obj(x)&&Object.keys(x).every(k=>keys.includes(k))
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x)
const deny=()=>{throw Error('AYA_NATIVE_AGENT_PROJECTION_DENIED')}
const route=(p,m)=>typeof p==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(p)&&typeof m==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,135}$/.test(m)&&!m.includes('://')&&('harness:'+p+'/'+m).length<=145
/** Input is the original marked object at the existing llm/stream waterfall.
 * Never accept this projection from a worker, browser or unmarked LLM caller.
 * Explicitly reject unsupported native replay/configuration rather than silently
 * changing the canonical provider-visible history. Initial profile is fixed.
 */
export function projectTrustedNativeAgentRequest(options,run,isAgentLoopRequest){
 if(typeof isAgentLoopRequest!=='function'||!obj(options)||!isAgentLoopRequest(options)||!Object.isFrozen(options)||
  !obj(run)||!obj(run.scope)||!obj(run.profile)||!validId(run.scope.sessionId)||options.sessionId!==run.scope.sessionId)return deny()
 const p=run.profile
 if(!route(p.provider,p.model)||options.provider!==p.provider||options.model!==p.model||
  !Number.isSafeInteger(p.maxOutputTokens)||p.maxOutputTokens<1||p.maxOutputTokens>32768||
  !Number.isSafeInteger(options.maxTokens)||options.maxTokens<1||options.maxTokens>p.maxOutputTokens||
  !exact(options,['provider','model','maxTokens','messages','tools','toolHistory','sessionId','signal'])||
  !Array.isArray(p.tools)||p.tools.length<1||p.tools.length>64||
  !isDeepStrictEqual(options.tools,p.tools)||!exact(options.toolHistory,['tools','updates'])||
  !isDeepStrictEqual(options.toolHistory.tools,p.tools)||!Array.isArray(options.toolHistory.updates)||options.toolHistory.updates.length||
  !Array.isArray(options.messages)||options.messages.length<1||options.messages.length>256||!Object.isFrozen(options.messages))return deny()
 let bytes=1024,blocks=0
 const charge=n=>{bytes+=n;if(bytes>2000000)deny()}
 const str=(s,max=1000000)=>{if(typeof s!=='string'||Buffer.byteLength(s)>max)return deny();charge(Buffer.byteLength(s)+64);return s}
 const names=new Set()
 for(const t of p.tools){if(!exact(t,['name','description','parameters'])||!validId(t.name)||t.name.length>64||names.has(t.name)||typeof t.description!=='string'||!obj(t.parameters))return deny();names.add(t.name)}
 const pending=new Set(),seen=new Set()
 let hasUser=false
 const messages=options.messages.map(m=>{
  if(!exact(m,['id','role','source','content','toolCallId','isError'])||!Object.isFrozen(m)||!obj(m.source)||!Array.isArray(m.content)||
   !['user','system','assistant','tool'].includes(m.role))return deny()
  const role=m.role
  if(role!=='tool'&&(m.toolCallId!==undefined||m.isError!==undefined||pending.size))return deny()
  if(role==='assistant'&&(!hasUser||!exact(m.source,['kind','provider','model'])||m.source.kind!=='model'||m.source.provider!==p.provider||m.source.model!==p.model))return deny()
  if(role==='system'&&(m.source.kind!=='system-prompt'))return deny()
  if(role==='tool'&&(!exact(m.source,['kind','callId'])||m.source.kind!=='tool'||m.source.callId!==m.toolCallId||!pending.delete(m.toolCallId)||
    m.isError!==undefined&&typeof m.isError!=='boolean'))return deny()
  if(role==='user')hasUser=true
  const content=m.content.map(b=>{
   if(++blocks>4096||!obj(b))return deny()
   if(exact(b,['type','text'])&&(b.type==='text'||role==='assistant'&&b.type==='reasoning'))return {type:b.type,text:str(b.text)}
   if(role==='assistant'&&exact(b,['type','id','name','arguments'])&&b.type==='tool-call'&&validId(b.id)&&names.has(b.name)&&!seen.has(b.id)){
    seen.add(b.id);pending.add(b.id)
    return {type:'tool-call',id:str(b.id,128),name:str(b.name,64),arguments:str(b.arguments,65536)}
   }
   return deny()
  })
  return {role,content,...(role==='tool'?{toolCallId:m.toolCallId,isError:m.isError===true}:{})}
 })
 if(!hasUser||pending.size||!['user','tool'].includes(messages.at(-1).role))return deny()
 options.signal?.throwIfAborted()
 return {provider:p.provider,model:p.model,maxTokens:options.maxTokens,messages}
}

/** Private integration seam for an explicitly installed trusted run resolver
 * and transport. No next() fallback, no tool execution or public registration.
 * The resolver must authenticate and bind scope/lease before returning.
 */
export function createTrustedNativeAgentStream({isAgentLoopRequest,resolveRun,dispatch}){
 if([isAgentLoopRequest,resolveRun,dispatch].some(fn=>typeof fn!=='function'))return deny()
 return async function* stream(options){
  if(!isAgentLoopRequest(options)||!options.signal||options.signal.aborted)return deny()
  const run=await resolveRun(options.sessionId,options.signal)
  const body=projectTrustedNativeAgentRequest(options,run,isAgentLoopRequest)
  options.signal.throwIfAborted()
  for await(const chunk of dispatch(run,body,options.signal)){
   options.signal.throwIfAborted()
   yield chunk
  }
 }
}
