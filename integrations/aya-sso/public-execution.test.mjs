import assert from 'node:assert/strict'
import { describePublicAttempt, installPublicExecution, relayPayload, sanitizeRelayCatalog } from './public-execution.mjs'

const identity={kind:'account',id:'account-a'}
const request={sessionId:'a1',provider:'opencode',model:'test',maxTokens:128,messages:[{role:'user',content:[{type:'text',text:'hello'}]}]}
const described=describePublicAttempt(request,identity)
assert.equal(described.model,'harness:opencode/test')
assert.ok(described.inputTokens>5)
assert.equal(described.maxOutputTokens,128)
assert.equal(described.clientIp,null)
for(const bad of [
 {...request,sessionId:undefined},
 {...request,maxTokens:undefined},
 {...request,maxTokens:32769},
 {...request,tools:[{name:'shell'}]},
 {...request,messages:[{role:'user',content:[{type:'image'}]}]},
 {...request,model:'https://bad'},
])assert.throws(()=>describePublicAttempt(bad,identity))
assert.throws(()=>describePublicAttempt(request,null))
assert.throws(()=>describePublicAttempt(request,{kind:'guest',id:'a'.repeat(48)}))
assert.equal(describePublicAttempt(request,{kind:'guest',id:'a'.repeat(48),clientIp:'192.0.2.1'}).clientIp,'192.0.2.1')
let guard,stream,called=0,reserved=0,allow=true,attemptIds=[]
const ctx={tools:{guard(g){guard=g}},on(name,fn){assert.equal(name,'llm/stream');stream=fn}}
const client={async policy(){return {models:allow?[described.model]:[],maxOutputTokens:128,maxConcurrentTurns:1}},async reserve(a){reserved++;assert.match(a.attemptId,/^[a-f0-9]{64}$/);attemptIds.push(a.attemptId);return {ok:true,reserved:a.inputTokens+a.maxOutputTokens,reservationId:a.attemptId}}}
const old=process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT
try{
 process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT='true'
 installPublicExecution(ctx,id=>id==='a1'?identity:undefined,client)
 assert.equal(guard(),'AYA_NATIVE_TEXT_ONLY')
 async function* next(){called++;yield {type:'finish'}}
 async function collect(s){const out=[];for await(const c of s)out.push(c);return out}
 assert.deepEqual(await collect(stream(request,next)),[{type:'finish'}])
 assert.equal(called,1);assert.equal(reserved,1)
 await assert.rejects(collect(stream({...request,sessionId:'b1'},next)))
 allow=false
 await assert.rejects(collect(stream(request,next)))
 assert.equal(called,1);assert.equal(reserved,1)
 allow=true
 const first=stream(request,next)
 await first.next()
 await assert.rejects(collect(stream(request,next)),/CONCURRENCY/)
 await first.return()
 assert.equal(called,2);assert.equal(reserved,2);assert.equal(new Set(attemptIds).size,2)
 client.reserve=async()=>({ok:false})
 await assert.rejects(collect(stream(request,next)),/RESERVATION/)
 assert.equal(called,2)
 client.reserve=async a=>({ok:true,reserved:a.inputTokens+a.maxOutputTokens,reservationId:a.attemptId})
 await assert.rejects(collect(stream({...request,signal:AbortSignal.abort()},next)))
 assert.equal(called,2)
 await collect(stream(request,next))
 assert.equal(called,3)
 const settlements=[]
 const reservationId='a'.repeat(64)
 let lastAttemptId
 client.reserve=async a=>{lastAttemptId=a.attemptId;return {ok:true,reserved:a.inputTokens+a.maxOutputTokens,reservationId:a.attemptId}}
 client.settle=async body=>{settlements.push(body);return {ok:true,accepted:true}}
 const usage=totalTokens=>({type:'usage',usage:{inputTokens:10,outputTokens:5,totalTokens}})
 const stop={type:'finish',reason:{kind:'stop'}}
 const sequence=items=>async function*(){yield* items}
 const good=[usage(15),stop]
 assert.deepEqual(await collect(stream(request,sequence(good))),good)
 assert.deepEqual(settlements,[{reservationId:lastAttemptId,actual:15}])
 for(const items of [[stop],[usage(undefined),stop],[usage(15),usage(16),stop],[usage(999999),stop],[usage(15),{type:'finish',reason:{kind:'error'}}],[usage(15)]]){
  await collect(stream(request,sequence(items)))
 }
 assert.equal(settlements.length,1)
 client.settle=async()=>{throw Error('unavailable')}
 assert.deepEqual(await collect(stream(request,sequence(good))),good)
 console.log('Native execution quota boundary and authoritative settlement PASS (mock Host)')
}finally{
 if(old===undefined)delete process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT
 else process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT=old
}

const relayRequest={...request,provider:'sensenova',model:'sensenova-6.8-flash-lite',messages:[{role:'system',id:'private-session-id',content:[{type:'text',text:'policy'}]},{role:'user',content:[{type:'text',text:'hello'}]}]}
const relayAttempt=describePublicAttempt(relayRequest,identity)
const ticket='a'.repeat(64)
const body=relayPayload(relayAttempt,ticket,relayRequest)
assert.deepEqual(body.messages,[{role:'system',content:[{type:'text',text:'policy'}]},{role:'user',content:[{type:'text',text:'hello'}]}])
assert.equal(body.reservationId,ticket)
assert.equal(body.sessionId,undefined)
assert.throws(()=>relayPayload(relayAttempt,'invalid',relayRequest))
assert.throws(()=>relayPayload(relayAttempt,ticket,{...relayRequest,maxTokens:1025}))
let relayHook,adapter,dispatches=0,settled=0,disposed=0,release,registered=[],replacements=0,catalogCalls=0
const relayCtx={tools:{guard(){}},llm:{registerAdapter(ids,value){assert.deepEqual(ids,['sensenova']);registered=ids;adapter=value;const dispose=()=>{disposed++;registered=[]};dispose.replace=ids=>{registered=ids;replacements++};return dispose}},effect(f){release=f()},on(name,fn){assert.equal(name,'llm/stream');relayHook=fn}}
const relayModel={provider:'sensenova',id:relayRequest.model,name:'Flash Lite',context:{contextWindow:32768},inputModalities:['text'],defaultMaxTokens:1024}
let catalogRows=[relayModel],catalogBroken=false
const relayClient={
 async policy(){return {models:[relayAttempt.model],maxOutputTokens:128,maxConcurrentTurns:1}},
 async reserve(a){assert.equal(a.fitOutput,true);return {ok:true,reserved:a.inputTokens+a.maxOutputTokens,reservationId:a.attemptId,maxOutputTokens:a.maxOutputTokens}},
 async settle(){settled++},
 relay:{async catalog(){catalogCalls++;if(catalogBroken)throw Error('offline');return catalogRows},async *stream(a,id,options){dispatches++;assert.match(id,/^[a-f0-9]{64}$/);assert.deepEqual(relayPayload(a,id,options),{...body,reservationId:id});yield {type:'finish',reason:{kind:'stop'}}}}
}
try{
 process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT='true'
 const registry=installPublicExecution(relayCtx,()=>identity,relayClient)
 assert.deepEqual(registered,[])
 await Promise.all([registry.refresh(),registry.refresh()]);assert.equal(catalogCalls,1)
 assert.deepEqual(await adapter.listModels('sensenova'),[relayModel])
 assert.deepEqual((await adapter.prepareCall('sensenova',relayModel.id)).model,relayModel)
 await assert.rejects(adapter.resolveModel('sensenova','not-approved'))
 await assert.rejects(adapter.stream().next(),/RELAY_REQUIRED/)
 const chunks=[]
 for await(const c of relayHook(relayRequest,()=>{throw Error('direct provider fallback')}))chunks.push(c)
 assert.deepEqual(chunks,[{type:'finish',reason:{kind:'stop'}}])
 assert.equal(dispatches,1);assert.equal(settled,0)
 const oldReserve=relayClient.reserve,oldStream=relayClient.relay.stream
 relayClient.reserve=async a=>({ok:true,reserved:a.inputTokens+64,reservationId:a.attemptId,maxOutputTokens:64})
 relayClient.relay.stream=async function*(a,id,options){assert.equal(a.maxOutputTokens,64);assert.equal(options.maxTokens,64);assert.equal(relayPayload(a,id,options).maxTokens,64);yield {type:'finish',reason:{kind:'max-tokens'}}}
 for await(const c of relayHook(relayRequest,()=>{throw Error('fallback')})){assert.equal(c.reason?.kind,'max-tokens')}
 relayClient.reserve=oldReserve;relayClient.relay.stream=oldStream
 const custom={...relayModel,provider:'custom',id:'vendor/model-v2',name:'Custom'}
 catalogRows=[relayModel,custom];await registry.refresh()
 assert.deepEqual(registered,['custom','sensenova']);assert.equal(replacements,1)
 assert.deepEqual(await adapter.listModels('custom'),[custom])
 assert.equal((await adapter.prepareCall('custom',custom.id)).model.id,custom.id)
 await registry.refresh();assert.equal(replacements,1)
 const denied={...relayRequest,provider:'custom',model:custom.id}
 await assert.rejects(relayHook(denied,()=>{throw Error('fallback')}).next(),/POLICY_DENIED/)
 catalogRows=[custom];await registry.refresh();assert.deepEqual(registered,['custom'])
 await assert.rejects(adapter.resolveModel('sensenova',relayModel.id),/MODEL_DENIED/)
 catalogBroken=true;await assert.rejects(registry.refresh(),/offline/);assert.deepEqual(registered,[])
 await assert.rejects(adapter.resolveModel('custom',custom.id),/MODEL_DENIED/)
 catalogBroken=false;await registry.refresh();assert.deepEqual(registered,['custom'])
 assert.equal(sanitizeRelayCatalog([{...custom,defaultMaxTokens:8192}])[0].defaultMaxTokens,8192)
 assert.throws(()=>sanitizeRelayCatalog([custom,custom]),/CATALOG_INVALID/)
 assert.deepEqual(sanitizeRelayCatalog([{...custom,id:'https://bad'}]),[])
 assert.equal(sanitizeRelayCatalog([{...custom,apiKey:'never-forward'}])[0].apiKey,undefined)
 release();assert.equal(disposed,1);await assert.rejects(registry.refresh(),/CLOSED/)
 console.log('Native relay metadata and dispatch: quota ticket, no direct fallback, no public settlement PASS (mock Host)')
}finally{
 if(old===undefined)delete process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT
 else process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT=old
}
