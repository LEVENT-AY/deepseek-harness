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
