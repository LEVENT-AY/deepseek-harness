import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {generateKeyPairSync,sign,randomBytes,createHash} from 'node:crypto'
import {verifyPublicAssertion} from './public-assertion.mjs'
import {registerProjectResource} from './public-project-resource.mjs'
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const now=1800000000
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333']
const bytes=Buffer.from('SYNTHETIC_V15_ARTIFACT')
const digest=createHash('sha256').update(bytes).digest('hex')
const makeToken=(sub='a',time=now)=>{
 const body=Buffer.from(JSON.stringify({iss:'aya-sofia',aud:'aya-harness-public',sub,kind:'account',plan:'PRO',iat:time,exp:time+30,jti:randomBytes(16).toString('base64url')})).toString('base64url')
 return 'v1.'+body+'.'+sign(null,Buffer.from('v1.'+body),privateKey).toString('base64url')
}
test('signed HTTP boundary and artifact integrity matrix',async t=>{
 let cap=true,changeAfterRead=false,corrupt=false,storeDown=false,readCount=0
 let route
 const projects=ids.map((id,i)=>({id,ownerKind:'account',ownerId:i===2?'b':'a',workspaceId:'w'+i,state:'active'}))
 const sessions=projects.map((p,i)=>({id:'s'+i,projectId:p.id,workspaceId:p.workspaceId,state:'active'}))
 const artifacts=sessions.map((s,i)=>({id:'f'+i,projectId:s.projectId,sessionId:s.id,state:'published',digest}))
 const dependencies={
  claimFor:peer=>peer?.claim,
  clock:()=>now,
  loadSnapshot:async()=>{if(storeDown)throw Error('unavailable');return {projects,sessions,artifacts,capabilities:{artifacts:cap,tools:false}}},
  readPublished:async(scope,{maxBytes,signal})=>{
   readCount++;assert.equal(scope.digest,digest);assert.ok(maxBytes>=bytes.length);signal.throwIfAborted()
   if(changeAfterRead)cap=false
   return corrupt?Buffer.from('wrong bytes'):bytes
  }
 }
 const dispose=registerProjectResource({register(r){route=r;return ()=>{route=undefined}}},dependencies)
 assert.equal(route.auth,'required');assert.equal(route.path,'/_aya_project_v1')
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1')
  if(url.pathname!==route?.path){res.writeHead(404);res.end();return}
  const claim=verifyPublicAssertion(req.headers['x-aya-harness-assertion'],publicKey,now)
  const peer=claim?{claim,signal:new AbortController().signal}:undefined
  const out=await route.resource(new Request(url,{method:req.method}),peer)
  res.writeHead(out.status,Object.fromEntries(out.headers));res.end(Buffer.from(await out.arrayBuffer()))
 })
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 t.after(async()=>{dispose();server.closeAllConnections();await new Promise(r=>server.close(r))})
 const base='http://127.0.0.1:'+server.address().port+'/_aya_project_v1?'
 const token=makeToken(),other=makeToken('b')
 const q=(action,i=0)=>new URLSearchParams({action,projectId:ids[i],...(action==='project/read'?{}:{sessionId:'s'+i}),...(action==='artifact/read'?{artifactId:'f'+i}:{})})
 const request=(params,auth=token,method='GET')=>fetch(base+params,{method,headers:auth?{'x-aya-harness-assertion':auth}:{}})
 const status=async(params,expected,auth=token,method='GET')=>{const r=await request(params,auth,method);assert.equal(r.status,expected);await r.arrayBuffer()}
 await t.test('owner reads both projects and own session',async()=>{await status(q('project/read'),200);await status(q('project/read',1),200);await status(q('session/read'),200)})
 await t.test('no token, invalid signature and expired assertion',async()=>{await status(q('project/read'),401,null);await status(q('project/read'),401,token+'x');await status(q('project/read'),401,makeToken('a',now-30))})
 await t.test('cross-account denied for project, session and artifact',async()=>{for(const action of ['project/read','session/read','artifact/read']){await status(q(action,2),404);await status(q(action),404,other)}})
 await t.test('same-account sibling session or artifact denied before store read',async()=>{const before=readCount;const s=q('artifact/read');s.set('sessionId','s1');await status(s,404);s.set('sessionId','s0');s.set('artifactId','f1');await status(s,404);assert.equal(readCount,before)})
 await t.test('duplicate, path override, unrecognized action and mutation denied',async()=>{const d=q('project/read');d.append('projectId',ids[1]);await status(d,400);const p=q('artifact/read');p.set('path','/etc/passwd');await status(p,400);await status('action=terminal&projectId='+ids[0],400);await status(q('project/read'),405,token,'POST')})
 await t.test('download exact bytes and safe headers',async()=>{const r=await request(q('artifact/read'));assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'application/octet-stream');assert.match(r.headers.get('content-disposition'),/^attachment;/);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('x-content-type-options'),'nosniff');assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes)})
 await t.test('revoked capability denies before storage and during read',async()=>{cap=false;const before=readCount;await status(q('artifact/read'),404);assert.equal(readCount,before);cap=true;changeAfterRead=true;await status(q('artifact/read'),404);changeAfterRead=false;cap=true})
 await t.test('digest mismatch denied and unavailable store fails closed',async()=>{corrupt=true;await status(q('artifact/read'),404);corrupt=false;storeDown=true;await status(q('artifact/read'),503);storeDown=false})
})
