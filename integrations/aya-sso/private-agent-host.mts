// @ts-nocheck — packaged as plain ESM; runtime contracts tested in exact-source Native CI.
/** Private trusted Host composition. Never mount inside the public text
 * profile or in the project worker. The supervisor owns admission, the fixed
 * worker image/transport, metering, project storage key and final stop proof.
 * Only the Host stores Native JSONL events; never mount stateRoot into Docker. */
import { mkdir, lstat, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import ToolResultPruner from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import { SshFileSystem } from '@deepseek-ai/dsh-fs-ssh'
import { SshSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-ssh'
import { createAyaAttachedConnection, AYA_EXECUTION_WORKSPACE } from '@deepseek-ai/dsh-ssh'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import { ShellEnvRegistry } from '@deepseek-ai/dsh-shell-env'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import { createNativeAgentRunRouter } from './public-agent-projection.mjs'
import { checkedCompletion, publicPromptSections } from './public-session-policy.mjs'

const deny=()=>{throw Error('AYA_PRIVATE_NATIVE_HOST_DENIED')}
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x)
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const root=AYA_EXECUTION_WORKSPACE
const sorted=defs=>[...defs].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)

/** Only a preconfigured trusted absolute directory may own session logs.
 * Use a project key derived from authenticated owner+project coordinates;
 * there is no browser/worker path input. Reject links and unsafe permissions. */
async function projectState(stateRoot,storageKey,create=true){
 if(typeof stateRoot!=='string'||!isAbsolute(stateRoot)||!hash(storageKey))return deny()
 const base=resolve(stateRoot)
 const info=await lstat(base)
 if(!info.isDirectory()||info.isSymbolicLink()||await realpath(base)!==base||(info.mode&0o077)!==0)return deny()
 const directory=join(base,storageKey)
 if(create){try{await mkdir(directory,{mode:0o700})}catch(error){if(error?.code!=='EEXIST')throw error}}
 const child=await lstat(directory)
 if(!child.isDirectory()||child.isSymbolicLink()||await realpath(directory)!==directory||(child.mode&0o077)!==0)return deny()
 return directory
}
class RelayOnlyAdapter extends LlmAdapter {
 constructor(profile){super();this.profile=profile}
 async resolveModel(provider,model){
  const p=this.profile
  if(provider!==p.provider||model!==p.model)return deny()
  return {provider,id:model,name:model,defaultMaxTokens:p.maxOutputTokens,context:{contextWindow:p.contextWindow},inputModalities:p.vision===true?['text','image']:['text']}
 }
 async *stream(){deny()}
}

/** Mount precisely the trusted tool profile and the actual upstream services.
 * No shell or filesystem provider local to the Host. No direct model route. */
export async function mountPrivateNativeWorld(ctx,connection,projectRoot,profile,downloadPackage,runId){
 await ctx.plugin(LlmRuntime)
 await ctx.plugin(SessionStore)
 await ctx.plugin(SessionProjectionRegistry)
 await ctx.plugin(TokenMeter)
 await ctx.plugin(ToolResultPruner,{thresholdChars:4096,headChars:2048,tailChars:1024})
 await ctx.plugin(SandboxPolicyService,{mode:'workspace-write',workspaceRoot:root})
 ctx.provide('ssh',connection)
 await ctx.plugin(SshFileSystem)
 await ctx.plugin(SshSubprocessRuntime)
 // Read once from the actual admitted worker's immutable root, not user files.
 let inventory=''
 try {
  const handle=ctx.subprocess.spawn({argv:['/bin/cat','/opt/aya-runtime/runtime-manifest.json'],cwd:root,signal:AbortSignal.timeout(3000),stdio:{stdin:'ignore',stdout:{maxBytes:8192},stderr:{maxBytes:512}},graceMs:500})
  const done=await handle.done
  if(done.exitCode===0&&await handle.waitForExit()){
   const raw=handle.collected.stdout.readFrom(0).text
   const value=JSON.parse(raw)
   if(value.schemaVersion===1&&/^[a-f0-9]{40}$/.test(value.sourceRevision)&&['core','media'].includes(value.variant)&&Buffer.byteLength(raw)<=8192)inventory=JSON.stringify(value)
  }
 }catch{/* Older verified worker images have no manifest. Do not assume tools. */}
 await ctx.plugin(SystemPrompt,{personaSuffix:(inventory?'Verified worker runtime inventory: '+inventory+'. ':'Runtime inventory unavailable; verify only the specific required tool. ')+'Prefer installed tools and project-local dependencies. Internet research is separate from offline code execution. Keep verbose results in workspace files, use targeted excerpts and preserve full deliverables.'})
 await ctx.plugin(Tools)
 await ctx.plugin(NativeToolRegistry)
 await ctx.plugin(AgentRegistry)
 await ctx.plugin(WorkingDirectory,{defaultDirectory:root})
 await ctx.plugin(LocalBashExecutor,{cwd:root,timeoutMs:10000,maxTimeoutMs:10000,maxOutputBytes:8192,maxSpillBytes:65536})
 await ctx.plugin(ShellEnvRegistry,{dshHome:'/data/dsh'})
 const grantedTools=new Set(profile.tools.map(tool=>tool.name))
 await ctx.plugin(ToolFs,{read:true,write:true,edit:grantedTools.has("edit"),applyPatch:grantedTools.has("apply_patch"),readImage:false})
 await ctx.plugin(ToolBash,{enableRunInBackground:false,promoteOnTimeout:false})
 if(grantedTools.has('skill')){
  await ctx.plugin(SkillRegistry)
  ctx.effect(()=>ctx.skills.register({
   name:'project-file-delivery',
   source:'bundled',
   description:'Create, verify, and deliver files from the isolated project workspace.',
   content:'Verify the file in the project workspace by reading it after creation. When file delivery was requested and the runtime provided a delivery manifest path, list only the verified relative paths in that manifest.',
  }))
  await ctx.plugin(ToolSkill)
 }
 if(profile.packageDownload===true){
  if(typeof downloadPackage!=='function'||!id(runId))return deny()
  ctx.tools.register(defineTool({
   name:'download_package',
   description:'Download a version-pinned public npm archive or PyPI wheel into the isolated project using the authorized metered registry gateway. Install locally without network access.',
   parameters:{
    registry:{type:'string',enum:['npm','pypi'],required:true,description:'Public package registry.'},
    name:{type:'string',required:true,description:'Exact package name.'},
    version:{type:'string',required:true,description:'Exact published version, not a range or tag.'},
    filename:{type:'string',description:'Optional exact PyPI wheel filename; omit for a universal wheel.'},
   },
   output:{schema:{type:'object',additionalProperties:false,properties:{path:{type:'string',required:true},sha256:{type:'string',required:true},bytes:{type:'integer',required:true}}},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
   async execute(args,exec){
    if(Object.keys(args).some(k=>!['registry','name','version','filename'].includes(k)))return deny()
    exec.signal.throwIfAborted()
    const file=await downloadPackage(args,exec.callId,exec.signal)
    if(!file||typeof file.filename!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,199}\.(?:whl|tgz)$/.test(file.filename)||file.filename.includes('..')||!hash(file.digest)||!(file.bytes instanceof Uint8Array)||file.bytes.length<1||file.bytes.length>8*1024*1024||createHash('sha256').update(file.bytes).digest('hex')!==file.digest)return deny()
    const directory=root+'/aya-package-'+createHash('sha256').update(JSON.stringify([runId,exec.callId])).digest('hex').slice(0,32)
    const path=directory+'/'+file.filename
    const handle=ctx.subprocess.spawn({argv:['/bin/mkdir','--',directory],cwd:root,signal:exec.signal,stdio:{stdin:'ignore',stdout:{maxBytes:512},stderr:{maxBytes:512}},graceMs:500})
    if((await handle.done).exitCode!==0||!await handle.waitForExit())return deny()
    exec.signal.throwIfAborted()
    if(await ctx.fs.lstat(path,undefined,exec.signal)!==undefined)return deny()
    const target=await ctx.fs.resolve(path,{signal:exec.signal})
    if(ctx.fs.processPath(target)!==path)return deny()
    if((await ctx.fs.writeBytes(target,file.bytes,{kind:'createIfAbsent'},exec.signal)).operation!=='create')return deny()
    return {path,sha256:file.digest,bytes:file.bytes.length}
   }
  }))
 }
 await ctx.plugin(Jsonl,{root:projectRoot,compression:'none'})
 if(profile.vision===true)await ctx.plugin(LocalAttachmentStore,{dshHome:join(projectRoot,'vision'),maxImageBytes:2*1024*1024,maxImagesPerMessage:4,maxMessageImageBytes:4*1024*1024,maxImagePixels:16_000_000,maxImageDimension:4096,normalizedImageMaxPixels:1024*1024,normalizedImageMaxDimension:1536,normalizedImageMaxBytes:384*1024,imageCompressionConcurrency:1})
 await ctx.plugin(AgentLoop,{agents:[]})
 // Reuse upstream replay-safe, model-free pruning. Original events remain
 // durable; no user messages, tool-call IDs or model routes are rewritten.
 ctx.on('agent/pre-step',async({agent,signal},next)=>{
  signal.throwIfAborted()
  const budget=Math.max(1,profile.contextWindow-profile.maxOutputTokens)
  if(ctx.tokenMeter.measure(agent.session).totalTokens>budget*0.6)ctx.toolResultPruner.pruneSession(agent.session)
  signal.throwIfAborted()
  return next()
 })
 ctx.effect(()=>ctx.llm.registerAdapter([profile.provider],new RelayOnlyAdapter(profile)))
}

/** Stage verified bytes before any agent/tool starts. Only fresh flat names
 * in the exact isolated world, never a trusted Host filesystem path.
 * The launcher binds these bytes to the signed receipt; this checks again. */
function checkedInputs(inputs){
 if(!Array.isArray(inputs)||inputs.length>4)return deny()
 let total=0;const seen=new Set()
 return inputs.map(x=>{
  if(!x||typeof x.name!=='string'||!/^aya-input-[a-f0-9-]{36}-[0-3]\.(?:pdf|docx|xlsx|txt|csv|png|jpg|jpeg|webp)$/.test(x.name)||seen.has(x.name)||!hash(x.digest)||!(x.bytes instanceof Uint8Array)||x.bytes.length<1||x.bytes.length>2*1024*1024)return deny()
  const bytes=Uint8Array.from(x.bytes);total+=bytes.length;seen.add(x.name)
  if(total>4*1024*1024||createHash('sha256').update(bytes).digest('hex')!==x.digest)return deny()
  return {name:x.name,bytes}
 })
}
async function stageInputs(ctx,inputs,signal,authorize){
 for(const x of inputs){
  signal.throwIfAborted()
  if(await authorize()!==true)return deny()
  const path=root+'/'+x.name
  if(await ctx.fs.lstat(path,undefined,signal)!==undefined)return deny()
  const target=await ctx.fs.resolve(path,{signal})
  if(ctx.fs.processPath(target)!==path)return deny()
  const result=await ctx.fs.writeBytes(target,x.bytes,{kind:'createIfAbsent'},signal)
  if(result.operation!=='create')return deny()
 }
}

/** One admitted task; durable Native session resume, exact mounted tools,
 * cancellation, completed turn proof and writer drain before success.
 * The trusted supervisor removes the worker and releases the DB lease. */
export async function executePrivateNativeHost({admin,openStream,signal,scope,storageKey,prompt,authorize,dispatch,stateRoot,helperHash,profile,maxToolCalls=16,policyPrompts=undefined as undefined|(()=>Promise<{globalSystemPrompt:string;planSystemPrompt:string}>),inputs=Array(),downloadPackage,runId,taskId=undefined as string|undefined,optionalManifest=undefined as string|undefined}){
 if(!(signal instanceof AbortSignal)||!id(scope?.sessionId)||!id(scope?.projectId)||!id(scope?.workspaceId)||
  typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>128000||
  typeof authorize!=='function'||typeof dispatch!=='function'||!hash(helperHash)||!profile||
  typeof profile.provider!=='string'||typeof profile.model!=='string'||!Number.isSafeInteger(profile.contextWindow)||
  !Number.isSafeInteger(profile.maxOutputTokens)||profile.maxOutputTokens<1||profile.contextWindow<=profile.maxOutputTokens||
  !Array.isArray(profile.tools)||!Number.isSafeInteger(maxToolCalls)||maxToolCalls<1||maxToolCalls>256)return deny()
 const pinned=structuredClone(profile)
 const files=checkedInputs(inputs)
 if(pinned.vision!==true&&files.some(file=>/\.(png|jpe?g|webp)$/.test(file.name)))return deny()
 signal.throwIfAborted()
 if(await authorize()!==true)return deny()
 const projectRoot=await projectState(stateRoot,storageKey)
 const connection=createAyaAttachedConnection({admin,openStream,signal,helperHash})
 const ctx=new Context()
 let owned,registration,abort,streamError,terminalStop=false
 try{
  await connection.ready
  await mountPrivateNativeWorld(ctx,connection,projectRoot,pinned,downloadPackage,runId)
  if(policyPrompts!==undefined){
   if(typeof policyPrompts!=='function')return deny()
   ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{
    const current=await next()
    context.signal?.throwIfAborted()
    if(!context.session||await authorize()!==true)return deny()
    const policy=await policyPrompts()
    return {...current,sections:[...current.sections.filter(s=>s.name!=='aya:global'&&s.name!=='aya:plan'),...publicPromptSections(policy)]}
   })
  }
  const imageParts=[],documentFiles=[]
  for(const file of files){
   const ext=file.name.split('.').at(-1)
   const mediaType=ext==='png'?'image/png':ext==='jpg'||ext==='jpeg'?'image/jpeg':ext==='webp'?'image/webp':undefined
   if(!mediaType){documentFiles.push(file);continue}
   if(pinned.vision!==true||await authorize()!==true)return deny()
   signal.throwIfAborted()
   const attachment=await ctx.attachments.saveImage({data:file.bytes,mediaType,name:file.name})
   if(attachment.bytes>384*1024||!['image/png','image/jpeg','image/webp'].includes(attachment.mediaType))return deny()
   imageParts.push({type:'image',attachment})
  }
  if(imageParts.reduce((n,p)=>n+p.attachment.bytes,0)>512*1024)return deny()
  await stageInputs(ctx,documentFiles,signal,authorize)
  const router=createNativeAgentRunRouter({isAgentLoopRequest,maxRuns:1})
  ctx.tools.guard(exec=>router.guard(exec))
  ctx.on('tools/execute',(exec,next)=>router.execute(exec,next))
  ctx.on('llm/stream',async function*(request){
   try{yield* router.stream(request)}catch(error){streamError=error;throw error}
  })
  const options={provider:pinned.provider,model:pinned.model,maxTokens:pinned.maxOutputTokens}
  try{owned=await ctx.agents.resume({resumeSessionId:scope.sessionId,agentOptions:options,signal})}
  catch(error){
   if(!(error instanceof SessionPersistenceNotFoundError))throw error
   owned=await ctx.agents.create({sessionId:scope.sessionId,agentOptions:options,meta:{cwd:root},signal})
  }
  const agent=owned.agent
  if(agent.session.header.cwd!==root||agent.inbox.nextTurn.length||agent.inbox.nextStep.length)return deny()
  signal.throwIfAborted()
  if(await authorize()!==true)return deny()
  // Native resume prioritizes the durable route. Record the authorized
  // signed model through the native selection API, not a second session.
  if(agent.model.current()?.provider!==pinned.provider||agent.model.current()?.model!==pinned.model)agent.model.select({provider:pinned.provider,model:pinned.model})
  if(agent.model.current()?.provider!==pinned.provider||agent.model.current()?.model!==pinned.model)return deny()
  const definitions=sorted(ctx.tools.getAll(agent))
  if(definitions.map(d=>d.name).join(',')!==sorted(pinned.tools).map(d=>d.name).join(','))return deny()
  registration=router.register({run:{scope,profile:pinned,signal,maxToolCalls,allowHistoricalModelRoutes:true},agent,definitions,authorize:async()=>authorize(),
   async *dispatch(_run,body,callSignal){
    const messages=[]
     let imageBytes=0,imageCount=0
     for(const m of body.messages){
      const content=[]
      for(const block of m.content){
       if(block.type!=='image-ref'){content.push(block);continue}
       if(pinned.vision!==true||++imageCount>4||await authorize()!==true)return deny()
       callSignal.throwIfAborted()
       const stored=await ctx.attachments.readImage(block.attachment,callSignal)
       if(stored.data.byteLength!==block.attachment.bytes||stored.data.byteLength>384*1024||(imageBytes+=stored.data.byteLength)>512*1024)return deny()
       content.push({type:'image',mediaType:stored.ref.mediaType,data:Buffer.from(stored.data).toString('base64')})
      }
      messages.push({...m,content})
     }
     for await(const chunk of checkedCompletion(dispatch({...body,messages},callSignal))){
     if(chunk.type==='finish'&&chunk.reason?.kind==='stop')terminalStop=true
     yield chunk
    }
   }})
  abort=()=>agent.cancel({kind:'user'})
  signal.addEventListener('abort',abort,{once:true})
  signal.throwIfAborted()
  if(await authorize()!==true)return deny()
  signal.throwIfAborted()
  agent.followup(createUserMessage({content:[{type:'text',text:prompt},...imageParts],source:{kind:'user',...(taskId===undefined?{}:{rpcId:taskId})}}))
  await agent.whenIdle()
  signal.throwIfAborted()
  if(streamError)throw streamError
  const last=agent.session.deriveMessages().at(-1)
  const end=agent.session.snapshotEvents().filter(e=>e.type==='turn/end').at(-1)
  if(!terminalStop||end?.data.reason.kind!=='completed'||last?.role!=='assistant'||agent.inbox.nextTurn.length||agent.inbox.nextStep.length||await authorize()!==true)return deny()
  // Return only the completed ordinary answer, never reasoning, tool data,
  // internal paths/IDs or a second durable transcript. The finally block
  // must drain the native writer and close the world before the caller sees it.
  const finalText=last.content.filter(b=>b.type==='text').map(b=>b.text).join('')
  if(!finalText.trim()||Buffer.byteLength(finalText)>256*1024)return deny()
  if(optionalManifest===undefined)return {finalText}
  if(optionalManifest!=='aya-output-'+taskId+'.json'||!prompt.includes('/data/workspace/'+optionalManifest))return deny()
  const manifestPresent=await ctx.fs.lstat(join(root,optionalManifest),undefined,signal)!==undefined
  return {finalText,manifestPresent}
 }finally{
  if(abort)signal.removeEventListener('abort',abort)
  // A disposal or drain rejection prevents a successful task receipt.
  try{await registration?.close()}finally{
   try{await owned?.dispose()}finally{
    try{await ctx.fiber.dispose()}finally{await connection.dispose()}
   }
  }
 }
}

/** Trusted owner-scoped reader only, no Docker or provider dispatch. The
 * launcher resolves ownership from DB before passing the project storage key.
 * Native persistence opens with read access, never creates or resumes a writer.
 * This is a bounded ordinary-text presentation, not a second transcript. */
async function readPrivateSession({stateRoot,storageKey,scope,signal,authorize}, project){
 if(!(signal instanceof AbortSignal)||!id(scope?.sessionId)||!id(scope?.projectId)||!id(scope?.workspaceId)||typeof authorize!=='function')return deny()
 signal.throwIfAborted()
 if(await authorize()!==true)return deny()
 let directory
 try{directory=await projectState(stateRoot,storageKey,false)}catch(error){if(error?.code==='ENOENT')return [];throw error}
 const ctx=new Context()
 let handle
 try{
  await ctx.plugin(Jsonl,{root:directory,compression:'none'})
  const info=await ctx.sessionPersistence.stat(scope.sessionId,{signal})
  if(!info)return []
  if(info.header.id!==scope.sessionId||info.header.cwd!==root||info.header.isSeeded||info.formatStatus==='migration-required'||(info.sizeBytes??0)>16*1024*1024)return deny()
  handle=await ctx.sessionPersistence.open(scope.sessionId,'read',{signal})
  if(handle.header.id!==scope.sessionId||handle.header.cwd!==root||handle.inheritedEventCount!==0)return deny()
  const stored=await handle.read(0,8193,{signal})
  if(stored.events.length>8192)return deny()
  const session=Session.fromRestore(scope.sessionId,stored.events,handle.header,handle.inheritedEventCount,stored.eventState)
  const presentation=project(session)
  signal.throwIfAborted()
  if(await authorize()!==true)return deny()
  return presentation
 }finally{try{await handle?.close()}finally{await ctx.fiber.dispose()}}
}

export function readPrivateNativeHistory(options){
 return readPrivateSession(options,session=>{
  const messages=[]
  let bytes=0
  for(const m of session.deriveMessages().slice().reverse()){
   if(m.role==='user'&&m.source?.kind!=='user'||m.role!=='user'&&m.role!=='assistant'||m.role==='assistant'&&m.content.some(b=>b.type==='tool-call'))continue
   const text=m.content.filter(b=>b.type==='text').map(b=>b.text).join('')
   if(!text.trim())continue
   const size=Buffer.byteLength(text)
   if(size>256*1024||bytes+size>1024*1024||messages.length>=128)break
   bytes+=size
   messages.push({role:m.role,text})
  }
  return messages.reverse()
 })
}

/** Produce only browser-presentable events from the authoritative log. */
export function readPrivateNativePresentation(options){
 return readPrivateSession(options, session=>{
  const records=[]
  let bytes=0
  const text=content=>content.filter(block=>block.type==='text').map(block=>block.text).join('')
  for(const {type,data,time,surfaceOp} of session.snapshotEvents()){
   let value, surface
   const coordinates={turn:data.turn,step:data.step}
   switch(type){
    case 'turn/start':
     value={turn:data.turn}
     break
    case 'turn/end':
     value={turn:data.turn,reason:data.reason.kind==='error'
      ?{kind:'error',error:{code:'UNKNOWN',message:'Task execution failed'}}
      :data.reason.kind==='aborted'?{kind:'aborted',reason:{kind:'user'}}
      :{kind:data.reason.kind}}
     break
    case 'step/start':
    case 'step/end':
     value=coordinates
     break
    case 'user/message': {
     if(surfaceOp!=='append'||data.source.kind!=='user')continue
     const body=options.publicPrompt(text(data.content))
     if(!body.trim())continue
     const {rpcId}=data.source
     value={id:data.id,role:'user',source:{kind:'user',...(rpcId?{rpcId}:{})},content:[{type:'text',text:body}]}
     surface='append'
     break
    }
    case 'assistant/message': {
     if(surfaceOp!=='append')continue
     const {id,source,content}=data.message
     const visible=content.flatMap(block=>block.type==='text'?[{type:'text',text:block.text}]:[])
     value={...coordinates,stream:[],message:{id,role:'assistant',source:{kind:'model',provider:source.provider,model:source.model},content:visible},...(data.interrupted?{interrupted:true}:{})}
     surface='append'
     break
    }
    case 'tool/call':
     value={...coordinates,callId:data.callId,name:data.name,arguments:'{}'}
     break
    case 'tool/result': {
     if(surfaceOp!=='append')continue
     const {id,toolCallId,isError}=data.message
     value={...coordinates,message:{id,role:'tool',source:{kind:'tool',callId:toolCallId},toolCallId,isError,content:[]}}
     surface='append'
     break
    }
    default:
     continue
   }
   const event={type,seq:records.length,time,data:value,...(surface?{surfaceOp:surface}:{})}
   bytes+=Buffer.byteLength(JSON.stringify(event))
   if(bytes>1536*1024)return deny()
   records.push({type:'event',event})
  }
  return records
 })
}
