import test from 'node:test'
import assert from 'node:assert/strict'
import {markAgentLoopRequest,isAgentLoopRequest} from '../../packages/llm/llm/src/call-config.ts'
import {projectTrustedNativeAgentRequest,createTrustedNativeAgentStream} from './public-agent-projection.mjs'
const tools=[{name:'write',description:'Write project file',parameters:{type:'object'}}]
const run={scope:{sessionId:'session_a'},profile:{provider:'qa',model:'model',maxOutputTokens:128,tools}}
const freeze=x=>{if(x&&typeof x==='object'&&!(x instanceof AbortSignal)){Object.values(x).forEach(freeze);Object.freeze(x)}return x}
const options=()=>({provider:'qa',model:'model',maxTokens:128,sessionId:'session_a',signal:new AbortController().signal,
 tools:structuredClone(tools),toolHistory:{tools:structuredClone(tools),updates:[]},messages:[
 {id:'m1',role:'user',source:{kind:'user'},content:[{type:'text',text:'Create a file'}]},
 {id:'m2',role:'assistant',source:{kind:'model',provider:'qa',model:'model'},content:[{type:'tool-call',id:'call1',name:'write',arguments:'{}'}]},
 {id:'m3',role:'tool',source:{kind:'tool',callId:'call1'},toolCallId:'call1',isError:false,content:[{type:'text',text:'Created'}]}
 ]})
const marked=x=>markAgentLoopRequest(freeze(x))
test('actual Native WeakSet marker and exact session bind canonical tool result',()=>{
 const o=marked(options())
 const v=projectTrustedNativeAgentRequest(o,run,isAgentLoopRequest)
 assert.deepEqual(v.messages[2],{role:'tool',toolCallId:'call1',isError:false,content:[{type:'text',text:'Created'}]})
 assert.equal(v.messages[0].id,undefined);assert.equal(v.sessionId,undefined);assert.equal(v.tools,undefined)
 assert.throws(()=>projectTrustedNativeAgentRequest({...o},run,isAgentLoopRequest),/DENIED/)
 assert.throws(()=>projectTrustedNativeAgentRequest(o,{...run,scope:{sessionId:'session_b'}},isAgentLoopRequest),/DENIED/)
})
test('deny changed tools, model, dynamic history, replay, unsupported control and foreign tool result',()=>{
 for(const change of [
  o=>o.tools[0].description='wrong',
  o=>o.toolHistory.updates.push({messageId:'m4',additions:[]}),
  o=>o.messages[1].source.replayState={opaque:true},
  o=>o.messages[1].source.model='other',
  o=>o.messages[2].source.callId='foreign',
  o=>o.messages.pop(),
  o=>o.temperature=0.5,
  o=>o.messages[0].content.push({type:'image'}),
  o=>o.messages[1].content.push({...o.messages[1].content[0]})
 ]){const o=options();change(o);assert.throws(()=>projectTrustedNativeAgentRequest(marked(o),run,isAgentLoopRequest),/DENIED/)}
})
test('trusted stream checks original request and resolved run before dispatch, no fallback',async()=>{
 let resolved=0,dispatched=0
 const stream=createTrustedNativeAgentStream({isAgentLoopRequest,async resolveRun(id){resolved++;assert.equal(id,'session_a');return run},async *dispatch(r,b){dispatched++;assert.equal(r,run);assert.equal(b.messages[2].toolCallId,'call1');yield {type:'finish',reason:{kind:'stop'}}}})
 await assert.rejects(stream(options()).next(),/DENIED/)
 assert.equal(resolved,0)
 const o=options();o.messages[2].source.callId='forged'
 await assert.rejects(stream(marked(o)).next(),/DENIED/)
 assert.equal(dispatched,0)
 assert.deepEqual((await stream(marked(options())).next()).value,{type:'finish',reason:{kind:'stop'}})
 assert.equal(dispatched,1)
})


import {createNativeToolGate} from './public-agent-projection.mjs'
function gateFixture(maxToolCalls=3){
 const ctl=new AbortController()
 const actual={...run,signal:ctl.signal,maxToolCalls}
 const agent={session:{id:'session_a'}}
 const def={...tools[0],async execute(){}}
 const step={agent,declares:d=>d===def}
 let authorized=true
 const gate=createNativeToolGate({run:actual,agent,definitions:[def],authorize:async()=>authorized})
 const o=marked(options())
 const call=(id='new_call')=>({callId:id,rootCallId:id,name:'write',arguments:{x:1},agent,definition:def,toolStep:step,signal:new AbortController().signal})
 const batch=(id='new_call')=>[{id,name:'write',args:{x:1}}]
 return {ctl,actual,agent,def,step,gate,o,call,batch,revoke:()=>{authorized=false}}
}
test('execution permission is bound to exact native agent, definition, step, arguments and single consumption',async()=>{
 const f=gateFixture()
 assert.ok(f.gate.guard(f.call()))
 f.gate.publish(f.actual,f.o,f.batch())
 for(const mutate of [
  x=>x.agent={session:{id:'session_a'}},
  x=>x.definition={...f.def},
  x=>x.arguments={x:2},
  x=>x.rootCallId='foreign',
  x=>x.parent={},
  x=>x.toolStep={agent:f.agent,declares:()=>false}
 ]){const x=f.call();mutate(x);assert.ok(f.gate.guard(x))}
 const x=f.call();assert.equal(f.gate.guard(x),undefined)
 let invoked=0
 const first=f.gate.execute(x,async()=>{invoked++;return 'result'})
 await assert.rejects(f.gate.execute(f.call(),async()=>{invoked++}),/DENIED/)
 assert.equal(await first,'result');assert.equal(invoked,1)
 assert.throws(()=>f.gate.publish(f.actual,f.o,f.batch()),/DENIED/)
})
test('revocation and call caps deny execution without invoking tool body',async()=>{
 const f=gateFixture(1)
 f.gate.publish(f.actual,f.o,f.batch())
 f.revoke()
 await assert.rejects(f.gate.execute(f.call(),async()=>assert.fail('revoked body ran')),/DENIED/)
 assert.throws(()=>f.gate.publish(f.actual,f.o,f.batch('another')),/DENIED/)
 f.ctl.abort();assert.ok(f.gate.guard(f.call()))
})
test('trusted provider stream publishes tool batch only after clean EOF, no permission on failed or unconfigured stream',async()=>{
 const f=gateFixture()
 const frame={type:'block-end',index:0,block:{type:'tool-call',id:'new_call',name:'write',arguments:'{"x":1}'}}
 const finish={type:'finish',reason:{kind:'tool-calls'}}
 const transport=fail=>async function*(){yield frame;yield finish;if(fail)throw Error('transport failed')}
 const make=(fail,gate=f.gate)=>createTrustedNativeAgentStream({isAgentLoopRequest,resolveRun:async()=>f.actual,dispatch:transport(fail),toolGate:gate})
 await assert.rejects(make(true)(f.o).next(),/transport failed/)
 assert.ok(f.gate.guard(f.call()))
 const noGate=createTrustedNativeAgentStream({isAgentLoopRequest,resolveRun:async()=>f.actual,dispatch:transport(false)})
 await assert.rejects(noGate(f.o).next(),/DENIED/)
 assert.ok(f.gate.guard(f.call()))
 const chunks=[]
 for await(const c of make(false)(f.o))chunks.push(c)
 assert.deepEqual(chunks,[frame,finish])
 assert.equal(f.gate.guard(f.call()),undefined)
})

test('preserves trusted runtime reminder separately from ordinary signed user text',()=>{
 const o=options();o.messages.splice(1,0,{id:'context',role:'user',source:{kind:'runtime-context',form:'snapshot',sections:[{name:'working-directory:current',text:'Current directory /data/workspace'}]},content:[{type:'text',text:'<system-reminder>Current directory /data/workspace</system-reminder>'}]});
 const body=projectTrustedNativeAgentRequest(marked(o),run,isAgentLoopRequest);
 assert.equal(body.messages[0].runtimeContext,undefined);assert.equal(body.messages[1].runtimeContext,true);
 for(const mutate of [o=>o.messages[1].source.kind='unknown',o=>o.messages[1].source.sections=[{name:4,text:'bad'}],o=>o.messages[0].source={kind:'runtime-context',form:'snapshot',sections:[]},o=>o.messages[1].source.extra=true]){
  const x=options();x.messages.splice(1,0,structuredClone(o.messages[1]));mutate(x);assert.throws(()=>projectTrustedNativeAgentRequest(marked(x),run,isAgentLoopRequest),/DENIED/)
 }
})

 test('private resumed sessions retain historical model provenance and native switch notice without changing the dispatch route',()=>{
 const o=options();o.messages[1].source.model='previous';o.messages.push({id:'m4',role:'user',source:{kind:'user'},content:[{type:'text',text:'Continue'}]},{id:'m5',role:'user',source:{kind:'model-selection',form:'notice',summary:'previous → model'},content:[{type:'text',text:'[model changed]'}]});
 const enabled={...run,allowHistoricalModelRoutes:true};const v=projectTrustedNativeAgentRequest(marked(o),enabled,isAgentLoopRequest);
 assert.equal(v.model,'model');assert.deepEqual(v.messages[1].modelSource,{provider:'qa',model:'previous'});assert.equal(v.messages.at(-1).runtimeContext,true);
 assert.throws(()=>projectTrustedNativeAgentRequest(marked(o),run,isAgentLoopRequest),/DENIED/);
 const bad=options();bad.messages[1].source.model='previous';assert.throws(()=>projectTrustedNativeAgentRequest(marked(bad),enabled,isAgentLoopRequest),/DENIED/);
 })

test('native skill catalog is distinct from an ordinary prompt and requires the pinned skill tool',()=>{
 const o=options()
 o.messages.unshift({id:'skills',role:'user',source:{kind:'skill-catalog',form:'catalog',entries:[{name:'office',description:'Document authoring'}]},content:[{type:'text',text:'Available skills: office'}]})
 const skill={name:'skill',description:'Load a skill',parameters:{type:'object'}}
 const profile={...run.profile,tools:[...run.profile.tools,skill]}
 const noTool=structuredClone(o)
 assert.throws(()=>projectTrustedNativeAgentRequest(marked(noTool),run,isAgentLoopRequest),/DENIED/)
 o.tools=profile.tools
 o.toolHistory.tools=profile.tools
 const wrong=structuredClone(o)
 wrong.messages[0].source.entries[0].name='../office'
 assert.throws(()=>projectTrustedNativeAgentRequest(marked(wrong),{...run,profile},isAgentLoopRequest),/DENIED/)
 const result=projectTrustedNativeAgentRequest(marked(o),{...run,profile},isAgentLoopRequest)
 assert.equal(result.messages[0].runtimeContext,'skill-catalog')
 assert.equal(result.messages[1].runtimeContext,undefined)
})

test('explicit native skill invocation stays bounded and cannot replace the user prompt',()=>{
 const o=options()
 const enabled={...run,profile:{...run.profile,tools:[...run.profile.tools,{name:'skill',description:'Load',parameters:{type:'object'}}]}}
 o.tools=enabled.profile.tools
 o.toolHistory.tools=enabled.profile.tools
 const skill={id:'skill-load',role:'user',source:{kind:'skill-invocation',name:'office',form:'instructions'},content:[{type:'text',text:'Skill instructions'}]}
 o.messages.splice(1,0,skill)
 assert.equal(projectTrustedNativeAgentRequest(marked(o),enabled,isAgentLoopRequest).messages[1].runtimeContext,'skill-invocation')
 const prefix=options()
 prefix.tools=enabled.profile.tools
 prefix.toolHistory.tools=enabled.profile.tools
 prefix.messages.unshift(structuredClone(skill))
 assert.throws(()=>projectTrustedNativeAgentRequest(marked(prefix),enabled,isAgentLoopRequest),/DENIED/)
})

test('native prompt receipt remains in the event log without relaying it to the model',()=>{
 const o=options()
 o.messages[0].source.rpcId='59de9bb2-a3e8-4b66-9c04-a47066f7c4e8'
 assert.deepEqual(projectTrustedNativeAgentRequest(marked(o),run,isAgentLoopRequest).messages[0],{
  role:'user',content:[{type:'text',text:'Create a file'}],
 })
 const invalid=options()
 invalid.messages[0].source.rpcId='invalid'
 assert.throws(()=>projectTrustedNativeAgentRequest(marked(invalid),run,isAgentLoopRequest),/DENIED/)
})
