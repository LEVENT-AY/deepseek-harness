import { createHash } from 'node:crypto'
import { join, resolve, isAbsolute } from 'node:path'

const GLOBAL = Object.freeze({ name:'aya-public-global-read', resource:'global', actions:Object.freeze(['workspace/follow','session/list','session/control']) })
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
export function publicWorkspaceBindings(root, principal, workspaces, now=Math.floor(Date.now()/1000)) {
  if (!Number.isSafeInteger(principal?.expiresAt) || principal.expiresAt <= now) return []
  const expected=publicWorkspacePath(root,principal)
  const owned=workspaces.filter(w=>w.path===expected)
  if(owned.length!==1) return []
  const workspace=owned[0]
  if(typeof workspace.id!=='string'||!workspace.id||!Array.isArray(workspace.sessionIds)) return []
  const ids=[...new Set(workspace.sessionIds)]
  if(ids.some(id=>typeof id!=='string'||!id)) return []
  return [
    {role:GLOBAL,resource:{kind:'global'}},
    {role:WORKSPACE,resource:{kind:'workspace',id:workspace.id}},
    ...ids.map(id=>({role:SESSION,resource:{kind:'session',id}})),
  ]
}
