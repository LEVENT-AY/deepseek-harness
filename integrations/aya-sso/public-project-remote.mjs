// Read-only native RemoteAccess bindings from an authoritative project snapshot.
// Native session mutations require a fresh, uniquely scoped registration.
import {admitProjectAction,projectStorageKey} from './public-project-policy.mjs'
import {join,isAbsolute,resolve} from 'node:path'
const globalRole=Object.freeze({name:'aya-project-global-read',resource:'global',actions:Object.freeze(['workspace/follow','session/list','session/control'])})
const bootstrapRole=Object.freeze({name:'aya-project-bootstrap',resource:'global',actions:Object.freeze(['workspace/initializeDefault','workspace/follow','session/list','session/control'])})
const workspaceRole=Object.freeze({name:'aya-project-workspace-read',resource:'workspace',actions:Object.freeze(['workspace/follow'])})
const sessionRole=Object.freeze({name:'aya-project-session-read',resource:'session',actions:Object.freeze(['workspace/follow','session/list','session/control','session/events','session/page','session/follow','session/projections','session/observeProjections','session/observeEvent','session/state','session/observeState'])})
// A synchronous snapshot is accepted only for the current verified peer and
// its short lease. Revocation must invalidate the source and RemoteAccess.
export function projectRemoteBindings({root,principal,snapshot,workspaces,bootstrap=false,sessionProvision=false,projectModels=false,projectText=false,projectNativeTask=false,now=Math.floor(Date.now()/1000)}){
 if(typeof root!=='string'||!isAbsolute(root)||!principal||!snapshot||!Number.isSafeInteger(principal.expiresAt)||principal.expiresAt<=now||
 !Number.isSafeInteger(snapshot.validUntil)||snapshot.validUntil<=now||
 snapshot.ownerKind!==principal.identityKind||snapshot.ownerId!==principal.subject||snapshot.plan!==principal.plan||
 !Array.isArray(snapshot.projects)||!Array.isArray(snapshot.sessions)||!Array.isArray(snapshot.artifacts)||!Array.isArray(workspaces))return []
 if(bootstrap&&snapshot.projects.length===0&&snapshot.sessions.length===0&&snapshot.artifacts.length===0)return [{role:bootstrapRole,resource:{kind:'global'}}]
 const extend=role=>{
  const actions=[...role.actions]
  if(sessionProvision)actions.push('session/create')
  if(projectModels&&sessionProvision&&role.resource==='global')actions.push('session/modelCatalog')
  if(projectModels&&sessionProvision&&role.resource==='session')actions.push('session/selectModel')
  if((projectText||projectNativeTask)&&projectModels&&sessionProvision&&role.resource==='session')actions.push('session/prompt','session/cancel')
  if(projectNativeTask&&role.resource==='session')actions.push('event:api-session/status','session/rename')
  if(projectNativeTask&&principal.identityKind==='account'&&snapshot.fileUpload===true)actions.push('fileUploads/upload')
  return {...role,actions}
 }
 const bindings=[]
 for(const project of snapshot.projects){
  const scope=admitProjectAction({...snapshot,principal,request:{action:'project/read',projectId:project?.id},now})
  if(!scope)continue
  const expected=join(resolve(root),projectStorageKey(project.ownerKind,project.ownerId,project.id))
  const matches=workspaces.filter(w=>w?.id===scope.workspaceId)
  if(matches.length!==1||matches[0].path!==expected||workspaces.filter(w=>w?.path===expected).length!==1||!Array.isArray(matches[0].sessionIds))continue
  const w=matches[0]
  bindings.push({role:extend(workspaceRole),resource:{kind:'workspace',id:w.id}})
  for(const session of snapshot.sessions){
   if(session?.projectId!==project.id||!w.sessionIds.includes(session.id)||workspaces.filter(v=>Array.isArray(v?.sessionIds)&&v.sessionIds.includes(session.id)).length!==1)continue
   const sessionScope=admitProjectAction({...snapshot,principal,request:{action:'session/read',projectId:project.id,sessionId:session.id},now})
   if(sessionScope)bindings.push({role:extend(sessionRole),resource:{kind:'session',id:session.id}})
  }
 }
 return bindings.length?[{role:extend(globalRole),resource:{kind:'global'}},...bindings]:[]
}
