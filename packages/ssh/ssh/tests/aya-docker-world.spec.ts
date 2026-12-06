/** Real Native helper + upstream providers over stdio-only Docker transport.
 * A read-only checkout is mounted ONLY for this disposable CI source fixture;
 * production requires a packaged immutable helper image, not this mount. */
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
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
const image = 'node:24-bookworm'
const docker = (...args: string[]) => execFileSync('docker', args, {encoding:'utf8',timeout:60_000}).trim()
function channel(args: string[]) {
  const child = spawn('docker', args, {stdio:['pipe','pipe','pipe']})
  child.stderr.on('data', data => { if (process.env.AYA_WORLD_QA_DEBUG === '1') process.stderr.write(data) })
  child.on('error', () => child.stdout.destroy())
  return {stdout:child.stdout,stdin:child.stdin,close:()=>{child.stdin.destroy();child.stdout.destroy();child.kill()}}
}
async function world(label: string) {
  const name = 'aya-world-qa-' + randomUUID()
  const volume = name + '-data'
  const ctx = new Context()
  const ctl = new AbortController()
  let connection: ReturnType<typeof createAyaAttachedConnection> | undefined
  const cleanup = async () => {
    try { await ctx.fiber.dispose() } finally {
      try { await connection?.dispose() } finally {
        ctl.abort()
        docker('rm','-f',name)
        docker('volume','rm',volume)
      }
    }
  }
  docker('volume','create',volume)
  try {
    // Only the disposable fixture volume; prepare non-root ownership.
    docker('run','--rm','--network','none','-v',volume+':'+root,image,'chown','1000:1000',root)
    docker('create','--name',name,'--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
      '--memory','768m','--memory-swap','768m','--pids-limit','128','--user','1000:1000',
      '--tmpfs','/tmp:rw,nosuid,nodev,size=128m,mode=1777','--tmpfs','/data:rw,nosuid,nodev,size=128m,mode=1777',
      '--mount','type=volume,source='+volume+',target='+root+',volume-nocopy',
      '--mount','type=bind,source='+source+',target=/opt/aya-native,readonly',
      '--workdir',root,'--env','HOME=/data','--interactive',image,
      'node','/opt/aya-native/node_modules/tsx/dist/cli.mjs','--tsconfig','/opt/aya-native/tsconfig.base.json','/opt/aya-native/'+helper)
    connection = createAyaAttachedConnection({
      admin:channel(['start','-ai',name]),
      openStream:path=>channel(['exec','-i',name,'node','/opt/aya-native/'+bridge,path]),
      helperHash:createHash('sha256').update(readFileSync(resolve(source,helper))).digest('hex'),
      signal:ctl.signal,
    })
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
    return {ctx,connection,target,name,cleanup}
  } catch(error) { await cleanup(); throw error }
}
describe('AYA Native execution world over network-none Docker',()=>{
  it('uses real upstream file and process providers, with independent worlds and authenticated streams',async()=>{
    let a: Awaited<ReturnType<typeof world>> | undefined
    let b: Awaited<ReturnType<typeof world>> | undefined
    try {
      a=await world('A');b=await world('B')
      const run=async(w:NonNullable<typeof a>,label:string)=>{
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
