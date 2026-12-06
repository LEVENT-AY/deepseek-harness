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
