import { checkedCompletion } from './public-session-policy.mjs'
import { request } from 'node:http'
import { randomBytes } from 'node:crypto'

const validRoute=(p,m)=>typeof p==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(p)&&typeof m==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,135}$/.test(m)&&!m.includes('://')&&('harness:'+p+'/'+m).length<=145

/** Accept only bounded text metadata, never credentials, URLs or adapter options. */
export function sanitizeRelayCatalog(rows){
 if(!Array.isArray(rows)||rows.length>64)throw Error('AYA_NATIVE_CATALOG_INVALID')
 const seen=new Set(),models=[]
 for(const m of rows){
  if(!validRoute(m?.provider,m?.id)||typeof m.name!=='string'||!m.name.length||m.name.length>100||!Number.isSafeInteger(m.context?.contextWindow)||m.context.contextWindow<1||!Number.isSafeInteger(m.defaultMaxTokens)||m.defaultMaxTokens<1||m.defaultMaxTokens>32768||!Array.isArray(m.inputModalities)||!m.inputModalities.includes('text'))continue
  const key=m.provider+'/'+m.id
  if(seen.has(key))throw Error('AYA_NATIVE_CATALOG_INVALID')
  seen.add(key)
  models.push({provider:m.provider,id:m.id,name:m.name,context:{contextWindow:m.context.contextWindow},defaultMaxTokens:m.defaultMaxTokens,inputModalities:['text'],...(m.systemPromptUpdate==='in-history'?{systemPromptUpdate:'in-history'}:{})})
 }
 return models
}

/** Fixed private ingress, no redirects or user-provided destinations. */
export function createNativePolicyClient(env=process.env){
 const key=env.AYA_HARNESS_NATIVE_RUNTIME_KEY
 const base=env.AYA_HARNESS_NATIVE_POLICY_URL
 if(!/^[a-f0-9]{64}$/.test(key??'')||base!=='http://aya-native-policy-internal:3100')throw Error('AYA_NATIVE_RUNTIME_CONFIG')
 async function exchange(route,body,signal,{timeout=5000,limit=131072,assertion}={}){
  const payload=JSON.stringify(body)
  const deadline=AbortSignal.timeout(timeout)
  const cancellation=signal?AbortSignal.any([signal,deadline]):deadline
  return new Promise((resolve,reject)=>{
   const req=request(base+'/api/ai-builder/v5/harness/'+route,{method:body===undefined?'GET':'POST',agent:false,signal:cancellation,headers:{Host:'ayasofia.shop',...(payload===undefined?{}:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}),'X-AYA-Native-Runtime-Key':key,...(assertion?{'X-AYA-Harness-Assertion':assertion}:{})}},res=>{
    if(res.statusCode!==200){res.resume();reject(Object.assign(Error('AYA_NATIVE_POLICY_DENIED'),{status:res.statusCode}));return}
    const chunks=[];let size=0
    res.on('error',reject)
    res.on('aborted',()=>reject(Error('AYA_NATIVE_POLICY_UNAVAILABLE')))
    res.on('data',chunk=>{size+=chunk.length;if(size>limit){req.destroy(Error('AYA_NATIVE_POLICY_INVALID'));return}chunks.push(chunk)})
    res.on('end',()=>{try{const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(parsed.ok!==true)throw Error('AYA_NATIVE_POLICY_DENIED');resolve(parsed)}catch(e){reject(e)}})
   })
   req.on('error',reject)
   req.end(payload)
  })
 }
 const relay=env.AYA_HARNESS_NATIVE_RELAY_ENABLED==='true'
 const relayClient=relay?{
  async catalog(signal){
   const deadline=AbortSignal.timeout(5000)
   const cancel=signal?AbortSignal.any([signal,deadline]):deadline
   const res=await openRelay('GET',undefined,cancel)
   try{
    if(res.statusCode!==200)throw Error('AYA_NATIVE_CATALOG_UNAVAILABLE')
    const chunks=[];let bytes=0
    for await(const chunk of res){bytes+=chunk.length;if(bytes>65536)throw Error('AYA_NATIVE_CATALOG_INVALID');chunks.push(chunk)}
    const v=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(v.ok!==true||!Array.isArray(v.models))throw Error('AYA_NATIVE_CATALOG_INVALID')
    return sanitizeRelayCatalog(v.models)
   }finally{res.destroy()}
  },
  async *stream(attempt,reservationId,options){
   const ctl=new AbortController()
   const signal=AbortSignal.any([ctl.signal,AbortSignal.timeout(100_000),...(options.signal?[options.signal]:[])])
   const body=JSON.stringify(relayPayload(attempt,reservationId,options))
   let res
   try{
    res=await openRelay('POST',body,signal)
    if(res.statusCode!==200||!String(res.headers['content-type']??'').startsWith('application/x-ndjson'))throw Error('AYA_NATIVE_RELAY_DENIED')
    let pending='',bytes=0,finish
    const decoder=new TextDecoder('utf-8',{fatal:true})
    for await(const chunk of res){
     signal.throwIfAborted()
     bytes+=chunk.length
     if(bytes>4_000_000)throw Error('AYA_NATIVE_RELAY_PROTOCOL')
     pending+=decoder.decode(chunk,{stream:true})
     let i
     while((i=pending.indexOf('\n'))>=0){
      const line=pending.slice(0,i);pending=pending.slice(i+1)
      if(!line||finish)throw Error('AYA_NATIVE_RELAY_PROTOCOL')
      const c=JSON.parse(line)
      if(!c||!['block-start','text-delta','reasoning-delta','block-end','usage','finish'].includes(c.type))throw Error('AYA_NATIVE_RELAY_PROTOCOL')
      if(c.type==='finish')finish=c
      else yield c
     }
    }
    pending+=decoder.decode()
    if(pending||!finish)throw Error('AYA_NATIVE_RELAY_PROTOCOL')
    yield finish
   }finally{ctl.abort();res?.destroy()}
  }
 }:undefined
 function openRelay(method,body,signal){
  return new Promise((resolve,reject)=>{
   const req=request(base+'/api/ai-builder/v5/harness/native-stream',{method,agent:false,signal,headers:{Host:'ayasofia.shop','Content-Type':'application/json','X-AYA-Native-Runtime-Key':key,...(body===undefined?{}:{'Content-Length':Buffer.byteLength(body)})}},resolve)
   req.on('error',reject);req.end(body)
  })
 }
 return {async policy(identity,signal){return (await exchange('native-policy',identity,signal)).policy},async projectSnapshot(identity,signal){return (await exchange('native-project-snapshot',identity,signal)).snapshot},reserve(body,signal){return exchange('native-reserve',body,signal)},settle(body){return exchange('native-settle',body)},async runPowerTask(assertion,task,signal){return exchange('power-task',task,signal,{assertion,timeout:320000,limit:1600*1024})},async readPowerPresentation(assertion,sessionId,signal){return exchange('power-task?sessionId='+encodeURIComponent(sessionId),undefined,signal,{assertion,timeout:15000,limit:1600*1024})},relay:relayClient}
}

/** Bound text-only provider attempts at the final LLM seam. A reservation is
 * conservative, not a billable-token measurement. Deny unknown sessions,
 * non-text content, tool declarations and missing output caps. */
export function describePublicAttempt(options,identity){
 if(!identity||typeof options?.sessionId!=='string'||!options.sessionId||typeof options.provider!=='string'||typeof options.model!=='string')throw Error('AYA_NATIVE_SESSION_DENIED')
 const model='harness:'+options.provider+'/'+options.model
 if(model.length>145||!/^harness:[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,135}$/.test(model)||model.includes('://'))throw Error('AYA_NATIVE_MODEL_DENIED')
 if(!Number.isSafeInteger(options.maxTokens)||options.maxTokens<1||options.maxTokens>32768)throw Error('AYA_NATIVE_OUTPUT_LIMIT')
 if(options.tools?.length||options.toolHistory?.tools?.length||options.toolHistory?.updates?.length||!Array.isArray(options.messages))throw Error('AYA_NATIVE_TEXT_ONLY')
 let inputTokens=1024
 function count(text){if(typeof text!=='string')throw Error('AYA_NATIVE_TEXT_ONLY');inputTokens+=Buffer.byteLength(text,'utf8')+64;if(inputTokens>2000000)throw Error('AYA_NATIVE_INPUT_LIMIT')}
 if(options.system!==undefined)count(options.system)
 for(const message of options.messages){
  if(!['system','user','assistant'].includes(message?.role))throw Error('AYA_NATIVE_TEXT_ONLY')
  if(typeof message.content==='string'){count(message.content);continue}
  if(!Array.isArray(message.content))throw Error('AYA_NATIVE_TEXT_ONLY')
  for(const block of message.content){if(!['text','reasoning'].includes(block?.type))throw Error('AYA_NATIVE_TEXT_ONLY');count(block.text)}
 }
 if(!['account','guest'].includes(identity.kind)||typeof identity.id!=='string'||!identity.id)throw Error('AYA_NATIVE_IDENTITY_DENIED')
 const clientIp=identity.kind==='guest'?identity.clientIp:null
 if(identity.kind==='guest'&&(typeof clientIp!=='string'||!/^[0-9a-fA-F:.]{3,64}$/.test(clientIp)))throw Error('AYA_NATIVE_GUEST_IP_REQUIRED')
 return {kind:identity.kind,id:identity.id,model,inputTokens,maxOutputTokens:options.maxTokens,clientIp,...(identity.projectScope?{projectScope:identity.projectScope}:{})}
}

/** Reconstruct the relay's narrow wire body; never forward session metadata, tools,
 * credential references, provider endpoints, or arbitrary options. */
export function relayPayload(attempt,reservationId,options){
 if(typeof reservationId!=='string'||!/^[a-f0-9]{64}$/.test(reservationId))throw Error('AYA_NATIVE_RESERVATION_DENIED')
 if(attempt.model!=='harness:'+options.provider+'/'+options.model||attempt.maxOutputTokens!==options.maxTokens||options.maxTokens>32768)throw Error('AYA_NATIVE_RELAY_DENIED')
 return {kind:attempt.kind,id:attempt.id,reservationId,provider:options.provider,model:options.model,maxTokens:options.maxTokens,...(attempt.projectScope?{projectScope:attempt.projectScope}:{}),
  ...(options.system===undefined?{}:{system:options.system}),
  messages:options.messages.map(m=>({role:m.role,content:typeof m.content==='string'?[{type:'text',text:m.content}]:m.content.map(b=>({type:b.type,text:b.text}))}))}
}

/** Reuse the native atomic registration handle. Refresh on authorized public
 * entry points, not a daemon or a second provider settings store. A shared
 * in-flight fetch avoids per-model requests; dispatch rechecks AYA separately. */
export function registerPublicRelayAdapter(ctx,relay){
 let rows=[],providers=[],handle,pending,closed=false
 const adapter={
  providerInfo(provider){return {id:provider,name:provider}},
  providerRetryPolicy(){return undefined},
  imageRequestPricing(){return undefined},
  imageRequestTarget(){throw Error('AYA_NATIVE_TEXT_ONLY')},
  async listModels(provider){return rows.filter(m=>m.provider===provider)},
  async resolveModel(provider,model,signal){
   signal?.throwIfAborted()
   const info=rows.find(m=>m.provider===provider&&m.id===model)
   if(!info||closed)throw Error('AYA_NATIVE_MODEL_DENIED')
   return info
  },
  async prepareCall(provider,model,signal){
   return {model:await adapter.resolveModel(provider,model,signal),stream:adapter.stream}
  },
  async *stream(){throw Error('AYA_NATIVE_RELAY_REQUIRED')}
 }
 function publish(next){
  if(closed)throw Error('AYA_NATIVE_CATALOG_CLOSED')
  const ids=[...new Set(next.map(m=>m.provider))].sort()
  const previous=rows
  rows=next
  try{
   if(!handle&&ids.length)handle=ctx.llm.registerAdapter(ids,adapter)
   else if(handle&&JSON.stringify(ids)!==JSON.stringify(providers))handle.replace(ids)
   providers=ids
  }catch(e){rows=previous;throw e}
 }
 function refresh(){
  if(closed)return Promise.reject(Error('AYA_NATIVE_CATALOG_CLOSED'))
  if(!pending)pending=(async()=>{
   try{publish(sanitizeRelayCatalog(await relay.catalog()))}
   catch(e){if(!closed)publish([]);throw e}
  })().finally(()=>{pending=undefined})
  return pending
 }
 ctx.effect(()=>()=>{closed=true;rows=[];providers=[];handle?.();handle=undefined},'aya-public: relay provider registration')
 return {adapter,refresh}
}

/** Mount only on a dedicated public Host. Never intercept the admin Host. */
export function installPublicExecution(ctx,resolveIdentity,client,{projectText=false}={}){
 if(projectText?(process.env.AYA_HARNESS_POWER_TEXT_PILOT!=='true'&&process.env.AYA_HARNESS_POWER_NATIVE_COMPOSER_PILOT!=='true')||!client.relay:process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT!=='true')throw Error('AYA_NATIVE_EXECUTION_DISABLED')
 ctx.tools.guard(()=> 'AYA_NATIVE_TEXT_ONLY')
 const registry=client.relay?registerPublicRelayAdapter(ctx,client.relay):undefined
 const active=new Map()
 ctx.on('llm/stream',async function* (options,next){
  const identity=await resolveIdentity(options.sessionId)
  if(projectText&&(!identity?.projectScope||identity.projectScope.sessionId!==options.sessionId))throw Error('AYA_NATIVE_SESSION_DENIED')
  let attempt=describePublicAttempt(options,identity)
  const key=JSON.stringify([attempt.kind,attempt.id])
  const policy=await client.policy({kind:attempt.kind,id:attempt.id},options.signal)
  if(!policy||!Array.isArray(policy.models)||!policy.models.includes(attempt.model)||(!client.relay&&attempt.maxOutputTokens>policy.maxOutputTokens)||!Number.isSafeInteger(policy.maxConcurrentTurns)||policy.maxConcurrentTurns<1||policy.maxConcurrentTurns>16)throw Error('AYA_NATIVE_POLICY_DENIED')
  if((active.get(key)??0)>=policy.maxConcurrentTurns)throw Error('AYA_NATIVE_CONCURRENCY_LIMIT')
  active.set(key,(active.get(key)??0)+1)
  try{
   options.signal?.throwIfAborted()
   // A trusted per-attempt ID binds the atomic durable quota reservation.
   // Never retry a provider dispatch after an ambiguous reservation response.
   const attemptId=randomBytes(32).toString('hex')
   if(client.relay){
    const info=await registry.adapter.resolveModel(options.provider,options.model,options.signal)
    const cap=Math.min(attempt.maxOutputTokens,policy.maxOutputTokens,info.defaultMaxTokens,info.context.contextWindow-attempt.inputTokens)
    if(!Number.isSafeInteger(cap)||cap<1)throw Error('AYA_NATIVE_OUTPUT_LIMIT')
    attempt={...attempt,maxOutputTokens:cap}
   }
   const result=await client.reserve({...attempt,attemptId,...(client.relay?{fitOutput:true}:{})},options.signal)
   if(result?.ok!==true||result.reservationId!==attemptId)throw Error('AYA_NATIVE_RESERVATION_DENIED')
   if(client.relay){
    const cap=result.maxOutputTokens
    if(!Number.isSafeInteger(cap)||cap<1||cap>attempt.maxOutputTokens||result.reserved!==attempt.inputTokens+cap)throw Error('AYA_NATIVE_RESERVATION_DENIED')
    attempt={...attempt,maxOutputTokens:cap}
    options={...options,maxTokens:cap}
   }else if(result.reserved!==attempt.inputTokens+attempt.maxOutputTokens)throw Error('AYA_NATIVE_RESERVATION_DENIED')
   options.signal?.throwIfAborted()
   let actual,ambiguous=false,finished=false
   const reservationId=result.reservationId
   // The trusted relay claims the ticket and settles measured usage itself.
   // There is no fallback to a directly configured provider in this mode.
   if(client.relay){
    if(!projectText){yield* client.relay.stream(attempt,reservationId,options);return}
    const ctl=new AbortController()
    const signal=options.signal?AbortSignal.any([options.signal,ctl.signal]):ctl.signal
    const check=async()=>{
      const current=await resolveIdentity(options.sessionId)
      if(!current||current.kind!==identity.kind||current.id!==identity.id||current.plan!==identity.plan||JSON.stringify(current.projectScope)!==JSON.stringify(identity.projectScope))throw Error('AYA_POWER_REVOKED')
      const p=await client.policy({kind:identity.kind,id:identity.id},signal)
      if(p?.plan!==identity.plan||!p.models?.includes(attempt.model)||attempt.maxOutputTokens>p.maxOutputTokens)throw Error('AYA_POWER_REVOKED')
    }
    let timer,pending=false
    try{
      await check()
      timer=setInterval(()=>{if(pending||signal.aborted)return;pending=true;void check().catch(()=>ctl.abort(Error('AYA_POWER_REVOKED'))).finally(()=>{pending=false})},2000)
      timer.unref()
      for await(const chunk of checkedCompletion(client.relay.stream(attempt,reservationId,{...options,signal}))){
        signal.throwIfAborted();yield chunk
      }
    }finally{clearInterval(timer);ctl.abort()}
    return
   }
   for await(const chunk of next()){
    if(chunk.type==='usage'){
     const total=chunk.usage?.totalTokens
     if(Number.isSafeInteger(total)&&total>0){
      // A differing exact total is ambiguous: retain the reservation.
      if(actual!==undefined&&actual!==total)ambiguous=true
      actual=total
     }
    }
    if(chunk.type==='finish'&&!finished){
     finished=true
     if(['stop','max-tokens'].includes(chunk.reason?.kind)&&!options.signal?.aborted&&!ambiguous&&Number.isSafeInteger(actual)&&actual<=result.reserved&&typeof reservationId==='string'&&/^[a-f0-9]{64}$/.test(reservationId)){
      // A bounded, authenticated, one-time refund. Settlement failure must
      // not discard an already generated response; the reservation remains.
      await client.settle({reservationId,actual}).catch(()=>undefined)
     }
    }
    yield chunk
   }
  }finally{
   const n=(active.get(key)??1)-1
   if(n>0)active.set(key,n);else active.delete(key)
  }
 })
 return registry
}
