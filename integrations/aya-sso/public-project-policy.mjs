// Draft control-plane ownership contract. Not wired to public routes.
// All records and capabilities must come from authenticated server-side stores.
import { createHash } from 'node:crypto'
const projectIdPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const nativeIdPattern=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const validNative=id=>typeof id==='string'&&nativeIdPattern.test(id)
const validProject=id=>typeof id==='string'&&projectIdPattern.test(id)
const actions=new Set(['project/read','session/read','session/run','session/cancel','artifact/read'])
function live(p,now){
 return p?.kind==='aya-user'&&['account','guest'].includes(p.identityKind)&&typeof p.subject==='string'&&p.subject.length>0&&p.subject.length<=128&&Number.isSafeInteger(p.expiresAt)&&p.expiresAt>now
}
function only(rows,match){const found=rows.filter(match);return found.length===1?found[0]:undefined}
export function projectStorageKey(ownerKind,ownerId,projectId){
 if(!['account','guest'].includes(ownerKind)||typeof ownerId!=='string'||!ownerId||ownerId.length>128||!validProject(projectId))throw Error('AYA_PROJECT_INVALID')
 return createHash('sha256').update(JSON.stringify(['aya-project-v1',ownerKind,ownerId,projectId])).digest('hex')
}
export function admitProjectAction({principal,request,projects,sessions,artifacts,capabilities,now=Math.floor(Date.now()/1000)}){
 if(!live(principal,now)||!request||!actions.has(request.action)||!validProject(request.projectId)||!Array.isArray(projects)||!Array.isArray(sessions)||!Array.isArray(artifacts))return undefined
 const keys=request.action==='project/read'?['action','projectId']:request.action==='artifact/read'?['action','projectId','sessionId','artifactId']:['action','projectId','sessionId']
 if(Object.keys(request).length!==keys.length||keys.some(k=>!Object.hasOwn(request,k)))return undefined
 const project=only(projects,p=>p?.id===request.projectId)
 if(!project||project.ownerKind!==principal.identityKind||project.ownerId!==principal.subject||project.state!=='active'||!validNative(project.workspaceId)||only(projects,p=>p?.workspaceId===project.workspaceId)!==project)return undefined
 const scope={projectId:project.id,workspaceId:project.workspaceId,storageKey:projectStorageKey(project.ownerKind,project.ownerId,project.id)}
 if(request.action==='project/read')return scope
 if(!validNative(request.sessionId))return undefined
 const session=only(sessions,s=>s?.id===request.sessionId)
 if(!session||session.projectId!==project.id||session.workspaceId!==project.workspaceId||session.state!=='active')return undefined
 const sessionScope={...scope,sessionId:session.id}
 if(request.action==='session/read')return sessionScope
 // Cancel remains available to the authenticated owner after capability revocation.
 if(request.action==='session/cancel')return sessionScope
 if(request.action==='session/run')return capabilities?.tools===true?sessionScope:undefined
 if(!validNative(request.artifactId)||capabilities?.artifacts!==true)return undefined
 const artifact=only(artifacts,a=>a?.id===request.artifactId)
 if(!artifact||artifact.projectId!==project.id||artifact.sessionId!==session.id||artifact.state!=='published'||typeof artifact.digest!=='string'||!/^[a-f0-9]{64}$/.test(artifact.digest))return undefined
 // Return an immutable published-object coordinate, never a browser or worker-supplied path.
 return {...sessionScope,artifactId:artifact.id,digest:artifact.digest}
}
