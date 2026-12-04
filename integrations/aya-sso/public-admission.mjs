import { createPublicKey } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { verifyPublicAssertion } from './public-assertion.mjs'
import { publicWorkspaceBindings, ensurePublicWorkspace } from './public-workspace-policy.mjs'

export const name = 'aya-public-admission'
export const inject = ['connection','connection.authentication','remoteAccess','workspaceRegistry']

/** Read-only integration pilot. Deliberately not mounted in the existing owner
 * Host. A later restricted public profile must disable native token/owner auth,
 * provision workspaces and pass actual transport and execution isolation QA. */
export function apply(ctx) {
  if(process.env.AYA_HARNESS_PUBLIC_READ_PILOT !== 'true') throw Error('AYA_PUBLIC_PILOT_DISABLED')
  const root=process.env.AYA_HARNESS_PUBLIC_WORKSPACE_ROOT
  const encoded=process.env.AYA_HARNESS_SSO_PUBLIC_KEY_B64
  if(!root||!isAbsolute(root)||!encoded) throw Error('AYA_PUBLIC_CONFIG_INVALID')
  const key=createPublicKey({key:Buffer.from(encoded,'base64'),format:'der',type:'spki'})
  if(key.asymmetricKeyType!=='ed25519') throw Error('AYA_PUBLIC_CONFIG_INVALID')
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
      return publicWorkspaceBindings(root,entry.claim,workspaces)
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
  ctx.connection.authentication.register({
    authenticate(request){
      if(request.signal?.aborted||request.socket?.destroyed)return undefined
      const h=request.headers
      const token=h instanceof Headers?h.get('x-aya-harness-assertion'):h?.['x-aya-harness-assertion']
      const claim=verifyPublicAssertion(token,key)
      if(!claim)return undefined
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
      if(claim.expiresAt>=entry.claim.expiresAt)entry.claim=claim
      clearTimeout(entry.timer)
      const current=entry
      entry.timer=setTimeout(()=>drop(id,current),Math.max(0,entry.claim.expiresAt*1000-Date.now()))
      entry.timer.unref()
      return entry.peer
    },
  })
}
