import { createPublicKey } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isIP } from 'node:net'
import { verifyPublicAssertion } from './public-assertion.mjs'
import { publicWorkspaceBindings, ensurePublicWorkspace, publicWorkspacePath } from './public-workspace-policy.mjs'

import { createNativePolicyClient, installPublicExecution } from './public-execution.mjs'
import { installPublicSessionHooks, publicPromptSections } from './public-session-policy.mjs'

export const name = 'aya-public-admission'
export const inject = ['connection','connection.authentication','remoteAccess','workspaceRegistry',...(process.env.AYA_HARNESS_PUBLIC_EXECUTION_PILOT==='true'?['llm','tools','systemPrompt']:[])]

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
  const peers=new Map()
  const idOf=p=>JSON.stringify([p.identityKind,p.subject])
  function drop(id,entry){
    if(peers.get(id)!==entry)return
    peers.delete(id)
    clearTimeout(entry.timer)
    ctx.remoteAccess.invalidate(entry.peer.principal)
    void entry.peer.dispose().catch(()=>undefined)
  }
  ctx.effect(()=>()=>{for(const [id,entry] of peers)drop(id,entry)},'aya-public: peer lifetime')
  ctx.remoteAccess.registerPolicy('aya-user',{
    bindings(principal){
      const entry=peers.get(idOf(principal))
      if(!entry||entry.peer.principal.plan!==principal.plan||entry.peer.signal.aborted)return []
      const workspaces=ctx.workspaceRegistry.list().map(w=>({id:w.id,path:w.path,sessionIds:[...w.sessionIds]}))
      return publicWorkspaceBindings(root,entry.claim,workspaces,Math.floor(Date.now()/1000),execution)
    },
  })
  ctx.on('aya-public/workspace', async (principal,signal,next)=>{
    if(principal.kind!=='aya-user')return next()
    const entry=peers.get(idOf(principal))
    if(!entry||entry.peer.principal!==principal||entry.peer.signal.aborted||entry.claim.expiresAt<=Math.floor(Date.now()/1000))return undefined
    const workspace=await ensurePublicWorkspace(root,principal,ctx.workspaceRegistry,signal)
    if(entry.peer.signal.aborted||peers.get(idOf(principal))!==entry)return undefined
    ctx.remoteAccess.invalidate(principal)
    return workspace
  })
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
    installPublicSessionHooks(ctx,root,entryFor,client)
    installPublicExecution(ctx,resolveIdentity,client)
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
  ctx.connection.authentication.register({
    authenticate(request){
      if(request.signal?.aborted||request.socket?.destroyed)return undefined
      const h=request.headers
      const token=h instanceof Headers?h.get('x-aya-harness-assertion'):h?.['x-aya-harness-assertion']
      const claim=verifyPublicAssertion(token,key)
      if(!claim)return undefined
      // This header must be overwritten by the trusted private ingress, never forwarded from a browser.
      const forwarded=h instanceof Headers?h.get('x-aya-native-client-ip'):h?.['x-aya-native-client-ip']
      const clientIp=typeof forwarded==='string'&&isIP(forwarded)?forwarded:undefined
      if(execution&&claim.identityKind==='guest'&&!clientIp)return undefined
      const id=idOf(claim)
      let entry=peers.get(id)
      if(entry&&entry.claim.plan!==claim.plan&&claim.expiresAt<=entry.claim.expiresAt){drop(id,entry);return undefined}
      if(entry&&(entry.peer.signal.aborted||entry.claim.plan!==claim.plan)){drop(id,entry);entry=undefined}
      if(!entry){
        if(peers.size>=128)return undefined
        const principal=Object.freeze({kind:'aya-user',identityKind:claim.identityKind,subject:claim.subject,plan:claim.plan})
        entry={peer:ctx.connection.createPeer({principal,interactions:'none'}),claim,timer:undefined}
        peers.set(id,entry)
      }
      // Older still-valid requests may not shorten an existing lease.
      if(claim.expiresAt>=entry.claim.expiresAt){entry.claim=claim;entry.clientIp=clientIp}
      clearTimeout(entry.timer)
      const current=entry
      entry.timer=setTimeout(()=>drop(id,current),Math.max(0,entry.claim.expiresAt*1000-Date.now()))
      entry.timer.unref()
      return entry.peer
    },
  })
}
