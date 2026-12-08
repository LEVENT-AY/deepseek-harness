/** Real Native helper + upstream providers over stdio-only Docker transport.
 * A read-only checkout is mounted ONLY for this disposable CI source fixture;
 * production requires a packaged immutable helper image, not this mount. */
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPrivateNativeHistory, executePrivateNativeHost } from '../../../../integrations/aya-sso/private-agent-host.mts'
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, it, expect } from 'vitest'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import { ShellEnvRegistry } from '@deepseek-ai/dsh-shell-env'
import { MockAdapter,textResponse,toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { createNativeAgentRunRouter } from '../../../../integrations/aya-sso/public-agent-projection.mjs'
import { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import { SshFileSystem } from '@deepseek-ai/dsh-fs-ssh'
import { SshSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-ssh'
import { createAyaAttachedConnection } from '../src/aya-attached-connection.ts'
const source = process.cwd()
const helper = 'packages/ssh/ssh/src/helper-entry.ts'
const bridge = 'packages/ssh/ssh/src/aya-stream-bridge.mjs'
const root = '/data/workspace'
const image = process.env.AYA_WORLD_QA_IMAGE ?? 'node:24-bookworm'
const docker = (...args: string[]) => execFileSync('docker', args, {encoding:'utf8',timeout:60_000}).trim()
function channel(args: string[]) {
  const child = spawn('docker', args, {stdio:['pipe','pipe','pipe']})
  child.stderr.on('data', data => { if (process.env.AYA_WORLD_QA_DEBUG === '1') process.stderr.write(data) })
  child.on('error', () => child.stdout.destroy())
  return {stdout:child.stdout,stdin:child.stdin,close:()=>{child.stdin.destroy();child.stdout.destroy();child.kill()}}
}
async function world(label: string, previousVolume?:string) {
  const name = 'aya-world-qa-' + randomUUID()
  const volume = previousVolume ?? name + '-data'
  const ctx = new Context()
  const ctl = new AbortController()
  let connection: ReturnType<typeof createAyaAttachedConnection> | undefined
  const cleanup = async (keepVolume=false) => {
    try { await ctx.fiber.dispose() } finally {
      try { await connection?.dispose() } finally {
        ctl.abort()
        docker('rm','-f',name)
        if(!keepVolume)docker('volume','rm',volume)
      }
    }
  }
  if(!previousVolume)docker('volume','create',volume)
  try {
    // Only the disposable fixture volume; prepare non-root ownership.
    if(!previousVolume)docker('run','--rm','--network','none','-v',volume+':'+root,image,'chown','1000:1000',root)
    docker('create','--name',name,'--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
      '--memory','768m','--memory-swap','768m','--pids-limit','128','--user','1000:1000',
      '--tmpfs','/tmp:rw,nosuid,nodev,size=128m,mode=1777','--tmpfs','/data:rw,nosuid,nodev,size=128m,mode=1777',
      '--mount','type=volume,source='+volume+',target='+root+',volume-nocopy',
      '--mount','type=bind,source='+source+',target=/opt/aya-native,readonly',
      '--workdir',root,'--env','HOME=/data','--interactive',image,
      'node','/opt/aya-native/node_modules/tsx/dist/cli.mjs','--tsconfig','/opt/aya-native/tsconfig.base.json','/opt/aya-native/'+helper)
    const transport={admin:channel(['start','-ai',name]),openStream:(path:string)=>channel(['exec','-i',name,'node','/opt/aya-native/'+bridge,path]),helperHash:createHash('sha256').update(readFileSync(resolve(source,helper))).digest('hex'),signal:ctl.signal}
    if(label==='durable')return {transport,volume,name,cleanup}
    connection = createAyaAttachedConnection(transport)
    await connection.ready
    ctx.provide('ssh',connection as never)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(SandboxPolicyService,{mode:'workspace-write',workspaceRoot:root})
    await ctx.plugin(SshFileSystem)
    await ctx.plugin(SshSubprocessRuntime)
    await ctx.plugin(WorkingDirectory,{defaultDirectory:root})
    await ctx.plugin(LocalBashExecutor,{cwd:root,timeoutMs:10000,maxTimeoutMs:10000,maxOutputBytes:8192,maxSpillBytes:65536})
    await ctx.plugin(ShellEnvRegistry,{dshHome:'/data/dsh'})
    await ctx.plugin(ToolFs,{read:true,write:true,edit:false,applyPatch:false,readImage:false})
    await ctx.plugin(ToolBash,{enableRunInBackground:false,promoteOnTimeout:false})
    await ctx.plugin(AgentLoop,{agents:[]})
    const target=await ctx.fs.resolve(root+'/index.html')
    await ctx.fs.writeText(target,'<h1>'+label+'</h1>',{kind:'createIfAbsent'})
    return {ctx,connection,target,name,cleanup,transport,volume}
  } catch(error) { await cleanup(); throw error }
}
describe('AYA Native execution world over network-none Docker',()=>{
  it('uses real upstream file and process providers, with independent worlds and authenticated streams',async()=>{
    let a: Awaited<ReturnType<typeof world>> | undefined
    let b: Awaited<ReturnType<typeof world>> | undefined
    try {
      a=await world('A');b=await world('B')
      if(!a.ctx||!b.ctx)throw Error('missing source world')
      const run=async(w:NonNullable<typeof a>,label:string)=>{
        if(!w.ctx||!w.connection||!w.target)throw Error('missing source world')
        const executable=await w.ctx.subprocess.resolveExecutable('node')
        const handle=w.ctx.subprocess.spawn({argv:[executable,'-e','const f=require("node:fs");const os=require("node:os");process.stdout.write(JSON.stringify({html:f.readFileSync("index.html","utf8"),network:Object.keys(os.networkInterfaces()),uid:process.getuid(),docker:f.existsSync("/var/run/docker.sock")}))'],cwd:root,
          stdio:{stdin:'ignore',stdout:{maxBytes:4096},stderr:{maxBytes:4096}},graceMs:500})
        expect(await handle.done).toMatchObject({exitCode:0})
        expect(await handle.waitForExit()).toBe(true)
        expect(JSON.parse(handle.collected.stdout!.readFrom(0).text)).toEqual({html:'<h1>'+label+'</h1>',network:['lo'],uid:1000,docker:false})
        expect(await w.ctx.fs.readText(w.target)).toBe('<h1>'+label+'</h1>')
        await expect(w.connection.connectStream({path:'/tmp/other/forged',capability:'0'.repeat(64)})).rejects.toThrow('DENIED')
      }
      await Promise.all([run(a,'A'),run(b,'B')])
      const native=async(w:NonNullable<typeof a>,label:string)=>{
        const {ctx}=w
        if(!ctx)throw Error('missing source world')
        const adapter=new MockAdapter([],undefined,512)
        ctx.effect(()=>ctx.llm.registerAdapter(['mock'],adapter))
        const agent=await ctx.agentLoop.create(brandString<SessionId>('aya-world-'+label),{provider:'mock',model:'mock'},{cwd:root})
        const definitions=[...ctx.tools.getAll(agent)].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
        expect(definitions.map(d=>d.name).sort()).toEqual(['bash','read','write'])
        const router=createNativeAgentRunRouter({isAgentLoopRequest,maxRuns:1})
        ctx.tools.guard(exec=>router.guard(exec))
        ctx.on('tools/execute',(exec,next)=>router.execute(exec,next))
        let streamFailure:unknown
        ctx.on('llm/stream',async function*(request){try{yield* router.stream(request)}catch(error){streamFailure=error;console.error('AYA_WORLD_SYNTHETIC_REQUEST',JSON.stringify({keys:Object.keys(request),tools:request.tools,history:request.toolHistory,roles:request.messages.map(m=>({role:m.role,source:m.source,types:m.content.map(b=>b.type)}))}));throw error}})
        const ctl=new AbortController()
        let calls=0
        const handle=router.register({
          run:{scope:{sessionId:agent.session.id},profile:{provider:'mock',model:'mock',maxOutputTokens:512,tools:definitions.map(d=>({name:d.name,description:d.description,parameters:d.parameters}))},signal:ctl.signal,maxToolCalls:3},
          agent,definitions,authorize:async()=>true,
          async *dispatch(_run:unknown,body:any){
            calls++
            if(calls===1){expect(body.messages.filter((m:any)=>m.role==='user'&&!m.runtimeContext).at(-1)?.content).toEqual([{type:'text',text:'Create and run app '+label}]);expect(body.messages.some((m:any)=>m.runtimeContext===true)).toBe(true);yield* toolCallResponse('write-1','write',{file_path:root+'/app.js',content:'console.log("APP_'+label+'")'})}
            else {
              const result=body.messages.at(-1)
              expect(result.role).toBe('tool');expect(result.isError).toBe(false)
              if(calls===2){expect(result.toolCallId).toBe('write-1');yield* toolCallResponse('run-1','bash',{description:'Run isolated application',command:'node app.js'})}
              else if(calls===3){expect(JSON.stringify(result.content)).toContain('APP_'+label);yield* toolCallResponse('read-1','read',{file_path:root+'/app.js'})}
              else {expect(JSON.stringify(result.content)).toContain('APP_'+label);yield* textResponse('Finished '+label)}
            }
          }
        })
        try{
          agent.followup(createUserMessage({content:[{type:'text',text:'Create and run app '+label}],source:{kind:'user'}}))
          await agent.whenIdle()
          if(streamFailure)throw streamFailure
          expect(calls).toBe(4)
          expect(adapter.requests).toEqual([])
          expect(agent.session.deriveMessages().at(-1)?.content).toEqual([{type:'text',text:'Finished '+label}])
          expect(await ctx.fs.readText(await ctx.fs.resolve(root+'/app.js'))).toBe('console.log("APP_'+label+'")')
        }finally{await handle.close();ctl.abort()}
      }
      await Promise.all([native(a,'A'),native(b,'B')])
    }finally{await Promise.allSettled([a?.cleanup(),b?.cleanup()]).then(results=>{for(const r of results)if(r.status==='rejected')throw r.reason})}
  },120_000)
})

describe('AYA durable private Native Host over replacement Docker workers',()=>{
 it('resumes the same native JSONL session after Host and worker teardown',async()=>{
  const stateRoot=await mkdtemp(join(tmpdir(),'aya-host-state-'))
  let seed:Awaited<ReturnType<typeof world>>|undefined,first:Awaited<ReturnType<typeof world>>|undefined,second:Awaited<ReturnType<typeof world>>|undefined
  let retainedVolume:string|undefined
  try{
   // Derive the trusted profile from the same installed Native definitions.
   seed=await world('schema')
   const ctx=seed.ctx!
   const profile={provider:'mock',model:'mock',contextWindow:32768,maxOutputTokens:512,tools:[...ctx.tools.getAll()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(d=>({name:d.name,description:d.description,parameters:d.parameters}))}
   await seed.cleanup();seed=undefined
   const scope={projectId:'project_durable',workspaceId:'workspace_durable',sessionId:'session_durable'}
   const base={stateRoot,storageKey:'a'.repeat(64),scope,profile,authorize:async()=>true,maxToolCalls:3}
   first=await world('durable')
   let calls=0
   const initial=await executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),...base,...first.transport,prompt:'Create durable file',async *dispatch(body:any){
    calls++
    if(calls===1)yield* toolCallResponse('durable-write','write',{file_path:root+'/persist.txt',content:'DURABLE_NATIVE_DATA'})
    else {expect(body.messages.at(-1).isError).toBe(false);yield* textResponse('First turn complete')}
   }})
   expect(calls).toBe(2)
   expect(initial).toEqual({finalText:'First turn complete'})
   retainedVolume=first.volume
   await first.cleanup(true);first=undefined
   second=await world('durable',retainedVolume)
   calls=0
   const resumed=await executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),...base,...second.transport,prompt:'Read my durable file',async *dispatch(body:any){
    calls++
    expect(body.messages.some((m:any)=>m.role==='assistant'&&m.content.some((b:any)=>b.text==='First turn complete'))).toBe(true)
    expect(body.messages.filter((m:any)=>m.role==='user'&&!m.runtimeContext).map((m:any)=>m.content[0].text)).toEqual(['Create durable file','Read my durable file'])
    if(calls===1)yield* toolCallResponse('durable-read','read',{file_path:root+'/persist.txt'})
    else {expect(body.messages.at(-1).isError).toBe(false);expect(JSON.stringify(body.messages.at(-1).content)).toContain('DURABLE_NATIVE_DATA');yield* textResponse('Second turn complete')}
   }})
   expect(calls).toBe(2)
   expect(resumed).toEqual({finalText:'Second turn complete'})
   const read={stateRoot,storageKey:base.storageKey,scope,signal:new AbortController().signal,authorize:async()=>true}
   expect(await readPrivateNativeHistory(read)).toEqual([{role:'user',text:'Create durable file'},{role:'assistant',text:'First turn complete'},{role:'user',text:'Read my durable file'},{role:'assistant',text:'Second turn complete'}])
   expect(await readPrivateNativeHistory({...read,storageKey:'d'.repeat(64)})).toEqual([])
   await expect(readPrivateNativeHistory({...read,authorize:async()=>false})).rejects.toThrow('DENIED')
   // A different approved profile must continue the same canonical history,
   // not create a parallel transcript or silently use the previous model.
   await second.cleanup(true);second=undefined
   second=await world('durable',retainedVolume)
   const switchedProfile={...profile,model:'mock-alternate'}
   calls=0
   const switched=await executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),...base,profile:switchedProfile,...second.transport,prompt:'Continue with the alternate model',async *dispatch(body:any){
    calls++
    expect(body.provider).toBe(switchedProfile.provider)
    expect(body.model).toBe(switchedProfile.model)
    expect(body.messages.filter((m:any)=>m.role==='user'&&!m.runtimeContext).map((m:any)=>m.content[0].text)).toEqual(['Create durable file','Read my durable file','Continue with the alternate model'])
    expect(body.messages.some((m:any)=>m.role==='assistant'&&m.content.some((b:any)=>b.text==='Second turn complete'))).toBe(true)
    yield* textResponse('Alternate model complete')
   }})
   expect(calls).toBe(1)
   expect(switched).toEqual({finalText:'Alternate model complete'})
   expect(await readPrivateNativeHistory(read)).toEqual([{role:'user',text:'Create durable file'},{role:'assistant',text:'First turn complete'},{role:'user',text:'Read my durable file'},{role:'assistant',text:'Second turn complete'},{role:'user',text:'Continue with the alternate model'},{role:'assistant',text:'Alternate model complete'}])
   console.log('AYA_NATIVE_CANONICAL_MODEL_SWITCH=PASS')
   await second.cleanup();second=undefined;retainedVolume=undefined
  }finally{
   try{await Promise.all([seed?.cleanup(),first?.cleanup(),second?.cleanup()])}finally{
    if(retainedVolume&&!second)docker('volume','rm',retainedVolume)
    await rm(stateRoot,{recursive:true,force:true})
   }
  }
 },120_000)
})

describe('AYA isolated Office generation and readback',()=>{
 it('runs maintained PDF, Word, Excel and text libraries through Native write/bash tools',async()=>{
  const stateRoot=await mkdtemp(join(tmpdir(),'aya-office-state-'))
  let seed:Awaited<ReturnType<typeof world>>|undefined,worker:Awaited<ReturnType<typeof world>>|undefined
  try{
   seed=await world('office-schema')
   const profile={provider:'mock',model:'mock',contextWindow:32768,maxOutputTokens:512,tools:[...seed.ctx!.tools.getAll()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(d=>({name:d.name,description:d.description,parameters:d.parameters}))}
   await seed.cleanup();seed=undefined
   worker=await world('durable')
   const script=readFileSync(resolve(source,'integrations/aya-sso/office-worker-qa.py'),'utf8')
   let calls=0
   const generated=await executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),stateRoot,storageKey:'b'.repeat(64),scope:{projectId:'office_project',workspaceId:'office_workspace',sessionId:'office_session'},profile,authorize:async()=>true,maxToolCalls:3,...worker.transport,prompt:'Create and verify sample Word Excel PDF and text reports',async *dispatch(body:any){
    calls++
    if(calls===1)yield* toolCallResponse('office-write','write',{file_path:root+'/office_qa.py',content:script})
    else if(calls===2){expect(body.messages.at(-1).isError).toBe(false);yield* toolCallResponse('office-run','bash',{description:'Generate and read four Office fixtures',command:'python3 office_qa.py'})}
    else {expect(body.messages.at(-1).isError).toBe(false);expect(JSON.stringify(body.messages.at(-1).content)).toContain('AYA_OFFICE_ROUNDTRIP');yield* textResponse('Office fixtures verified')}
   }})
   expect(calls).toBe(3)
   expect(generated).toEqual({finalText:'Office fixtures verified'})
   await worker.cleanup();worker=undefined
   console.log('AYA_NATIVE_ISOLATED_OFFICE_ROUNDTRIP=PASS')
  }finally{try{await Promise.all([seed?.cleanup(),worker?.cleanup()])}finally{await rm(stateRoot,{recursive:true,force:true})}}
 },120_000)
})

describe('AYA model-free native context compaction',()=>{
 it('prunes large tool output under pressure without losing user history or tool identity',async()=>{
  const stateRoot=await mkdtemp(join(tmpdir(),'aya-prune-state-'))
  let seed:Awaited<ReturnType<typeof world>>|undefined,worker:Awaited<ReturnType<typeof world>>|undefined
  try{
   seed=await world('prune-schema')
   const profile={provider:'mock',model:'mock',contextWindow:10000,maxOutputTokens:512,tools:[...seed.ctx!.tools.getAll()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(d=>({name:d.name,description:d.description,parameters:d.parameters}))}
   await seed.cleanup();seed=undefined
   worker=await world('durable')
   let calls=0
   const scope={projectId:'prune_project',workspaceId:'prune_workspace',sessionId:'prune_session'}
   const result=await executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),stateRoot,storageKey:'f'.repeat(64),scope,profile,authorize:async()=>true,maxToolCalls:2,...worker.transport,prompt:'Keep my original prompt',async *dispatch(body:any){
    calls++
    if(calls===1)yield* toolCallResponse('prune-output','bash',{description:'Generate long diagnostic output',command:'python3 -c \'print("HEAD"+"A"*7000+"TAIL")\''})
    else {
     const tool=body.messages.find((m:any)=>m.role==='tool'&&m.toolCallId==='prune-output')
     const output=JSON.stringify(tool.content)
     expect(tool.isError).toBe(false)
     expect(output).toContain('tool result middle pruned')
     expect(output).toContain('HEAD')
     expect(output).toContain('TAIL')
     expect(output.length).toBeLessThan(5000)
     expect(body.messages.some((m:any)=>m.role==='user'&&!m.runtimeContext&&m.content[0].text==='Keep my original prompt')).toBe(true)
     yield* textResponse('Context reduced')
    }
   }})
   expect(calls).toBe(2)
   expect(result).toEqual({finalText:'Context reduced'})
   expect(await readPrivateNativeHistory({stateRoot,storageKey:'f'.repeat(64),scope,signal:new AbortController().signal,authorize:async()=>true})).toEqual([{role:'user',text:'Keep my original prompt'},{role:'assistant',text:'Context reduced'}])
   console.log('AYA_NATIVE_MODEL_FREE_COMPACTION=PASS')
  }finally{try{await Promise.all([seed?.cleanup(),worker?.cleanup()])}finally{await rm(stateRoot,{recursive:true,force:true})}}
 },120_000)
})

describe('AYA trusted package gateway tool staging',()=>{
 it('uses the pinned native tool and writes exact downloaded bytes only to the project',async()=>{
  const stateRoot=await mkdtemp(join(tmpdir(),'aya-package-state-'))
  let seed:Awaited<ReturnType<typeof world>>|undefined,worker:Awaited<ReturnType<typeof world>>|undefined
  try{
   seed=await world('package-schema')
   const tools=[...seed.ctx!.tools.getAll()].map(d=>({name:d.name,description:d.description,parameters:d.parameters}))
   tools.push({
    name:'download_package',
    description:'Download a version-pinned public npm archive or PyPI wheel into the isolated project using the authorized metered registry gateway. Install locally without network access.',
    parameters:{type:'object',properties:{
     registry:{type:'string',enum:['npm','pypi'],description:'Public package registry.'},
     name:{type:'string',description:'Exact package name.'},
     version:{type:'string',description:'Exact published version, not a range or tag.'},
     filename:{type:'string',description:'Optional exact PyPI wheel filename; omit for a universal wheel.'},
    },required:['registry','name','version']}
   })
   tools.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
   const profile={provider:'mock',model:'mock',contextWindow:32768,maxOutputTokens:512,packageDownload:true,tools}
   await seed.cleanup();seed=undefined
   worker=await world('durable')
   const bytes=Buffer.from('AYA_PACKAGE_GATEWAY_FIXTURE')
   const digest=createHash('sha256').update(bytes).digest('hex')
   let calls=0,downloads=0
   const result=await executePrivateNativeHost({stateRoot,storageKey:'d'.repeat(64),scope:{projectId:'package_project',workspaceId:'package_workspace',sessionId:'package_session'},profile,runId:randomUUID(),authorize:async()=>true,maxToolCalls:3,...worker.transport,prompt:'Download the exact package',async downloadPackage(args:any,callId:string,signal:AbortSignal){
    signal.throwIfAborted();downloads++
    expect(args).toEqual({registry:'npm',name:'fixture',version:'1.0.0'})
    expect(callId).toBe('package-fetch')
    return {filename:'fixture-1.0.0.tgz',bytes,digest}
   },async *dispatch(body:any){
    calls++
    if(calls===1)yield* toolCallResponse('package-fetch','download_package',{registry:'npm',name:'fixture',version:'1.0.0'})
    else if(calls===2){
     expect(body.messages.at(-1).isError).toBe(false)
     const raw=body.messages.at(-1).content[0].text
     const receipt=JSON.parse(raw)
     expect(receipt.sha256).toBe(digest)
     expect(receipt.bytes).toBe(bytes.length)
     expect(receipt.path).toMatch(/^\/data\/workspace\/aya-package-[a-f0-9]{32}\/fixture-1\.0\.0\.tgz$/)
     yield* toolCallResponse('package-verify','bash',{description:'Verify staged archive integrity',command:'sha256sum '+receipt.path})
    }else{
     expect(body.messages.at(-1).isError).toBe(false)
     expect(JSON.stringify(body.messages.at(-1).content)).toContain(digest)
     yield* textResponse('Package staged')
    }
   }})
   expect(calls).toBe(3);expect(downloads).toBe(1)
   expect(result).toEqual({finalText:'Package staged'})
   console.log('AYA_NATIVE_PACKAGE_STAGE=PASS')
  }finally{try{await Promise.all([seed?.cleanup(),worker?.cleanup()])}finally{await rm(stateRoot,{recursive:true,force:true})}}
 },120_000)
})

describe('AYA verified isolated attachment staging',()=>{
 it('copies exact input bytes through the Native filesystem before running tools and rejects a mismatched digest',async()=>{
  const stateRoot=await mkdtemp(join(tmpdir(),'aya-input-state-'))
  let seed:Awaited<ReturnType<typeof world>>|undefined,worker:Awaited<ReturnType<typeof world>>|undefined
  try{
   seed=await world('input-schema')
   const profile={provider:'mock',model:'mock',contextWindow:32768,maxOutputTokens:512,tools:[...seed.ctx!.tools.getAll()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(d=>({name:d.name,description:d.description,parameters:d.parameters}))}
   await seed.cleanup();seed=undefined
   worker=await world('durable')
   const name='aya-input-'+randomUUID()+'-0.txt',bytes=Buffer.from('AYA_UPLOADED_TEXT_42\n')
   const input={name,bytes,digest:createHash('sha256').update(bytes).digest('hex')}
   // Generate independent upload bytes outside the destination workspace.
   const fixture=JSON.parse(docker('run','--rm','--network','none','--read-only','--user','1000:1000','--tmpfs','/tmp:rw,nosuid,nodev,size=32m,mode=1777','--env','HOME=/tmp',image,'python3','-c',[
    'from io import BytesIO',
    'from base64 import b64encode',
    'from reportlab.pdfgen import canvas',
    'from openpyxl import Workbook',
    'import json',
    'p=BytesIO(); c=canvas.Canvas(p); c.drawString(72,720,"AYA_UPLOADED_PDF_73"); c.save()',
    'x=BytesIO(); w=Workbook(); w.active.append(["AYA_UPLOADED_SHEET_91",91]); w.save(x)',
    'print(json.dumps({"pdf":b64encode(p.getvalue()).decode(),"xlsx":b64encode(x.getvalue()).decode()}))',
   ].join('\n'))) as {pdf:string;xlsx:string}
   const documents=(['pdf','xlsx'] as const).map((ext,i)=>{
    const bytes=Buffer.from(fixture[ext],'base64')
    return {name:'aya-input-'+randomUUID()+'-'+i+'.'+ext,bytes,digest:createHash('sha256').update(bytes).digest('hex')}
   })
   const pdf=documents[0]!,xlsx=documents[1]!
   const base={stateRoot,storageKey:'c'.repeat(64),scope:{projectId:'input_project',workspaceId:'input_workspace',sessionId:'input_session'},profile,authorize:async()=>true,maxToolCalls:3,...worker.transport,prompt:'Read '+[name,pdf.name,xlsx.name].join(', ')}
   let calls=0
   const readback=await executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),...base,inputs:[input,...documents],async *dispatch(body:any){
    calls++
    if(calls===1)yield* toolCallResponse('input-read','read',{file_path:root+'/'+name})
    else if(calls===2){
      expect(body.messages.at(-1).isError).toBe(false);expect(JSON.stringify(body.messages.at(-1).content)).toContain('AYA_UPLOADED_TEXT_42')
      const command='pdftotext -f 1 -l 1 '+pdf.name+' - && python3 -c '+JSON.stringify('from openpyxl import load_workbook; w=load_workbook("'+xlsx.name+'",read_only=True,data_only=True); print(list(w.active.values)); w.close()')
      yield* toolCallResponse('input-documents','bash',{description:'Read staged PDF and workbook',command})
     }else{
      expect(body.messages.at(-1).isError).toBe(false)
      const evidence=JSON.stringify(body.messages.at(-1).content)
      expect(evidence).toContain('AYA_UPLOADED_PDF_73');expect(evidence).toContain('AYA_UPLOADED_SHEET_91')
      yield* textResponse('Verified uploaded text and documents')
     }
   }})
   expect(calls).toBe(3)
   expect(readback).toEqual({finalText:'Verified uploaded text and documents'})
   const output=docker('run','--rm','--network','none','--read-only','--user','1000:1000','--mount','type=volume,source='+worker.volume+',target=/data/workspace,readonly',image,'node','-e','const f=require("node:fs");process.stdout.write(f.readFileSync("/data/workspace/"+process.argv[1]).toString("hex"))',name)
   expect(output).toBe(bytes.toString('hex'))
   await expect(executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),...base,inputs:[{...input,digest:'0'.repeat(64)}],async *dispatch(){throw Error('must not dispatch')}})).rejects.toThrow('DENIED')
   await worker.cleanup();worker=undefined
   console.log('AYA_NATIVE_VERIFIED_INPUT_STAGING=PASS')
   console.log('AYA_NATIVE_UPLOADED_PDF_XLSX_READ=PASS')
  }finally{try{await Promise.all([seed?.cleanup(),worker?.cleanup()])}finally{await rm(stateRoot,{recursive:true,force:true})}}
 },120_000)
})

 describe('AYA bounded Native visual admission',()=>{
 it('normalizes a real PNG into the private native store and forwards the image on the same canonical request',async()=>{
 const stateRoot=await mkdtemp(join(tmpdir(),'aya-vision-state-'))
 let seed:Awaited<ReturnType<typeof world>>|undefined,worker:Awaited<ReturnType<typeof world>>|undefined
 try{
  seed=await world('vision-schema')
  const profile={provider:'mock',model:'mock',vision:true,contextWindow:32768,maxOutputTokens:512,tools:[...seed.ctx!.tools.getAll()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(d=>({name:d.name,description:d.description,parameters:d.parameters}))}
  await seed.cleanup();seed=undefined
  worker=await world('durable')
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64')
  const input={name:'aya-input-'+randomUUID()+'-0.png',bytes,digest:createHash('sha256').update(bytes).digest('hex')}
  const base={stateRoot,storageKey:'e'.repeat(64),scope:{projectId:'vision_project',workspaceId:'vision_workspace',sessionId:'vision_session'},profile,authorize:async()=>true,maxToolCalls:2,...worker.transport,prompt:'Describe this image'}
  await expect(executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),...base,profile:{...profile,vision:false},inputs:[input],async *dispatch(){throw Error('must not dispatch')}})).rejects.toThrow('DENIED')
  let calls=0
  const result=await executePrivateNativeHost({downloadPackage:undefined,runId:randomUUID(),...base,inputs:[input],async *dispatch(body:any){calls++;const ordinary=body.messages.find((m:any)=>m.role==='user'&&!m.runtimeContext);expect(ordinary.content[0].text).toBe('Describe this image');expect(ordinary.content[1].type).toBe('image');expect(ordinary.content[1].mediaType).toMatch(/^image\/(png|jpeg|webp)$/);expect(Buffer.from(ordinary.content[1].data,'base64').length).toBeGreaterThan(0);yield* textResponse('Visual fixture complete')}})
  expect(calls).toBe(1);expect(result.finalText).toBe('Visual fixture complete')
  console.log('AYA_NATIVE_VISUAL_ADMISSION=PASS')
  await worker.cleanup();worker=undefined
 }finally{try{await Promise.all([seed?.cleanup(),worker?.cleanup()])}finally{await rm(stateRoot,{recursive:true,force:true})}}
 },120_000)
 })
