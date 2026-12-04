import { request } from 'node:http'

/** Fixed private ingress, no redirects or user-provided destinations. */
export function createNativePolicyClient(env=process.env){
 const key=env.AYA_HARNESS_NATIVE_RUNTIME_KEY
 const base=env.AYA_HARNESS_NATIVE_POLICY_URL
 if(!/^[a-f0-9]{64}$/.test(key??'')||base!=='http://aya-native-policy-internal:3100')throw Error('AYA_NATIVE_RUNTIME_CONFIG')
 async function post(route,body,signal){
  const payload=JSON.stringify(body)
  const deadline=AbortSignal.timeout(5000)
  const cancellation=signal?AbortSignal.any([signal,deadline]):deadline
  return new Promise((resolve,reject)=>{
   const req=request(base+'/api/ai-builder/v5/harness/'+route,{method:'POST',agent:false,signal:cancellation,headers:{Host:'ayasofia.shop','Content-Type':'application/json','Content-Length':Buffer.byteLength(payload),'X-AYA-Native-Runtime-Key':key}},res=>{
    if(res.statusCode!==200){res.resume();reject(Error('AYA_NATIVE_POLICY_DENIED'));return}
    const chunks=[];let size=0
    res.on('error',reject)
    res.on('aborted',()=>reject(Error('AYA_NATIVE_POLICY_UNAVAILABLE')))
    res.on('data',chunk=>{size+=chunk.length;if(size>131072){req.destroy(Error('AYA_NATIVE_POLICY_INVALID'));return}chunks.push(chunk)})
    res.on('end',()=>{try{const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(parsed.ok!==true)throw Error('AYA_NATIVE_POLICY_DENIED');resolve(parsed)}catch(e){reject(e)}})
   })
   req.on('error',reject)
   req.end(payload)
  })
 }
 return {async policy(identity,signal){return (await post('native-policy',identity,signal)).policy},reserve(body,signal){return post('native-reserve',body,signal)},settle(body){return post('native-settle',body)}}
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
 return {kind:identity.kind,id:identity.id,model,inputTokens,maxOutputTokens:options.maxTokens,clientIp}
}

/** Mount only on a dedicated public Host. Never intercept the admin Host. */
export function installPublicExecution(ctx,resolveIdentity,client){
 if(process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT!=='true')throw Error('AYA_NATIVE_EXECUTION_DISABLED')
 ctx.tools.guard(()=> 'AYA_NATIVE_TEXT_ONLY')
 const active=new Map()
 ctx.on('llm/stream',async function* (options,next){
  const identity=resolveIdentity(options.sessionId)
  const attempt=describePublicAttempt(options,identity)
  const key=JSON.stringify([attempt.kind,attempt.id])
  const policy=await client.policy({kind:attempt.kind,id:attempt.id},options.signal)
  if(!policy||!Array.isArray(policy.models)||!policy.models.includes(attempt.model)||attempt.maxOutputTokens>policy.maxOutputTokens||!Number.isSafeInteger(policy.maxConcurrentTurns)||policy.maxConcurrentTurns<1||policy.maxConcurrentTurns>16)throw Error('AYA_NATIVE_POLICY_DENIED')
  if((active.get(key)??0)>=policy.maxConcurrentTurns)throw Error('AYA_NATIVE_CONCURRENCY_LIMIT')
  active.set(key,(active.get(key)??0)+1)
  try{
   options.signal?.throwIfAborted()
   const result=await client.reserve(attempt,options.signal)
   if(result?.ok!==true||result.reserved!==attempt.inputTokens+attempt.maxOutputTokens)throw Error('AYA_NATIVE_RESERVATION_DENIED')
   options.signal?.throwIfAborted()
   let actual,ambiguous=false,finished=false
   const reservationId=result.reservationId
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
}
