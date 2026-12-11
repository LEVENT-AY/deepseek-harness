// Private Native Host projection, not enabled by the public text profile.
// The process-local native loop marker is necessary, not sufficient: only a
// trusted run resolver can bind this request to an authenticated project.
import {isDeepStrictEqual} from 'node:util'
const obj=x=>!!x&&typeof x==='object'&&!Array.isArray(x)
const exact=(x,keys)=>obj(x)&&Object.keys(x).every(k=>keys.includes(k))
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x)
const promptRequestId=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const deny=()=>{throw Error('AYA_NATIVE_AGENT_PROJECTION_DENIED')}
// Session snapshots use JSON objects with different prototypes from the live
// registry. Compare their exact JSON data, preserving array/schema order.
const sameJson=(a,b)=>a!==undefined&&b!==undefined&&isDeepStrictEqual(JSON.parse(JSON.stringify(a)),JSON.parse(JSON.stringify(b)))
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
  !sameJson(options.tools,p.tools)||!exact(options.toolHistory,['tools','updates'])||
  !sameJson(options.toolHistory.tools,p.tools)||!Array.isArray(options.toolHistory.updates)||options.toolHistory.updates.length||
  !Array.isArray(options.messages)||options.messages.length<1||options.messages.length>256||!Object.isFrozen(options.messages))return deny()
 let bytes=1024,blocks=0
 const charge=n=>{bytes+=n;if(bytes>2000000)deny()}
 const str=(s,max=1000000)=>{if(typeof s!=='string'||Buffer.byteLength(s)>max)return deny();charge(Buffer.byteLength(s)+64);return s}
 const names=new Set()
 for(const t of p.tools){if(!exact(t,['name','description','parameters'])||!validId(t.name)||t.name.length>64||names.has(t.name)||typeof t.description!=='string'||!obj(t.parameters))return deny();names.add(t.name)}
 const pending=new Set(),seen=new Set()
 let hasUser=false
 const lastOrdinaryUser=options.messages.findLastIndex(m=>m?.role==='user'&&m.source?.kind==='user')
 const messages=options.messages.map((m,index)=>{
  if(!exact(m,['id','role','source','content','toolCallId','isError'])||!Object.isFrozen(m)||!obj(m.source)||!Array.isArray(m.content)||
   !['user','system','assistant','tool'].includes(m.role))return deny()
  const role=m.role
  if(role!=='tool'&&(m.toolCallId!==undefined||m.isError!==undefined||pending.size))return deny()
  const historicalModel=role==='assistant'&&(m.source.provider!==p.provider||m.source.model!==p.model)
  if(role==='assistant'&&(!hasUser||!exact(m.source,['kind','provider','model'])||m.source.kind!=='model'||!route(m.source.provider,m.source.model)||historicalModel&&!(run.allowHistoricalModelRoutes===true&&index<lastOrdinaryUser)))return deny()
  if(role==='system'&&(m.source.kind!=='system-prompt'))return deny()
  if(role==='tool'&&(!exact(m.source,['kind','callId'])||m.source.kind!=='tool'||m.source.callId!==m.toolCallId||!pending.delete(m.toolCallId)||
    m.isError!==undefined&&typeof m.isError!=='boolean'))return deny()
  const switchNotice=role==='user'&&m.source.kind==='model-selection'
  const skillCatalog=role==='user'&&m.source.kind==='skill-catalog'
  const skillInvocation=role==='user'&&m.source.kind==='skill-invocation'
  const runtimeContext=role==='user'&&(m.source.kind==='runtime-context'||switchNotice||skillCatalog||skillInvocation)
  if(role==='user'){
   if(skillCatalog){
    const source=m.source
    if(!names.has('skill')||!exact(source,['kind','form','entries','update','incomplete'])||source.form!=='catalog'||
     !Array.isArray(source.entries)||source.entries.length>32||source.update!==undefined&&source.update!==true||
     source.incomplete!==undefined&&source.incomplete!==true||m.content.length!==1||m.content[0]?.type!=='text'||
     source.entries.some(entry=>!exact(entry,['name','description'])||typeof entry.name!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)||entry.name.length>64||typeof entry.description!=='string'||Buffer.byteLength(entry.description)>2048))return deny()
   }else if(skillInvocation){
    const source=m.source
    if(!hasUser||!names.has('skill')||!exact(source,['kind','form','name'])||source.form!=='instructions'||
     typeof source.name!=='string'||source.name.length>64||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.name)||
     m.content.length!==1||m.content[0]?.type!=='text'||typeof m.content[0].text!=='string'||Buffer.byteLength(m.content[0].text)>32768)return deny()
   }else if(switchNotice){
    if(run.allowHistoricalModelRoutes!==true||!hasUser||!exact(m.source,['kind','form','summary'])||m.source.form!=='notice'||typeof m.source.summary!=='string'||Buffer.byteLength(m.source.summary)>2048||m.content.length!==1||m.content[0]?.type!=='text'||typeof m.content[0].text!=='string'||Buffer.byteLength(m.content[0].text)>2048)return deny()
   }else if(runtimeContext){
    if(!hasUser||!exact(m.source,['kind','form','sections'])||m.source.form!=='snapshot'||!Array.isArray(m.source.sections)||m.source.sections.length>16||m.source.sections.some(s=>!exact(s,['name','text'])||typeof s.name!=='string'||!validId(s.name.replaceAll(':','_'))||typeof s.text!=='string'||Buffer.byteLength(s.text)>16384)||m.content.length!==1||m.content[0]?.type!=='text')return deny()
   }else{
    if(!exact(m.source,['kind','rpcId'])||m.source.kind!=='user'||m.source.rpcId!==undefined&&(typeof m.source.rpcId!=='string'||!promptRequestId.test(m.source.rpcId)))return deny()
    hasUser=true
   }
  }
  const content=m.content.map(b=>{
   if(++blocks>4096||!obj(b))return deny()
   if(exact(b,['type','text'])&&(b.type==='text'||role==='assistant'&&b.type==='reasoning'))return {type:b.type,text:str(b.text)}
   if(b.type==='image'&&role==='user'&&!runtimeContext&&p.vision===true&&exact(b,['type','attachment'])&&exact(b.attachment,['attachmentId','mediaType','bytes','width','height','name','originalDimensions'])){
    const a=b.attachment
    if(!/^sha256:[a-f0-9]{64}$/.test(a.attachmentId)||!['image/png','image/jpeg','image/webp'].includes(a.mediaType)||!Number.isSafeInteger(a.bytes)||a.bytes<1||a.bytes>384*1024||!Number.isSafeInteger(a.width)||!Number.isSafeInteger(a.height)||a.width<1||a.height<1||a.width*a.height>1024*1024||Math.max(a.width,a.height)>1536)return deny()
    charge(a.bytes+128)
    return {type:'image-ref',attachment:structuredClone(a)}
   }
   if(role==='assistant'&&exact(b,['type','id','name','arguments'])&&b.type==='tool-call'&&validId(b.id)&&names.has(b.name)&&!seen.has(b.id)){
    seen.add(b.id);pending.add(b.id)
    return {type:'tool-call',id:str(b.id,128),name:str(b.name,64),arguments:str(b.arguments,65536)}
   }
   return deny()
  })
  return {role,content,...(runtimeContext?{runtimeContext:skillCatalog||skillInvocation?m.source.kind:true}:{}),...(historicalModel?{modelSource:{provider:m.source.provider,model:m.source.model}}:{}),...(role==='tool'?{toolCallId:m.toolCallId,isError:m.isError===true}:{})}
 })
 if(!hasUser||pending.size||!['user','tool'].includes(messages.at(-1).role))return deny()
 options.signal?.throwIfAborted()
 return {provider:p.provider,model:p.model,maxTokens:options.maxTokens,messages}
}

/** Private integration seam for an explicitly installed trusted run resolver
 * and transport. No next() fallback, no tool execution or public registration.
 * The resolver must authenticate and bind scope/lease before returning.
 */
export function createTrustedNativeAgentStream({isAgentLoopRequest,resolveRun,dispatch,toolGate}){
 if([isAgentLoopRequest,resolveRun,dispatch].some(fn=>typeof fn!=='function'))return deny()
 return async function* stream(options){
  if(!isAgentLoopRequest(options)||!options.signal||options.signal.aborted)return deny()
  const run=await resolveRun(options.sessionId,options.signal)
  const body=projectTrustedNativeAgentRequest(options,run,isAgentLoopRequest)
  options.signal.throwIfAborted()
  const calls=[],ids=new Set(),held=[]
  let terminal,bytes=0
  // The trusted dispatch contract settles usage before any output. Do not
  // mint execution permission until its iterator also reaches clean EOF.
  for await(const chunk of dispatch(run,body,options.signal)){
   options.signal.throwIfAborted()
   if(terminal||!obj(chunk))return deny()
   bytes+=Buffer.byteLength(JSON.stringify(chunk))+1
   if(bytes>4000000)return deny()
   if(chunk.type==='finish')terminal=chunk
   else {
    if(chunk.type==='block-end'&&chunk.block?.type==='tool-call'){
     const {id,name,arguments:raw}=chunk.block
     if(!validId(id)||ids.has(id)||calls.length>=64||!run.profile.tools.some(t=>t.name===name)||typeof raw!=='string'||Buffer.byteLength(raw)>65536)return deny()
     const args=JSON.parse(raw)
     if(!obj(args))return deny()
     ids.add(id);calls.push({id,name,args})
    }
    held.push(chunk)
   }
  }
  options.signal.throwIfAborted()
  if(!terminal||!['stop','max-tokens','tool-calls','error','aborted'].includes(terminal.reason?.kind))return deny()
  if(terminal.reason.kind==='tool-calls'){
   if(!calls.length||!toolGate)return deny()
   toolGate.publish(run,options,calls)
  }else if(calls.length)return deny()
  for(const chunk of held){options.signal.throwIfAborted();yield chunk}
  options.signal.throwIfAborted();yield terminal
 }
}

/** Per admitted run, not a global tool allowlist. The trusted isolated-world
 * factory must provide the actual tool definition identities and authority
 * refresh. This gate cannot create a world or make a local tool isolated.
 * Register guard/wrapper only inside a private, separately reviewed profile.
 */
export function createNativeToolGate({run,agent,definitions,authorize}){
 if(!obj(run)||!obj(run.scope)||!obj(run.profile)||!agent||agent.session?.id!==run.scope.sessionId||
  !Array.isArray(definitions)||!Array.isArray(run.profile.tools)||typeof authorize!=='function'||
  !Number.isSafeInteger(run.maxToolCalls)||run.maxToolCalls<1||run.maxToolCalls>256||
  !(run.signal instanceof AbortSignal))return deny()
 const pinned=new Map()
 for(const def of definitions){
  if(!obj(def)||pinned.has(def.name)||typeof def.execute!=='function'||!run.profile.tools.some(t=>t.name===def.name&&t.description===def.description&&sameJson(t.parameters,def.parameters)))return deny()
  pinned.set(def.name,def)
 }
 if(pinned.size!==run.profile.tools.length)return deny()
 const grants=new Map(),seen=new Set()
 let total=0,active=0,closed=false
 const live=()=>!closed&&!run.signal.aborted
 function publish(actual,options,calls){
  if(!live()||actual!==run||options.sessionId!==run.scope.sessionId||options.signal.aborted||grants.size||active||!Array.isArray(calls)||!calls.length||total+calls.length>run.maxToolCalls)return deny()
  const next=new Map()
  for(const c of calls){
   if(!validId(c.id)||seen.has(c.id)||next.has(c.id)||!pinned.has(c.name)||!obj(c.args))return deny()
   next.set(c.id,{name:c.name,args:structuredClone(c.args),signal:options.signal})
  }
  for(const [id,permit] of next){seen.add(id);grants.set(id,permit)}
  total+=next.size
 }
 function match(exec){
  const g=grants.get(exec?.callId)
  return live()&&g&&!g.signal.aborted&&exec.agent===agent&&exec.agent.session?.id===run.scope.sessionId&&
   exec.parent===undefined&&exec.rootCallId===exec.callId&&exec.name===g.name&&
   exec.definition===pinned.get(g.name)&&exec.toolStep?.agent===agent&&exec.toolStep.declares?.(exec.definition)===true&&
   exec.signal instanceof AbortSignal&&!exec.signal.aborted&&isDeepStrictEqual(exec.arguments,g.args)?g:undefined
 }
 function guard(exec){if(!match(exec))return 'AYA_NATIVE_TOOL_NOT_AUTHORIZED'}
 async function execute(exec,next){
  const g=match(exec)
  if(!g||typeof next!=='function')return deny()
  // Consume before awaiting any policy check; a duplicate concurrent call
  // cannot execute. Keep the original caller cancellation plus run lifetime.
  grants.delete(exec.callId);active++
  const signal=AbortSignal.any([exec.signal,g.signal,run.signal])
  try{
   signal.throwIfAborted()
   if(await authorize(run,signal)!==true||!live())return deny()
   signal.throwIfAborted()
   // Native pipeline owns schema, tool result and event persistence. Only
   // the exact trusted definition captured above may reach its body.
   const prior=exec.signal
   exec.signal=signal
   try{const result=await next();signal.throwIfAborted();return result}
   finally{exec.signal=prior}
  }finally{active--}
 }
 function close(){closed=true;grants.clear()}
 return {publish,guard,execute,close}
}

/** Private Host composition: one router for the dedicated agent-only context.
 * Admission, isolated execution-world construction, metering and stop proof
 * remain the caller's responsibility. Never install in the public text Host.
 * A closing session keeps its slot until Native reports idle; the world/lease
 * owner must independently prove worker stop before admitting a new task.
 */
export function createNativeAgentRunRouter({isAgentLoopRequest,maxRuns=2}){
 if(typeof isAgentLoopRequest!=='function'||!Number.isSafeInteger(maxRuns)||maxRuns<1||maxRuns>32)return deny()
 const entries=new Map()
 function register({run,agent,definitions,authorize,dispatch}){
  const id=run?.scope?.sessionId
  if(!validId(id)||entries.has(id)||entries.size>=maxRuns||typeof agent?.whenIdle!=='function'||
   !(run.signal instanceof AbortSignal)||run.signal.aborted||typeof dispatch!=='function'||typeof authorize!=='function')return deny()
  const controller=new AbortController()
  const bound={...run,scope:structuredClone(run.scope),profile:structuredClone(run.profile),signal:AbortSignal.any([run.signal,controller.signal])}
  const gate=createNativeToolGate({run:bound,agent,definitions,authorize:(_bound,signal)=>authorize(run,signal)})
  const entry={gate,signal:bound.signal,active:false,closing:false}
  const live=()=>entries.get(id)===entry&&!entry.closing&&!entry.signal.aborted
  entry.stream=createTrustedNativeAgentStream({
   isAgentLoopRequest,
   async resolveRun(sessionId){if(sessionId!==id||!live())return deny();return bound},
   async *dispatch(_bound,body,signal){
    const fused=AbortSignal.any([signal,bound.signal])
    fused.throwIfAborted()
    for await(const chunk of dispatch(run,body,fused)){fused.throwIfAborted();yield chunk}
    fused.throwIfAborted()
   },
   toolGate:gate
  })
  entries.set(id,entry)
  let closing
  return {close(){
   if(closing)return closing
   entry.closing=true
   gate.close()
   controller.abort(Error('AYA_NATIVE_AGENT_RUN_CLOSED'))
   closing=(async()=>{await agent.whenIdle();if(entries.get(id)===entry&&!entry.active)entries.delete(id);else deny()})()
   return closing
  }}
 }
 async function* stream(options){
  if(!isAgentLoopRequest(options))return deny()
  const entry=entries.get(options.sessionId)
  if(!entry||entry.closing||entry.signal.aborted||entry.active)return deny()
  entry.active=true
  try{
   for await(const chunk of entry.stream(options)){
    entry.signal.throwIfAborted()
    yield chunk
   }
  }finally{entry.active=false}
 }
 function guard(exec){
  const entry=entries.get(exec?.agent?.session?.id)
  return entry&&!entry.closing&&!entry.signal.aborted?entry.gate.guard(exec):'AYA_NATIVE_TOOL_NOT_AUTHORIZED'
 }
 async function execute(exec,next){
  const entry=entries.get(exec?.agent?.session?.id)
  if(!entry||entry.closing||entry.signal.aborted)return deny()
  return entry.gate.execute(exec,next)
 }
 return {register,stream,guard,execute}
}
