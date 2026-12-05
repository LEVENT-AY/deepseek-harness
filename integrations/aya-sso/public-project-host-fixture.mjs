// Synthetic fixture only. Never packaged in the production profile.
import {mkdir,writeFile,rename} from 'node:fs/promises'
import {join} from 'node:path'
import {projectStorageKey} from './public-project-policy.mjs'
export const name='aya-power-host-test-fixture'
export const inject=['workspaceRegistry','sessionController']
export async function apply(ctx){
 console.error('NATIVE_FIXTURE_START')
 try{
 const root=process.env.AYA_HARNESS_PUBLIC_WORKSPACE_ROOT
 const projects=[],sessions=[]
 for(const [id,ownerId,label] of [
  ['11111111-1111-4111-8111-111111111111','a','QA_A1'],
  ['22222222-2222-4222-8222-222222222222','a','QA_A2'],
  ['33333333-3333-4333-8333-333333333333','b','QA_B1']
 ]){
  const path=join(root,projectStorageKey('account',ownerId,id))
  await mkdir(path,{mode:0o700})
  const workspace=await ctx.workspaceRegistry.create(path,label)
  const created=await ctx.sessionController.create({workspaceId:workspace.id,agentPreset:'aya-public-text'})
  projects.push({id,ownerKind:'account',ownerId,workspaceId:workspace.id,state:'active'})
  sessions.push({id:created.sessionId,projectId:id,workspaceId:workspace.id,state:'active'})
  if(!workspace.sessionIds.includes(created.sessionId))throw Error('FIXTURE_SESSION_NOT_ATTACHED')
 }
 const dest=process.env.POWER_FIXTURE_FILE
 await writeFile(dest+'.tmp',JSON.stringify({projects,sessions}),{mode:0o600})
 await rename(dest+'.tmp',dest)
 console.error('NATIVE_FIXTURE_COMMITTED')
 }catch(e){console.error('NATIVE_FIXTURE_ERROR',e?.stack||String(e));throw e}
}
