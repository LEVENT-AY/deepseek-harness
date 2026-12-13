import { EventEmitter, on as eventIterator } from 'node:events'
import { createPublicKey, randomBytes } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { verifyPublicAssertion } from './public-assertion.mjs'
import { publicWorkspaceBindings, ensurePublicWorkspace, publicWorkspacePath } from './public-workspace-policy.mjs'

import { createNativePolicyClient, installPublicExecution, registerPublicRelayAdapter } from './public-execution.mjs'
import { installPublicSessionHooks, publicPromptSections, publicCatalog, allowedSelection, publicTextPrompt, defaultSelection } from './public-session-policy.mjs'
import { projectRemoteBindings } from './public-project-remote.mjs'
import { createPowerProvisionCoordinator, defaultPowerRequestId, defaultPowerSessionId, createPowerSessionQueue } from './public-project-coordinator.mjs'

export const name = 'aya-public-admission'
export const inject = ['connection','connection.authentication','remoteAccess','workspaceRegistry',...((process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT==='true'||process.env.AYA_HARNESS_POWER_MODEL_PILOT==='true')?['llm','tools','systemPrompt']:[])]

/** Public integration pilot. Deliberately not mounted in the existing owner
 * Host. A restricted public profile must disable native token/owner auth and
 * pass actual transport, storage and execution isolation QA before release. */
export function apply(ctx) {
  if(process.env.AYA_HARNESS_PUBLIC_READ_PILOT !== 'true') throw Error('AYA_PUBLIC_PILOT_DISABLED')
  const root=process.env.AYA_HARNESS_PUBLIC_WORKSPACE_ROOT
  const encoded=process.env.AYA_HARNESS_SSO_PUBLIC_KEY_B64
  if(!root||!isAbsolute(root)||!encoded) throw Error('AYA_PUBLIC_CONFIG_INVALID')
  const key=createPublicKey({key:Buffer.from(encoded,'base64'),format:'der',type:'spki'})
  if(key.asymmetricKeyType!=='ed25519') throw Error('AYA_PUBLIC_CONFIG_INVALID')
  const execution=process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT==='true'
  // The power project pilot is read-only and mutually exclusive with the old
  // text execution pilot until project worker admission is implemented.
  const projectRead=process.env.AYA_HARNESS_POWER_READ_PILOT==='true'
  if(projectRead&&execution)throw Error('AYA_POWER_EXECUTION_NOT_READY')
  const projectClient=projectRead?createNativePolicyClient():undefined
  const projectBootstrap=process.env.AYA_HARNESS_POWER_BOOTSTRAP_PILOT==='true'
  if(projectBootstrap&&!projectRead)throw Error('AYA_POWER_BOOTSTRAP_CONFIG')
  const sessionProvision=process.env.AYA_HARNESS_POWER_SESSION_PILOT==='true'
  if(sessionProvision&&!projectBootstrap)throw Error('AYA_POWER_SESSION_CONFIG')
  const projectModels=process.env.AYA_HARNESS_POWER_MODEL_PILOT==='true'
  if(projectModels&&(!sessionProvision||!projectClient?.relay))throw Error('AYA_POWER_MODEL_CONFIG')
  const projectText=process.env.AYA_HARNESS_POWER_TEXT_PILOT==='true'
  if(projectText&&!projectModels)throw Error('AYA_POWER_TEXT_CONFIG')
  const projectNativeTask=process.env.AYA_HARNESS_POWER_NATIVE_COMPOSER_PILOT==='true'
  if(projectNativeTask&&(!projectModels||projectText||execution))throw Error('AYA_POWER_NATIVE_COMPOSER_CONFIG')
  const localText=projectText||projectNativeTask
  // Keep prompt, replay and cancellation on the same authorized route for a peer.
  const guestText=principal=>projectNativeTask&&principal.identityKind==='guest'&&peers.get(idOf(principal))?.guestTasks!==true
  const coordinator=projectBootstrap?createPowerProvisionCoordinator({root,registry:ctx.workspaceRegistry}):undefined
  const peers=new Map()
  const idOf=p=>JSON.stringify([p.identityKind,p.subject])
  function drop(id,entry){
    if(peers.get(id)!==entry)return
    peers.delete(id)
    clearTimeout(entry.timer)
    clearTimeout(entry.projectTimer)
    entry.projectSnapshot=undefined
    entry.assertion=undefined
    ctx.remoteAccess.invalidate(entry.peer.principal)
    void entry.peer.dispose().catch(()=>undefined)
  }
  function refreshProject(entry,force=false){
    if(!projectClient||entry.peer.signal.aborted||entry.claim.expiresAt<=Math.floor(Date.now()/1000))return
    if(entry.projectPending)return entry.projectPending
    if(!force&&entry.projectSnapshot?.validUntil>Math.floor(Date.now()/1000)+2)return
    const claim=entry.claim
    const id=idOf(claim)
    const stillCurrent=()=>peers.get(id)===entry&&!entry.peer.signal.aborted&&entry.claim.plan===claim.plan&&entry.claim.expiresAt>Math.floor(Date.now()/1000)
    entry.projectPending=(async()=>{
      let snapshot
      try{
        const value=await projectClient.projectSnapshot({kind:claim.identityKind,id:claim.subject},entry.peer.signal)
        const now=Math.floor(Date.now()/1000)
        if(value?.ownerKind===claim.identityKind&&value.ownerId===claim.subject&&value.plan===claim.plan&&Number.isSafeInteger(value.validUntil)&&value.validUntil>now&&value.validUntil<=now+5&&Array.isArray(value.projects)&&value.projects.length<=100&&Array.isArray(value.sessions)&&value.sessions.length<=1000&&Array.isArray(value.artifacts)&&value.artifacts.length===0)snapshot=value
      }catch{/* no stale fallback on lookup failure */}
      if(!stillCurrent())return
      clearTimeout(entry.projectTimer)
      if(snapshot&&projectNativeTask&&claim.identityKind==='guest'){
        const enabled=snapshot.guestTasks===true
        if(entry.guestTasks!==undefined&&entry.guestTasks!==enabled){drop(id,entry);return}
        entry.guestTasks=enabled
      }
      entry.projectSnapshot=snapshot
      if(snapshot){
        entry.projectTimer=setTimeout(()=>{
          if(entry.projectSnapshot!==snapshot)return
          entry.projectSnapshot=undefined
          ctx.remoteAccess.invalidate(entry.peer.principal)
        },Math.max(0,snapshot.validUntil*1000-Date.now()))
        entry.projectTimer.unref()
      }
      ctx.remoteAccess.invalidate(entry.peer.principal)
    })().catch(()=>{if(stillCurrent()){entry.projectSnapshot=undefined;ctx.remoteAccess.invalidate(entry.peer.principal)}}).finally(()=>{entry.projectPending=undefined})
    return entry.projectPending
  }
  ctx.effect(()=>()=>{for(const [id,entry] of peers)drop(id,entry)},'aya-public: peer lifetime')
  ctx.remoteAccess.registerPolicy('aya-user',{
    bindings(principal){
      const entry=peers.get(idOf(principal))
      if(!entry||entry.peer.principal.plan!==principal.plan||entry.peer.signal.aborted)return []
      const workspaces=ctx.workspaceRegistry.list().map(w=>({id:w.id,path:w.path,sessionIds:[...w.sessionIds]}))
      if(projectRead)return projectRemoteBindings({root,principal:entry.claim,snapshot:entry.projectSnapshot,workspaces,bootstrap:projectBootstrap,sessionProvision,projectModels,projectText,projectNativeTask})
      return publicWorkspaceBindings(root,entry.claim,workspaces,Math.floor(Date.now()/1000),execution)
    },
  })
  ctx.on('aya-public/workspace', async (principal,signal,next)=>{
    if(principal.kind!=='aya-user')return next()
    const entry=peers.get(idOf(principal))
    if(!entry||entry.peer.principal!==principal||entry.peer.signal.aborted||entry.claim.expiresAt<=Math.floor(Date.now()/1000))return undefined
    if(projectRead){
      if(!coordinator||!entry.assertion)return undefined
      const snapshot=entry.projectSnapshot
      if(!snapshot||snapshot.validUntil<=Math.floor(Date.now()/1000)||snapshot.projects.length!==0||snapshot.sessions.length!==0||snapshot.artifacts.length!==0)return undefined
      const cancel=AbortSignal.any([signal,entry.peer.signal])
      // The browser never supplies an owner, directory or assertion. Authentication
      // captured a short-lived signed proxy claim for this exact Peer.
      const project=await coordinator.create({assertion:entry.assertion,requestId:defaultPowerRequestId(entry.claim),signal:cancel})
      cancel.throwIfAborted()
      if(peers.get(idOf(principal))!==entry)return undefined
      // Wait out any pre-finalization snapshot request before re-reading AYA.
      await entry.projectPending
      await refreshProject(entry,true)
      cancel.throwIfAborted()
      if(peers.get(idOf(principal))!==entry)return undefined
      const workspaces=ctx.workspaceRegistry.list().map(w=>({id:w.id,path:w.path,sessionIds:[...w.sessionIds]}))
      const current=entry.projectSnapshot
      if(!current?.projects.some(p=>p.id===project.id&&p.workspaceId===project.workspaceId&&p.ownerKind===entry.claim.identityKind&&p.ownerId===entry.claim.subject&&p.state==='active')||
        !projectRemoteBindings({root,principal:entry.claim,snapshot:current,workspaces}).some(b=>b.resource.kind==='workspace'&&b.resource.id===project.workspaceId))return undefined
      return ctx.workspaceRegistry.get(project.workspaceId)
    }
    const workspace=await ensurePublicWorkspace(root,principal,ctx.workspaceRegistry,signal)
    if(entry.peer.signal.aborted||peers.get(idOf(principal))!==entry)return undefined
    ctx.remoteAccess.invalidate(principal)
    return workspace
  })
  if(sessionProvision){
    const queue=createPowerSessionQueue()
    const denied=()=>Error('AYA_POWER_SESSION_DENIED')
    ctx.on('aya-public/session-provision',async(principal,request,create,next)=>{
      if(principal.kind!=='aya-user')return next()
      const entry=peers.get(idOf(principal))
      const live=()=>entry&&peers.get(idOf(principal))===entry&&entry.peer.principal===principal&&!entry.peer.signal.aborted&&entry.claim.expiresAt>Math.floor(Date.now()/1000)&&entry.assertion
      if(!live()||!request||request.cwd!==undefined||typeof request.workspaceId!=='string'||request.agentPreset!==undefined&&request.agentPreset!=='aya-public-text')throw denied()
      return queue(idOf(principal),async()=>{
      if(!live())throw denied()
      // Fresh authoritative ownership; never trust the browser's project or path.
      await entry.projectPending
      await refreshProject(entry,true)
      if(!live())throw denied()
      const snapshot=entry.projectSnapshot
      const rows=ctx.workspaceRegistry.list().map(w=>({id:w.id,path:w.path,sessionIds:[...w.sessionIds]}))
      const grants=projectRemoteBindings({root,principal:entry.claim,snapshot,workspaces:rows})
      const project=snapshot?.projects.find(p=>p.workspaceId===request.workspaceId&&grants.some(g=>g.resource.kind==='workspace'&&g.resource.id===p.workspaceId))
      if(!project)throw denied()
      const ownsSession=id=>snapshot.sessions.some(s=>s.id===id&&s.projectId===project.id&&s.state==='active')&&
        grants.some(g=>g.resource.kind==='session'&&g.resource.id===id)
      const reopen=sessionId=>({sessionId,agentPreset:'aya-public-text'})
      if(request.sessionId!==undefined){
        if(!ownsSession(request.sessionId))throw denied()
        return reopen(request.sessionId)
      }
      // Workspace.attachSession prepends the newest session. Reuse a blank
      // on retries, but let Harness mint the next conversation after a turn.
      const first=defaultPowerSessionId(project)
      const signed=projectNativeTask&&!guestText(principal)
      const latest=signed?rows.find(w=>w.id===project.workspaceId).sessionIds.find(ownsSession):undefined
      if(latest){
        const history=await projectClient.readPowerPresentation(entry.assertion,latest,entry.peer.signal)
        if(!live()||history.sessionId!==latest||!Array.isArray(history.records))throw denied()
        if(!history.records.some(r=>r.event?.type==='user/message'))return reopen(latest)
      }else if(ownsSession(first))return reopen(first)
      if(!latest&&(snapshot.sessions.some(s=>s.id===first)||rows.some(w=>w.id!==project.workspaceId&&w.sessionIds.includes(first))))throw denied()
      const created=await create({workspaceId:project.workspaceId,...(latest?{}:{sessionId:first}),agentPreset:'aya-public-text'})
      if(!live()||!created.sessionId||(!latest&&created.sessionId!==first))throw denied()
      await coordinator.registerSession({assertion:entry.assertion,project,sessionId:created.sessionId,signal:entry.peer.signal})
      await entry.projectPending
      await refreshProject(entry,true)
      if(!live())throw denied()
      const current=ctx.workspaceRegistry.list().map(w=>({id:w.id,path:w.path,sessionIds:[...w.sessionIds]}))
      if(!projectRemoteBindings({root,principal:entry.claim,snapshot:entry.projectSnapshot,workspaces:current}).some(g=>g.resource.kind==='session'&&g.resource.id===created.sessionId))throw denied()
      return created
      })
    })
  }
  if(projectModels){
    // Catalog-only phase: even internal agent calls may not dispatch a turn.
    if(!localText){
      ctx.tools.guard(()=> 'AYA_POWER_EXECUTION_NOT_READY')
      ctx.on('llm/stream',async function*(){throw Error('AYA_POWER_EXECUTION_NOT_READY')})
    }
    async function resolveProjectIdentity(sessionId){
      if(typeof sessionId!=='string'||!sessionId)return undefined
      const owners=[]
      for(const entry of peers.values()){
        if(projectNativeTask&&!guestText(entry.peer.principal)||!entry.projectSnapshot?.sessions.some(s=>s.id===sessionId))continue
        try{
          await authorize(entry.peer.principal,sessionId)
          const s=entry.projectSnapshot?.sessions.find(s=>s.id===sessionId&&s.state==='active')
          if(s)owners.push({kind:entry.claim.identityKind,id:entry.claim.subject,clientIp:entry.clientIp,plan:entry.claim.plan,projectScope:{projectId:s.projectId,workspaceId:s.workspaceId,sessionId:s.id}})
        }catch{/* no stale fallback */}
      }
      return owners.length===1?owners[0]:undefined
    }
    const registry=localText?installPublicExecution(ctx,resolveProjectIdentity,projectClient,{projectText:true}):registerPublicRelayAdapter(ctx,projectClient.relay)
    const denied=()=>Error('AYA_POWER_MODEL_DENIED')
    async function authorize(principal,sessionId){
      const entry=peers.get(idOf(principal))
      const live=()=>entry&&peers.get(idOf(principal))===entry&&entry.peer.principal===principal&&!entry.peer.signal.aborted&&entry.claim.expiresAt>Math.floor(Date.now()/1000)
      if(!live())throw denied()
      await entry.projectPending
      await refreshProject(entry,true)
      if(!live())throw denied()
      const rows=ctx.workspaceRegistry.list().map(w=>({id:w.id,path:w.path,sessionIds:[...w.sessionIds]}))
      const grants=projectRemoteBindings({root,principal:entry.claim,snapshot:entry.projectSnapshot,workspaces:rows})
      if(!grants.some(g=>g.resource.kind==='workspace')||sessionId!==undefined&&!grants.some(g=>g.resource.kind==='session'&&g.resource.id===sessionId))throw denied()
      const policy=await projectClient.policy({kind:entry.claim.identityKind,id:entry.claim.subject},entry.peer.signal)
      if(!live()||!policy||policy.plan!==entry.claim.plan)throw denied()
      return policy
    }
    ctx.on('aya-public/catalog-refresh',async(principal,next)=>{
      if(principal.kind!=='aya-user')return next()
      await authorize(principal)
      await registry.refresh()
      await authorize(principal)
      return true
    })
    ctx.on('aya-public/catalog',async(principal,catalog,next)=>{
      if(principal.kind!=='aya-user')return next()
      return publicCatalog(catalog,await authorize(principal))
    })
    ctx.on('aya-public/model-select',async(principal,request,next)=>{
      if(principal.kind!=='aya-user')return next()
      if(typeof request?.sessionId!=='string'||!request.sessionId)return false
      await authorize(principal,request.sessionId)
      await registry.refresh()
      if(!await ctx.llm.isModelInCatalog(request.provider,request.model))return false
      return allowedSelection(await authorize(principal,request.sessionId),request.provider,request.model)
    })
    if(projectNativeTask){
      ctx.on('file-upload/authorize',async(peer,request,next)=>{
        const principal=peer.principal
        if(principal.kind!=='aya-user')return next()
        if(principal.identityKind==='guest')return false
        const url=new URL(request.url)
        const id=url.searchParams.get('sessionId'),name=url.searchParams.get('name')
        const mediaType=url.searchParams.get('mediaType')
        const length=request.headers.get('content-length')
        if(!id||!length||!/^\d{1,7}$/.test(length)||Number(length)<1||Number(length)>2*1024*1024)return false
        if(mediaType===null
          ?!name||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(name)||name.includes('..')||!(/\.(pdf|docx|xlsx|txt|csv)$/i.test(name))
          :!['image/png','image/jpeg','image/webp'].includes(mediaType))return false
        try{
          const policy=await authorize(principal,id)
          return !peer.signal.aborted&&!request.signal.aborted&&policy.requestedCapabilities.includes('code-execution')&&policy.requestedCapabilities.includes('file-upload')
        }catch{return false}
      })
      const active=new Map()
      const settled=new EventEmitter({captureRejections:false})
      settled.setMaxListeners(0)
      ctx.on('aya-public/signed-prompt',async(principal,request,selection,attachments,signal,next)=>{
        if(principal.kind!=='aya-user')return next()
        const id=request.sessionId
        await peers.get(idOf(principal))?.projectPending
        if(guestText(principal)){
          if(!publicTextPrompt({sessionIds:[id]},request))throw Error('AYA_POWER_PROMPT_INVALID')
          const policy=await authorize(principal,id)
          await registry.refresh()
          const selected=await selection()
          if(!selected||!allowedSelection(policy,selected.provider,selected.model)||!await ctx.llm.isModelInCatalog(selected.provider,selected.model)){
            const model=defaultSelection(policy)
            if(!model||!await ctx.llm.isModelInCatalog(model.provider,model.model))throw denied()
            await selection(model)
          }
          return next()
        }
        const content=request.content
        if(request.mode!=='queue'||!Array.isArray(content)||content.length>32||content.some(part=>part?.type!=='file'&&part?.type!=='text'))throw Error('AYA_POWER_PROMPT_INVALID')
        const text=content.filter(part=>part.type==='text').map(part=>part.text).join('').trim()
        const webSearch=/^\/search\s+/.test(text)
        const prompt=webSearch?text.replace(/^\/search\s+/,'') : text
        const hasFiles=content.some(part=>part.type==='file')
        if(Buffer.byteLength(prompt)>16000||!prompt&&!hasFiles)throw Error('AYA_POWER_PROMPT_INVALID')
        const policy=await authorize(principal,id)
        if(principal.identityKind==='guest'&&hasFiles||!policy.requestedCapabilities?.includes('code-execution')||hasFiles&&!policy.requestedCapabilities.includes('file-upload')||webSearch&&!policy.requestedCapabilities.includes('web-search'))throw Error('AYA_POWER_TOOLS_DENIED')
        const selected=await selection()
        const current=await authorize(principal,id)
        signal.throwIfAborted()
        const model=selected&&allowedSelection(current,selected.provider,selected.model)?selected:defaultSelection(current)
        if(!model)throw denied()
        if(active.has(id))throw Error('AYA_POWER_WORKER_BUSY')
        const entry=peers.get(idOf(principal))
        if(entry?.peer.principal!==principal||!entry.assertion)throw Error('AYA_POWER_TASK_PEER_DENIED')
        const cancellation=new AbortController()
        const run={principal,cancellation}
        active.set(id,run)
        try{
          const files=hasFiles?await attachments():[]
          const task={taskId:request.requestId,sessionId:id,model:'harness:'+model.provider+'/'+model.model,prompt:prompt||'Use the attached files.',deliverFiles:current.requestedCapabilities.includes('file-create')?'auto':false,files,...(webSearch?{webSearch:true}:{})}
          signal.throwIfAborted()
          ctx.emit('api-session/status',id,true,task.taskId)
          const result=await projectClient.runPowerTask(entry.assertion,task,AbortSignal.any([signal,entry.peer.signal,cancellation.signal]))
          if(result.taskId!==task.taskId||result.state!=='worker-exited')throw denied()
          return {accepted:true}
        }finally{
          active.delete(id)
          settled.emit(id)
          ctx.emit('api-session/status',id,false)
        }
      })
      ctx.on('aya-public/signed-follow',async(principal,request,opening,signal,next)=>{
        if(principal.kind!=='aya-user')return next()
        await peers.get(idOf(principal))?.projectPending
        if(guestText(principal))return next()
        if(request.address?.kind!=='session')throw denied()
        const id=request.address.sessionId
        const entry=peers.get(idOf(principal))
        if(entry?.peer.principal!==principal)throw denied()
        const stop=AbortSignal.any([signal,entry.peer.signal])
        return (async function*(){
          const updates=eventIterator(settled,id,{signal:stop})
          // A pre-upgrade guest can reopen a session with genuine public text turns.
          // Keep its immutable prefix visible. New events come only from the private Host.
          let prefix=[],turnOffset=0
          const read=async()=>{
            while(!stop.aborted){
              await authorize(principal,id)
              try{
                const data=await projectClient.readPowerPresentation(entry.assertion,id,stop)
                if(data.sessionId!==id||!Array.isArray(data.records)||data.records.some((record,index)=>record?.type!=='event'||record.event?.seq!==index))throw denied()
                if(!prefix.length)return data.records
                return prefix.concat(data.records.map(({event})=>({type:'event',event:{...event,
                  seq:prefix.length+event.seq,data:Number.isInteger(event.data.turn)
                    ?{...event.data,turn:event.data.turn+turnOffset}:event.data}})))
              }catch(error){
                if(error?.status!==409||!active.has(id))throw error
                await updates.next()
              }
            }
            stop.throwIfAborted()
          }
          try{
            let local
            for await(const frame of opening()){local=frame;break}
            if(local?.type!=='snapshot')throw denied()
            if(principal.identityKind==='guest'&&local.records.some(r=>r.event?.type==='user/message')){
              const end=local.records.findLastIndex(r=>r.event?.type==='turn/end')
              if(end>=0){
                prefix=local.records.slice(0,end+1)
                turnOffset=prefix[end].event.data.turn
              }
            }
            const records=await read()
            let cursor=records.length-1
            const lastPrompt=records.findLast(record=>record.event.type==='user/message')
            yield {type:'snapshot',header:local.header,cursor,records,hasMore:false,...(request.assistantStream===true?{assistantStream:{revision:0}}:{}),projections:{asOfSeq:cursor,values:{...(typeof local.projections?.values?.title==='string'?{title:local.projections.values.title}:{}),...(lastPrompt?{sessionListMetadata:{blank:false,lastPromptAt:lastPrompt.event.time}}:{})}}}
            for await(const _ of updates){
              const snapshot=await read()
              if(snapshot.length<cursor+1)throw denied()
              for(const event of snapshot.slice(cursor+1))yield event
              cursor=snapshot.length-1
            }
          }finally{await updates.return()}
        })()
      })
      ctx.on('aya-public/signed-cancel',async(principal,request,next)=>{
        if(principal.kind!=='aya-user'||guestText(principal))return next()
        await authorize(principal,request.sessionId)
        const run=active.get(request.sessionId)
        if(run?.principal!==principal)throw denied()
        run.cancellation.abort()
        return {accepted:true}
      })
    }
    if(localText){
      ctx.on('aya-public/prompt',async(principal,request,signal,next)=>{
        if(principal.kind!=='aya-user')return next()
        if(projectNativeTask&&!guestText(principal))return false
        if(!publicTextPrompt({sessionIds:[request?.sessionId]},request))return false
        const policy=await authorize(principal,request.sessionId)
        await registry.refresh()
        signal.throwIfAborted()
        const current=await authorize(principal,request.sessionId)
        return policy.plan===current.plan&&typeof current.remaining==='number'&&current.remaining>0
      })
      ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{
        const current=await next()
        if(!context.session)return current
        const identity=await resolveProjectIdentity(context.session.id)
        if(!identity)throw denied()
        const policy=await projectClient.policy({kind:identity.kind,id:identity.id},context.signal)
        if(policy?.plan!==identity.plan)throw denied()
        return {...current,sections:[...current.sections.filter(s=>s.name!=='aya:global'&&s.name!=='aya:plan'),...publicPromptSections(policy),
          ...(identity.kind==='guest'?[{name:'aya:text-only',order:21,text:'No tools or filesystem are available in this text session. Provide complete runnable code inline when requested. Do not claim to create files or emit tool markers.',interpolate:false}]:[])]}
      })
      ctx.on('aya-public/output-limit',async(sessionId,signal,next)=>{
        const identity=await resolveProjectIdentity(sessionId)
        if(!identity)throw denied()
        const policy=await projectClient.policy({kind:identity.kind,id:identity.id},signal)
        if(policy?.plan!==identity.plan||!Number.isSafeInteger(policy.maxOutputTokens)||policy.maxOutputTokens<1||policy.maxOutputTokens>32768)throw denied()
        return policy.maxOutputTokens
      })
    }
  }
  if(execution){
    const client=createNativePolicyClient()
    const entryFor=principal=>{const entry=peers.get(idOf(principal));return entry?.peer.principal===principal?entry:undefined}
    function resolveIdentity(sessionId){
      if(typeof sessionId!=='string'||!sessionId)return undefined
      const workspaces=ctx.workspaceRegistry.list().filter(w=>w.sessionIds.includes(sessionId))
      if(workspaces.length!==1)return undefined
      for(const entry of peers.values()){
        if(entry.peer.signal.aborted||entry.claim.expiresAt<=Math.floor(Date.now()/1000))continue
        if(publicWorkspacePath(root,entry.claim)===workspaces[0].path)return {kind:entry.claim.identityKind,id:entry.claim.subject,clientIp:entry.clientIp}
      }
    }
    const registry=installPublicExecution(ctx,resolveIdentity,client)
    installPublicSessionHooks(ctx,root,entryFor,client,registry?.refresh)
    ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{
      const current=await next()
      if(!context.session)return current
      const identity=resolveIdentity(context.session.id)
      if(!identity)throw Error('AYA_NATIVE_SESSION_DENIED')
      const policy=await client.policy({kind:identity.kind,id:identity.id},context.signal)
      return {...current,sections:[...current.sections.filter(s=>s.name!=='aya:global'&&s.name!=='aya:plan'),...publicPromptSections(policy)]}
    })
    ctx.on('aya-public/output-limit',async(sessionId,signal,next)=>{
      const identity=resolveIdentity(sessionId)
      if(!identity)throw Error('AYA_NATIVE_SESSION_DENIED')
      const policy=await client.policy({kind:identity.kind,id:identity.id},signal)
      if(!Number.isSafeInteger(policy?.maxOutputTokens)||policy.maxOutputTokens<1||policy.maxOutputTokens>32768)throw Error('AYA_NATIVE_OUTPUT_LIMIT')
      return policy.maxOutputTokens
    })
  }
  // Keep the original 30-second signed assertion verification. A foreground
  // page renews its Peer using fresh proxy admission; each upgraded socket
  // independently expires at its own signed assertion, even if another tab
  // continues to renew the same identity. Native reconnect then re-authenticates.
  ctx.inject(['webServer'], webCtx=>{
    const path='/_aya_lease_v1'
    const sockets=new Map()
    const dispose=webCtx.webServer.register({
      kind:'exact',path,auth:'required',handler(req,res,peer){
        const principal=peer?.principal
        const entry=principal?.kind==='aya-user'?peers.get(idOf(principal)):undefined
        const nonce=req.headers['x-aya-page-lease']
        const ok=req.method==='GET'&&entry?.peer===peer&&!peer?.signal.aborted&&
          typeof nonce==='string'&&nonce===entry?.nonce
        res.writeHead(ok?204:req.method!=='GET'?405:409,{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
        res.end()
      }
    })
    webCtx.effect(()=>()=>{
      dispose()
      for(const [socket,timer] of sockets){clearTimeout(timer);socket.destroy()}
      sockets.clear()
    },'aya-public: lease route and sockets')
    webCtx.on('webserver/index-inject',(table,peer)=>{
      const principal=peer?.principal
      if(principal?.kind!=='aya-user')return
      const entry=peers.get(idOf(principal))
      if(entry?.peer!==peer)return
      const nonce=JSON.stringify(entry.nonce)
      table.push({kind:'script',placement:'body',text:
        "(function(){let busy=false,stopped=false,timer;const nonce="+nonce+
        ";function stop(){stopped=true;clearTimeout(timer);const b=document.createElement('button');b.textContent='Reconnect AYA SOFIA';b.style.cssText='position:fixed;z-index:2147483647;bottom:12px;right:12px;padding:12px;background:#fff;color:#111;border:1px solid #777;border-radius:8px';b.onclick=function(){location.reload()};document.body.append(b)}"+
        "async function refresh(){if(stopped||busy)return;busy=true;clearTimeout(timer);try{const r=await fetch('/aya-public-harness/_aya_lease_v1',{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'manual',headers:{'X-AYA-Page-Lease':nonce},signal:AbortSignal.timeout(5000)});if(r.status===401||r.status===403||r.status===409||r.type==='opaqueredirect'){stop();return}if(r.status!==204)throw Error('lease unavailable')}catch{}finally{busy=false;if(!stopped)timer=setTimeout(refresh,"+(projectRead?2000:8000)+")}}"+
        "document.addEventListener('visibilitychange',function(){if(!document.hidden)refresh()});window.addEventListener('online',refresh);refresh()})()"
      })
    })
    webCtx.on('webserver/upgrade',async(req,socket,head,peer,next)=>{
      if(peer?.principal?.kind!=='aya-user')return next()
      const claim=verifyPublicAssertion(req.headers['x-aya-harness-assertion'],key)
      if(!claim||idOf(claim)!==idOf(peer.principal)||claim.plan!==peer.principal.plan){socket.destroy();return}
      const timer=setTimeout(()=>socket.destroy(),Math.max(0,claim.expiresAt*1000-Date.now()))
      timer.unref()
      sockets.set(socket,timer)
      socket.once('close',()=>{clearTimeout(timer);sockets.delete(socket)})
      try{await next()}catch{socket.destroy()}
    })
  })
  ctx.connection.authentication.register({
    authenticate(request){
      if(request.signal?.aborted||request.socket?.destroyed)return undefined
      const h=request.headers
      const token=h instanceof Headers?h.get('x-aya-harness-assertion'):h?.['x-aya-harness-assertion']
      const claim=verifyPublicAssertion(token,key)
      if(!claim)return undefined
      const clientIp=claim.clientIp
      if((execution||localText)&&claim.identityKind==='guest'&&!clientIp)return undefined
      const id=idOf(claim)
      let entry=peers.get(id)
      if(entry&&entry.claim.plan!==claim.plan&&claim.expiresAt<=entry.claim.expiresAt){drop(id,entry);return undefined}
      if(entry&&(entry.peer.signal.aborted||entry.claim.plan!==claim.plan)){drop(id,entry);entry=undefined}
      if(!entry){
        if(peers.size>=128)return undefined
        const principal=Object.freeze({kind:'aya-user',identityKind:claim.identityKind,subject:claim.subject,plan:claim.plan})
        // The native browser needs the gateway readiness stream. The gateway's
        // independent owner check forbids non-owner waterfall answers; broadcasts
        // still require event-specific resource grants (none are added here).
        entry={peer:ctx.connection.createPeer({principal,interactions:'answer'}),claim,timer:undefined,nonce:randomBytes(16).toString('hex')}
        peers.set(id,entry)
      }
      // Older still-valid requests may not shorten an existing lease.
      if(claim.expiresAt>=entry.claim.expiresAt){entry.claim=claim;entry.clientIp=clientIp;if(projectBootstrap)entry.assertion=token}
      clearTimeout(entry.timer)
      const current=entry
      entry.timer=setTimeout(()=>drop(id,current),Math.max(0,entry.claim.expiresAt*1000-Date.now()))
      entry.timer.unref()
      if(projectRead)refreshProject(entry)
      return entry.peer
    },
  })
}
