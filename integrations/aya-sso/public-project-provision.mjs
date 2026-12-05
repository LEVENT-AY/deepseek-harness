// V21 candidate: trusted control-plane workspace provisioning only.
// No public route, no grants, no execution. A durable pending reservation must
// already be authorized by AYA; never pass browser-supplied paths or records.
import {mkdir,lstat,realpath} from 'node:fs/promises'
import {isAbsolute,resolve,join} from 'node:path'
import {projectStorageKey} from './public-project-policy.mjs'

const nativeId=id=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id)
export async function provisionProjectWorkspace({root,principal,reservation,registry,signal,now=Math.floor(Date.now()/1000)}){
 signal?.throwIfAborted()
 if(principal?.kind!=='aya-user'||!['account','guest'].includes(principal.identityKind)||
   typeof principal.subject!=='string'||!principal.subject||principal.subject.length>128||
   !Number.isSafeInteger(principal.expiresAt)||principal.expiresAt<=now||
   principal.identityKind==='guest'&&!/^[a-f0-9]{48}$/.test(principal.subject)||
   !reservation||reservation.state!=='pending'||reservation.ownerKind!==principal.identityKind||
   reservation.ownerId!==principal.subject||Object.keys(reservation).sort().join(',')!=='id,ownerId,ownerKind,state')
  throw Error('AYA_PROJECT_RESERVATION_DENIED')
 const storageKey=projectStorageKey(reservation.ownerKind,reservation.ownerId,reservation.id)
 if(typeof root!=='string'||!isAbsolute(root)||await realpath(root)!==resolve(root))throw Error('AYA_PROJECT_ROOT_INVALID')
 const rootStat=await lstat(root)
 if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||(rootStat.mode&0o022)!==0)throw Error('AYA_PROJECT_ROOT_INVALID')
 const path=join(resolve(root),storageKey)
 try{await mkdir(path,{mode:0o700})}catch(e){if(e?.code!=='EEXIST')throw e}
 const stat=await lstat(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||await realpath(path)!==path||
   (stat.mode&0o077)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())
  throw Error('AYA_PROJECT_WORKSPACE_INVALID')
 const matches=registry.list().filter(w=>w.path===path)
 if(matches.length>1)throw Error('AYA_PROJECT_REGISTRY_CONFLICT')
 signal?.throwIfAborted()
 // Native create serializes mutations and reuses the exact canonical path.
 const w=await registry.create(path,'AYA '+reservation.id.slice(0,8))
 const final=registry.list().filter(row=>row.path===path||row.id===w?.id)
 if(!nativeId(w?.id)||w.path!==path||final.length!==1||final[0].id!==w.id||final[0].path!==path)
  throw Error('AYA_PROJECT_REGISTRY_CONFLICT')
 signal?.throwIfAborted()
 // AYA must atomically finalize the reservation after this result. On failure
 // retry the same project ID; do not delete an existing workspace or activate it.
 return {projectId:reservation.id,workspaceId:w.id,storageKey}
}
