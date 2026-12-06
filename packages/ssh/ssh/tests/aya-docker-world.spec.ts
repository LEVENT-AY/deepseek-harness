/** Real Native helper + upstream providers over stdio-only Docker transport.
 * A read-only checkout is mounted ONLY for this disposable CI source fixture;
 * production requires a packaged immutable helper image, not this mount. */
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, it, expect } from 'vitest'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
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
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SandboxPolicyService,{mode:'workspace-write',workspaceRoot:root})
    await ctx.plugin(SshFileSystem)
    await ctx.plugin(SshSubprocessRuntime)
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
    }finally{await Promise.allSettled([a?.cleanup(),b?.cleanup()]).then(results=>{for(const r of results)if(r.status==='rejected')throw r.reason})}
  },120_000)
})
