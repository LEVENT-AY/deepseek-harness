import { createHash } from 'node:crypto'
import { join, resolve, isAbsolute, basename } from 'node:path'
import { mkdir, lstat, realpath } from 'node:fs/promises'

const GLOBAL = Object.freeze({ name:'aya-public-global-read', resource:'global', actions:Object.freeze(['workspace/initializeDefault','workspace/follow','session/list','session/control']) })
const BOOTSTRAP = Object.freeze({name:'aya-public-bootstrap',resource:'global',actions:Object.freeze(['workspace/initializeDefault','workspace/follow','session/list','session/control'])})
const WORKSPACE = Object.freeze({ name:'aya-public-workspace-read', resource:'workspace', actions:Object.freeze(['workspace/follow']) })
const SESSION = Object.freeze({ name:'aya-public-session-read', resource:'session', actions:Object.freeze(['workspace/follow','session/list','session/control','session/events','session/page','session/follow','session/projections','session/observeProjections','session/observeEvent','session/state','session/observeState']) })

/** Host-owned path; never uses a browser path or a plan as identity. */
export function publicWorkspacePath(root, principal) {
  if (!isAbsolute(root) || principal?.kind !== 'aya-user' ||
      !['guest','account'].includes(principal.identityKind) ||
      typeof principal.subject !== 'string' || principal.subject.length < 1 ||
      principal.subject.length > 128) throw new Error('AYA_PUBLIC_IDENTITY_INVALID')
  return join(resolve(root), createHash('sha256').update(JSON.stringify([principal.identityKind,principal.subject])).digest('hex'))
}

/** Only read grants on the one trusted workspace. No credentials, attachments,
 * settings, arbitrary paths, writes, model selection or execution. Use only in
 * a separate restricted public Host after storage isolation checks. */
export function publicWorkspaceBindings(root, principal, workspaces, now=Math.floor(Date.now()/1000), execution=false) {
  if (!Number.isSafeInteger(principal?.expiresAt) || principal.expiresAt <= now) return []
  const expected=publicWorkspacePath(root,principal)
  const owned=workspaces.filter(w=>w.path===expected)
  if(owned.length===0) return [{role:BOOTSTRAP,resource:{kind:'global'}}]
  if(owned.length!==1) return []
  const workspace=owned[0]
  if(typeof workspace.id!=='string'||!workspace.id||!Array.isArray(workspace.sessionIds)) return []
  const ids=[...new Set(workspace.sessionIds)]
  if(ids.some(id=>typeof id!=='string'||!id)) return []
  const extend=(role,actions)=>execution?{...role,actions:[...role.actions,...actions]}:role
  return [
    {role:extend(GLOBAL,['session/create','session/modelCatalog']),resource:{kind:'global'}},
    {role:extend(WORKSPACE,['session/create']),resource:{kind:'workspace',id:workspace.id}},
    ...ids.map(id=>({role:extend(SESSION,['session/create','session/prompt','session/selectModel','session/cancel','session/rename']),resource:{kind:'session',id}})),
  ]
}

/** Provision only under a deployment-owned canonical root. Existing symlink
 * directories are rejected; the native registry persists the membership. */
export async function ensurePublicWorkspace(root,principal,registry,signal){
 signal?.throwIfAborted()
 const path=publicWorkspacePath(root,principal)
 if(await realpath(root)!==resolve(root)||!(await lstat(root)).isDirectory())throw Error('AYA_PUBLIC_ROOT_INVALID')
 try{await mkdir(path,{mode:0o700})}catch(e){if(e?.code!=='EEXIST')throw e}
 const stat=await lstat(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||await realpath(path)!==path)throw Error('AYA_PUBLIC_WORKSPACE_INVALID')
 signal?.throwIfAborted()
 const workspace=await registry.create(path,'AYA '+basename(path).slice(0,16))
 if(workspace.path!==path)throw Error('AYA_PUBLIC_WORKSPACE_INVALID')
 return workspace
}
