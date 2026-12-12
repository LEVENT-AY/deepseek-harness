const React=require('react')
const {createElement:h,useEffect,useSyncExternalStore}=React
const MAX_CONTROLLERS=16
const DB='aya-browser-workspace-v1'
function database(){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open(DB,1)
  req.onupgradeneeded=()=>req.result.createObjectStore('folders')
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)
 })
}
async function persisted(session,value){
 const db=await database()
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction('folders',value===undefined?'readonly':'readwrite'),s=tx.objectStore('folders')
  const req=value===undefined?s.get(session):value===null?s.delete(session):s.put(value,session)
  let result
  req.onsuccess=()=>{result=req.result}
  tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)
 })}finally{db.close()}
}
function controller(session){
 let snap={folder:null,status:'idle',error:null,access:'read'},root=null,ws=null,retry=null,disposed=false,version=0,restored=false
 const listeners=new Set(),active=new Map()
 function set(p){snap={...snap,...p};for(const l of listeners)l()}
 function cancel(){for(const a of active.values())a.abort();active.clear()}
 function disconnect(){clearTimeout(retry);retry=null;const old=ws;ws=null;cancel();if(old)old.close()}
 function send(sock,msg){if(ws===sock&&sock.readyState===WebSocket.OPEN)sock.send(JSON.stringify(msg))}
 async function connect(){
  if(disposed||!root||ws)return
  const rev=version,handle=root
  if(await handle.queryPermission({mode:snap.access})!=='granted'){if(rev===version)set({status:'permission',error:'Authorize this folder again'});return}
  if(rev!==version||disposed||ws)return
  // Harness serves relative plugin URLs under the active Web base.
  const u=new URL('aya-browser-workspace/ws',document.baseURI)
  if(u.origin!==location.origin){set({status:'denied',error:'Unexpected server origin'});return}
  u.protocol=location.protocol==='https:'?'wss:':'ws:'
  const sock=new WebSocket(u)
  ws=sock;set({status:'connecting',error:null})
  sock.onopen=()=>send(sock,{type:'grant',session,access:snap.access,folder:handle.name})
  sock.onmessage=async(event)=>{
   if(ws!==sock||typeof event.data!=='string')return
   let f
   try{f=JSON.parse(event.data)}catch{return}
   if(f.type==='ready'){set({status:'ready',error:null});return}
   if(f.type==='denied'){disconnect();set({status:'denied',error:String(f.error).slice(0,200)});return}
   if(f.type==='cancel'){active.get(f.rpcId)?.abort();return}
   if(f.type!=='call'||f.session!==session||rev!==version||active.has(f.rpcId)||typeof f.rpcId!=='string')return
   const abort=new AbortController();active.set(f.rpcId,abort)
   try{
    const value=await operate(handle,f.op,f.args,abort.signal,snap.access)
    send(sock,{type:'result',rpcId:f.rpcId,ok:true,value})
   }catch(e){send(sock,{type:'result',rpcId:f.rpcId,ok:false,error:String(e.message).slice(0,300)})}
   finally{active.delete(f.rpcId)}
  }
  sock.onerror=()=>sock.close()
  sock.onclose=()=>{
   if(ws!==sock)return
   ws=null;cancel()
   if(!disposed&&root&&rev===version){set({status:'offline'});retry=setTimeout(()=>void connect().catch(()=>set({status:'offline'})),1500)}
  }
 }
 async function choose(access){
  if(disposed)return
  if(!window.isSecureContext||typeof window.showDirectoryPicker!=='function'){
   set({error:'Local folder access requires a supported browser, such as Chrome or Edge, over HTTPS.'});return
  }
  let picked
  try{picked=await window.showDirectoryPicker({mode:access})}
  catch(e){if(e.name!=='AbortError')set({error:String(e.message)});return}
  if(disposed)return
  version++;disconnect();root=picked
  set({folder:picked.name,access,status:'connecting',error:null})
  try{await persisted(session,{root:picked,access})}catch{set({error:'Folder permission could not be saved for reload.'})}
  await connect()
 }
 async function restore(){
  if(restored||disposed)return
  restored=true
  try{
   const value=await persisted(session)
   if(disposed||root||!value||!['read','readwrite'].includes(value.access)||value.root?.kind!=='directory')return
   root=value.root;set({folder:root.name,access:value.access,status:'permission'})
   await connect()
  }catch{}
 }
 async function revoke(){
  version++;if(ws)send(ws,{type:'revoke'});disconnect();root=null
  set({folder:null,status:'idle',error:null,access:'read'})
  try{await persisted(session,null)}catch{set({error:'Remove saved folder permissions in browser settings.'})}
 }
 return {snapshot:()=>snap,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},choose,restore,revoke,
  reauthorize:async()=>{try{if(root&&await root.requestPermission({mode:snap.access})==='granted')await connect()}catch(e){set({error:String(e.message)})}},
  dispose(){disposed=true;version++;disconnect();root=null;listeners.clear()}}
}
const buttonStyle={background:'transparent',color:'inherit',border:'1px solid currentColor',borderRadius:6,padding:'3px 7px',fontSize:12,cursor:'pointer'}
function FolderOption({folderController}){
 const c=folderController,s=useSyncExternalStore(c.subscribe,c.snapshot,c.snapshot)
 useEffect(()=>{void c.restore()},[c])
 return h('span',{'data-aya-browser-folder':'',style:{display:'inline-flex',gap:5,alignItems:'center',flexWrap:'wrap'}},
  s.folder?h('span',{title:'Files on this browser device, not the server'},s.folder+' · '+s.status):h('span',null,'This device'),
  s.folder?h(React.Fragment,null,
    (s.status==='permission'||s.status==='denied'||s.status==='offline')&&h('button',{type:'button',style:buttonStyle,onClick:()=>void c.reauthorize()},'Reconnect'),
    h('button',{type:'button',style:buttonStyle,onClick:()=>void c.revoke()},'Disconnect'))
   :h(React.Fragment,null,
     h('button',{type:'button',style:buttonStyle,onClick:()=>void c.choose('read')},'Open read-only'),
     h('button',{type:'button',style:buttonStyle,onClick:()=>void c.choose('readwrite')},'Open read/write')),
  s.error&&h('span',{role:'status',style:{fontSize:11}},s.error))
}
function apply(ctx){
 const controllers=new Map()
 function face(session){
  if(!controllers.has(session)){
   if(controllers.size>=MAX_CONTROLLERS){
    for(const [key,c] of controllers)if(!c.snapshot().folder){c.dispose();controllers.delete(key);break}
   }
   if(controllers.size>=MAX_CONTROLLERS)return {folderController:controller(session)}
   controllers.set(session,controller(session))
  }
  return {folderController:controllers.get(session)}
 }
 ctx.slots.inject('conversation.hero.options',()=>ctx.slots.register({name:'conversation.hero.options',id:'aya-browser-workspace',inject:face},FolderOption))
 ctx.slots.inject('conversation.session.panel.environment.row',()=>ctx.slots.register({name:'conversation.session.panel.environment.row',id:'aya-browser-workspace',order:11,inject:face},FolderOption))
 ctx.effect(()=>()=>{for(const c of controllers.values())c.dispose();controllers.clear()},'aya browser folders lifecycle')
}
return {inject:['slots'],apply}
