// Offline actual Host integration test. All identities and backend data are synthetic.
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto'
import {createServer} from 'node:http'
import {mkdir,mkdtemp,readFile,writeFile,access,rm} from 'node:fs/promises'
import {constants} from 'node:fs'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {spawn} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'
const dir=dirname(fileURLToPath(import.meta.url)),port=18987
// Docker creates WORKDIR in a fresh /data tmpfs as root. Keep this non-root
// lab's workspace and DSH state in a new private directory owned by its UID.
const lab=await mkdtemp('/data/aya-power-v18-'),root=join(lab,'workspaces')
const require=createRequire('/opt/aya-runtime/package.json')
const WS=createRequire(require.resolve('@deepseek-ai/dsh-api-gateway'))('ws')
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const key=randomBytes(32).toString('hex'),fixture=join(dir,'fixture.json')
let revoked=false,unavailable=false,requests=0
await mkdir(root,{mode:0o700})
await access(root,constants.W_OK|constants.X_OK)
console.log('NATIVE_LAB_WRITABLE=PASS uid='+process.getuid())
const policy=createServer(async(req,res)=>{
 const respond=(status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body))}
 try{
  if(req.method!=='POST'||req.url!=='/api/ai-builder/v5/harness/native-project-snapshot'||req.headers['x-aya-native-runtime-key']!==key)return respond(403,{ok:false})
  let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>1024)return respond(413,{ok:false})}
  const p=JSON.parse(raw);requests++
  if(unavailable)return respond(503,{ok:false})
  const data=JSON.parse(await readFile(fixture,'utf8'))
  const projects=data.projects.filter(x=>x.ownerKind===p.kind&&x.ownerId===p.id&&!(revoked&&x.id.startsWith('1111')))
  const sessions=data.sessions.filter(s=>projects.some(p=>p.id===s.projectId))
  return respond(200,{ok:true,snapshot:{ownerKind:p.kind,ownerId:p.id,plan:'PRO',validUntil:Math.floor(Date.now()/1000)+5,projects,sessions,artifacts:[]}})
 }catch{return respond(503,{ok:false})}
})
await new Promise(r=>policy.listen(3100,'127.0.0.1',r))
const patch=join(dir,'lab.patch.yml')
await writeFile(patch,(await readFile(join(dir,'public-profile.patch.yml'),'utf8')).replace('/opt/aya-sso/public-admission.mjs',join(dir,'public-admission.mjs'))+"\n    - id: aya-power-host-test-fixture\n      name: "+join(dir,'public-project-host-fixture.mjs')+"\n")
const env={...process.env,DSH_HOME:join(lab,'dsh'),AYA_HARNESS_PUBLIC_READ_PILOT:'true',AYA_HARNESS_POWER_READ_PILOT:'true',AYA_HARNESS_PUBLIC_EXECUTION_PILOT:'false',AYA_HARNESS_PUBLIC_WORKSPACE_ROOT:root,AYA_HARNESS_SSO_PUBLIC_KEY_B64:publicKey.export({type:'spki',format:'der'}).toString('base64'),AYA_HARNESS_NATIVE_RUNTIME_KEY:key,AYA_HARNESS_NATIVE_POLICY_URL:'http://aya-native-policy-internal:3100',AYA_HARNESS_NATIVE_RELAY_ENABLED:'false',POWER_FIXTURE_FILE:fixture}
const child=spawn(process.execPath,['/opt/aya-runtime/node_modules/@deepseek-ai/dsh/lib/bin.js','--profile','web','--patch',patch,'--no-open','--host','127.0.0.1','--port',String(port)],{env,cwd:root,stdio:['ignore','pipe','pipe']})
let log='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{log=(log+b.toString()).slice(-8000)})
const origin='http://127.0.0.1:'+port
const token=(sub,iat=Math.floor(Date.now()/1000))=>{const body='v1.'+Buffer.from(JSON.stringify({iss:'aya-sofia',aud:'aya-harness-public',sub,kind:'account',plan:'PRO',iat,exp:iat+30,jti:randomBytes(16).toString('base64url')})).toString('base64url');return body+'.'+sign(null,Buffer.from(body),privateKey).toString('base64url')}
const http=(sub,path='/',options={})=>fetch(origin+path,{...options,signal:AbortSignal.timeout(3000),headers:{...(options.headers||{}),...(sub?{'x-aya-harness-assertion':token(sub)}:{})}})
const rpc=async(sub,method,args)=>{const res=await http(sub,'/api/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'lab',method,payload:{args}})});const data=await res.json();return data.result}
const sockets=[]
async function ws(sub){
 const socket=new WS(origin.replace('http','ws')+'/api/remote.mux',{headers:{'x-aya-harness-assertion':token(sub)}})
 sockets.push(socket)
 const messages=[]
 socket.on('message',raw=>messages.push(JSON.parse(raw.toString())))
 await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject)})
 socket.on('error',()=>{})
 return {socket,messages,open(streamId,endpoint,args={}){socket.send(JSON.stringify({type:'open',streamId,endpoint,payload:{args}}))}}
}
async function until(fn,label,timeout=10000){const end=Date.now()+timeout;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(150)}throw Error(label)}
const baseline=(w,id)=>w.messages.find(m=>m.streamId===id&&m.type==='item'&&m.value?.type==='baseline')
try{
 await until(async()=>{if(child.exitCode!==null)throw Error('HOST_EXITED');try{const r=await http(undefined);await r.text();return r.status===401}catch{return false}},'HOST_NOT_READY',25000)
 const data=await until(async()=>{
  if(child.exitCode!==null)throw Error('HOST_EXITED_BEFORE_FIXTURE')
  try{return JSON.parse(await readFile(fixture,'utf8'))}catch(e){if(e.code==='ENOENT')return false;throw e}
 },'NATIVE_FIXTURE_NOT_READY',25000)
 assert.equal(data.projects.length,3);assert.equal(data.sessions.length,3)
 console.log('NATIVE_FIXTURE_READY=PASS')
 const [a1,a2,b1]=data.projects
 for(const sub of ['a','b']){const r=await http(sub);assert.equal(r.status,200);assert.match(await r.text(),/__DSH_BOOT__/)}
 await until(()=>requests>=2,'SNAPSHOT_NOT_FETCHED')
 const aa=await ws('a'),bb=await ws('b')
 aa.open('access-a','remoteAccess/follow');bb.open('access-b','remoteAccess/follow')
 const grantsA=await until(()=>baseline(aa,'access-a'),'ACCESS_A_MISSING')
 const grantsB=await until(()=>baseline(bb,'access-b'),'ACCESS_B_MISSING')
 const contains=(v,id)=>JSON.stringify(v).includes(id)
 assert.ok(contains(grantsA,a1.workspaceId)&&contains(grantsA,a2.workspaceId)&&!contains(grantsA,b1.workspaceId))
 assert.ok(contains(grantsB,b1.workspaceId)&&!contains(grantsB,a1.workspaceId)&&!contains(grantsB,a2.workspaceId))
 aa.open('workspace-a','workspace/follow');bb.open('workspace-b','workspace/follow')
 const workA=await until(()=>baseline(aa,'workspace-a'),'WORKSPACE_A_MISSING')
 const workB=await until(()=>baseline(bb,'workspace-b'),'WORKSPACE_B_MISSING')
 assert.ok(contains(workA,a1.workspaceId)&&contains(workA,a2.workspaceId)&&!contains(workA,b1.workspaceId))
 assert.ok(contains(workB,b1.workspaceId)&&!contains(workB,a1.workspaceId))
 console.log('NATIVE_WS_PROJECT_SCOPE=PASS')
 const listA=await rpc('a','session/list',{_request:{}})
 assert.equal(listA?.ok,true,'SESSION_LIST_FAILED '+JSON.stringify(listA))
 assert.ok(contains(listA,data.sessions[0].id)&&contains(listA,data.sessions[1].id)&&!contains(listA,data.sessions[2].id))
 const listB=await rpc('b','session/list',{_request:{}})
 assert.equal(listB?.ok,true,'SESSION_LIST_B_FAILED '+JSON.stringify(listB))
 assert.ok(contains(listB,data.sessions[2].id)&&!contains(listB,data.sessions[0].id)&&!contains(listB,data.sessions[1].id))
 console.log('NATIVE_HTTP_SESSION_SCOPE=PASS')
 const cross=await rpc('b','session/rename',{request:{sessionId:data.sessions[0].id,title:'forbidden'}})
 assert.equal(cross?.ok,false);assert.ok(contains(cross,'remote-access/denied'))
 console.log('NATIVE_HTTP_WS_A_B=PASS')
 revoked=true
 await sleep(3200);await http('a')
 await until(()=>aa.messages.find(m=>m.streamId==='access-a'&&m.value?.type==='remove'&&contains(m,a1.workspaceId)),'REVOCATION_FRAME_MISSING')
 aa.open('workspace-after','workspace/follow')
 const after=await until(()=>baseline(aa,'workspace-after'),'REVOKED_BASELINE_MISSING')
 assert.ok(!contains(after,a1.workspaceId)&&contains(after,a2.workspaceId))
 console.log('NATIVE_REVOCATION=PASS')
 unavailable=true
 await sleep(3200);await http('a')
 await until(()=>aa.messages.find(m=>m.streamId==='access-a'&&m.value?.type==='remove'&&contains(m,a2.workspaceId)),'FAIL_CLOSED_FRAME_MISSING')
 console.log('NATIVE_BACKEND_FAIL_CLOSED=PASS')
 console.log('POWER_V18_HOST=PASS')
}catch(e){console.error('POWER_V18_FAILURE',e.message);console.error(log.replaceAll(key,'[REDACTED]').replace(/token=[A-Za-z0-9_-]+/g,'token=[REDACTED]'));process.exitCode=2}
finally{for(const s of sockets)s.terminate();child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('exit',r)),sleep(1500)]);if(child.exitCode===null)child.kill('SIGKILL');policy.closeAllConnections();await new Promise(r=>policy.close(r));await rm(lab,{recursive:true,force:true})}
