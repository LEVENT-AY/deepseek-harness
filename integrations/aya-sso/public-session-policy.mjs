import { publicWorkspacePath } from './public-workspace-policy.mjs'

export function ownedWorkspace(root,principal,registry){
 const path=publicWorkspacePath(root,principal)
 const matches=registry.list().filter(w=>w.path===path)
 if(matches.length!==1)return undefined
 return matches[0]
}
export function allowedSelection(policy,provider,model){
 return typeof provider==='string'&&typeof model==='string'&&Array.isArray(policy?.models)&&policy.models.includes('harness:'+provider+'/'+model)
}
export function defaultSelection(policy){
 const id=policy?.defaultModel
 if(typeof id!=='string'||!id.startsWith('harness:'))return undefined
 const slash=id.indexOf('/',8)
 if(slash<9)return undefined
 const selection={provider:id.slice(8,slash),model:id.slice(slash+1)}
 return allowedSelection(policy,selection.provider,selection.model)?selection:undefined
}
export function publicCatalog(catalog,policy){
 const groups=catalog.groups.map(g=>({...g,models:g.models.filter(m=>allowedSelection(policy,g.id,m.id)).map(m=>({...m,name:policy.modelLabels?.['harness:'+g.id+'/'+m.id]||m.name}))})).filter(g=>g.models.length)
 const d=defaultSelection(policy)
 const selection=d&&groups.some(g=>g.id===d.provider&&g.models.some(m=>m.id===d.model))?d:groups.length?{provider:groups[0].id,model:groups[0].models[0].id}:undefined
 if(!selection)return undefined
 return {default:selection,groups,routableProviders:groups.map(g=>g.id),failures:[]}
}
/** Force native workspace and a fixed restricted preset. Never accept a caller's
 * directory, arbitrary session identity, or alternate agent preset. */
export function publicSessionRequest(workspace,request,policy){
 if(!workspace||request.cwd!==undefined||request.workspaceId!==undefined&&request.workspaceId!==workspace.id||request.sessionId!==undefined&&!workspace.sessionIds.includes(request.sessionId))return undefined
 if(request.agentPreset!==undefined&&request.agentPreset!=='aya-public-text')return undefined
 const selection=defaultSelection(policy)
 if(!selection)return undefined
 return {request:{workspaceId:workspace.id,agentPreset:'aya-public-text',...(request.sessionId===undefined?{}:{sessionId:request.sessionId})},selection}
}
export function publicTextPrompt(workspace,request){
 if(!workspace?.sessionIds.includes(request.sessionId)||!Array.isArray(request.content)||request.content.length<1||request.content.length>32)return false
 let bytes=0
 for(const p of request.content){if(p?.type!=='text'||typeof p.text!=='string')return false;bytes+=Buffer.byteLength(p.text,'utf8');if(bytes>16000)return false}
 return bytes>0&&request.content.some(p=>p.text.trim().length>0)
}

// Some providers return a textual file-write control marker and then stop.
// Never execute model text or report this as a successfully completed turn.
export async function* checkedCompletion(chunks){
 let tail=''
 for await(const chunk of chunks){
  if(chunk.type==='block-end'&&chunk.block?.type==='text')tail=(tail+chunk.block.text.trimEnd()).slice(-32)
  if(chunk.type==='finish'&&chunk.reason?.kind==='stop'&&/(?:^|\n)\s*<\|(?:write_src\|>)?$/.test(tail))throw Error('AYA_INCOMPLETE_FILE_RESPONSE')
  yield chunk
 }
}

/** Read the policy at assembly time; names stay stable across admin edits. */
export function publicPromptSections(policy){
 if(!policy||typeof policy.globalSystemPrompt!=='string'||typeof policy.planSystemPrompt!=='string'||policy.globalSystemPrompt.length>12000||policy.planSystemPrompt.length>12000)throw Error('AYA_NATIVE_POLICY_DENIED')
 return [
  {name:'aya:global',order:10,text:policy.globalSystemPrompt,interpolate:false},
  {name:'aya:plan',order:20,text:policy.planSystemPrompt,interpolate:false},
 ]
}
export function installPublicSessionHooks(ctx,root,entryFor,client,refresh){
 const live=principal=>{const entry=entryFor(principal);if(!entry||entry.peer.signal.aborted||entry.claim.expiresAt<=Math.floor(Date.now()/1000))throw Error('AYA_NATIVE_IDENTITY_DENIED');return entry}
 const identity=principal=>({kind:principal.identityKind,id:principal.subject})
 const owned=principal=>ownedWorkspace(root,principal,ctx.workspaceRegistry)
 const policy=async(principal,signal)=>{live(principal);const p=await client.policy(identity(principal),signal);live(principal);if(!p)throw Error('AYA_NATIVE_POLICY_DENIED');return p}
 const refreshLive=async principal=>{live(principal);if(refresh)await refresh();live(principal)}
 ctx.on('aya-public/catalog-refresh',async(principal,next)=>{
  if(principal.kind!=='aya-user')return next()
  await refreshLive(principal);return true
 })
 ctx.on('aya-public/session-create',async(principal,request,next)=>{
  if(principal.kind!=='aya-user')return next()
  await refreshLive(principal)
  const admitted=publicSessionRequest(owned(principal),request,await policy(principal))
  if(refresh&&admitted&&!await ctx.llm.isModelInCatalog(admitted.selection.provider,admitted.selection.model))return undefined
  live(principal);return admitted
 })
 ctx.on('aya-public/catalog',async(principal,catalog,next)=>{
  if(principal.kind!=='aya-user')return next()
  return publicCatalog(catalog,await policy(principal))
 })
 ctx.on('aya-public/model-select',async(principal,request,next)=>{
  if(principal.kind!=='aya-user')return next()
  if(!owned(principal)?.sessionIds.includes(request.sessionId))return false
  await refreshLive(principal)
  if(!allowedSelection(await policy(principal),request.provider,request.model))return false
  const available=!refresh||await ctx.llm.isModelInCatalog(request.provider,request.model)
  live(principal);return available
 })
 ctx.on('aya-public/prompt',async(principal,request,signal,next)=>{
  if(principal.kind!=='aya-user')return next()
  if(!publicTextPrompt(owned(principal),request))return false
  await refreshLive(principal)
  const p=await policy(principal,signal)
  return typeof p.remaining==='number'&&p.remaining>0
 })
}
