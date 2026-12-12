// Owner-only native Harness plugin. All model tools are registered in the
// exact live Agent's scope, never globally. No new service or process.
import {randomUUID} from 'node:crypto'
import {WebSocketServer, WebSocket} from 'ws'
import {defineTool} from '@deepseek-ai/dsh-tools'
import {segments} from './filesystem.mjs'
export const name='aya-browser-workspace'
export const inject=['webServer','agents','tools','sandboxPolicy']
const LIMIT=256*1024, MAX_WIRE=2*1024*1024
const output={schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]}
const textBytes=value=>Buffer.byteLength(value,'utf8')
function trusted(req,peer){
  if(!peer||peer.principal?.kind!=='owner'||peer.signal.aborted)return false
  try{
    const o=new URL(req.headers.origin)
    return o.origin===req.headers.origin&&o.host===req.headers.host&&
      (o.protocol==='https:'||(o.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(o.hostname)))
  }catch{return false}
}
function refuse(socket){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')}
function validateResult(op,v,args){
  if(!v||typeof v!=='object')throw Error('Invalid browser response')
  if(op==='list'){
    if(!Array.isArray(v.entries)||v.entries.length>1000||typeof v.truncated!=='boolean')throw Error('Invalid directory response')
    const entries=v.entries.map(e=>{
      segments(e.path)
      if(e.kind==='directory')return {path:e.path,kind:e.kind}
      if(e.kind!=='file'||!Number.isSafeInteger(e.size)||e.size<0)throw Error('Invalid file entry')
      return {path:e.path,kind:e.kind,size:e.size}
    })
    return {entries,truncated:v.truncated}
  }
  if(op==='read'){
    if(typeof v.content!=='string'||textBytes(v.content)>LIMIT*3||!Number.isSafeInteger(v.size)||v.size<0||typeof v.truncated!=='boolean')throw Error('Invalid file response')
    return {content:v.content,size:v.size,truncated:v.truncated}
  }
  if(v.path!==args.path||v.bytes!==textBytes(args.content))throw Error('Invalid write receipt')
  return {path:v.path,bytes:v.bytes}
}
export function apply(ctx){
  const server=new WebSocketServer({noServer:true,maxPayload:MAX_WIRE,perMessageDeflate:false})
  const grants=new Map(), sockets=new Set()
  function bind(ws,peer,msg){
    const id=msg.session
    if(typeof id!=='string'||id.length<1||id.length>256||!['read','readwrite'].includes(msg.access)||typeof msg.folder!=='string'||msg.folder.length<1||msg.folder.length>255)throw Error('Invalid folder authorization')
    const agent=ctx.agents.get(id)
    if(!agent||!agent.ctx?.tools||!ctx.tools.get('read',agent))throw Error('Choose a live Standard-mode session first')
    if(grants.has(id))throw Error('This session already has an authorized browser tab')
    const g={ws,peer,agent,id,access:msg.access,folder:msg.folder,dispose:[],pending:null,closed:false}
    grants.set(id,g)
    function close(){
      if(g.closed)return
      g.closed=true
      if(grants.get(id)===g)grants.delete(id)
      if(g.pending)settle(g,Error('Browser disconnected; operation outcome may be unknown'))
      for(const fn of g.dispose.splice(0))try{fn()}catch{}
    }
    g.close=close
    function assertLive(exec,op){
      if(g.closed||grants.get(id)!==g||peer.signal.aborted||ctx.agents.get(id)!==agent||exec.agent!==agent||ws.readyState!==WebSocket.OPEN)throw Error('No authorized browser folder for this session')
      if(!ctx.tools.get('read',agent))throw Error('This session no longer allows file tools')
      if(op==='write'){
        const mode=ctx.sandboxPolicy.resolve({session:agent.session}).mode
        if(g.access!=='readwrite'||!ctx.tools.get('write',agent)||!['workspace-write','danger-full-access'].includes(mode))throw Error('Write denied by folder permission or session sandbox policy')
      }
    }
    async function call(op,args,exec){
      assertLive(exec,op)
      segments(args.path??'',op==='list')
      if(op==='write'&&(typeof args.content!=='string'||textBytes(args.content)>LIMIT))throw Error('Text write exceeds 256 KiB')
      const wire=op==='list'?{path:args.path??'',recursive:args.recursive===true}:op==='read'?{path:args.path,maxBytes:Math.min(LIMIT,Number.isSafeInteger(args.maxBytes)&&args.maxBytes>0?args.maxBytes:LIMIT)}:{path:args.path,content:args.content}
      if(g.pending)throw Error('Another operation is active in this browser folder')
      exec.signal.throwIfAborted()
      return new Promise((resolve,reject)=>{
        const rpcId=randomUUID()
        const cancel=()=>{
          if(g.pending?.rpcId!==rpcId)return
          if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'cancel',rpcId}))
          settle(g,Error('Browser operation cancelled; a completed write cannot be undone'))
        }
        const timer=setTimeout(cancel,30000)
        g.pending={rpcId,op,args:wire,resolve,reject,timer,signal:exec.signal,cancel}
        exec.signal.addEventListener('abort',cancel,{once:true})
        if(exec.signal.aborted){cancel();return}
        ws.send(JSON.stringify({type:'call',rpcId,op,args:wire,session:id}),(err)=>{if(err&&g.pending?.rpcId===rpcId)settle(g,err)})
      })
    }
    try{
      for(const op of ['list','read','write']){
        if(op==='write'&&g.access!=='readwrite')continue
        const parameters={path:{type:'string',required:op!=='list',description:'Relative path inside the user-authorized browser folder (never a server path).'}}
        if(op==='list')parameters.recursive={type:'boolean',description:'Include subdirectories, bounded to 1000 entries.'}
        if(op==='read')parameters.maxBytes={type:'integer',description:'Read at most 256 KiB of UTF-8 text.'}
        if(op==='write')parameters.content={type:'string',required:true,description:'Complete replacement UTF-8 text, up to 256 KiB.'}
        g.dispose.push(agent.ctx.tools.register(defineTool({
          name:'local_file_'+op,
          environment:'independent',
          description:op+' files on the browser device, inside the folder explicitly authorized for this session. This is NOT the server filesystem. Shell commands remain on the server. '+(op==='write'?'Creates or replaces a text file; existing parent directories only.':''),
          parameters,output,isConcurrencySafe:()=>false,
          execute:async(args,exec)=>JSON.stringify(await call(op,args,exec)),
        })))
      }
    }catch(e){close();throw e}
    return g
  }
  function settle(g,error,value){
    const p=g.pending
    if(!p)return
    g.pending=null
    clearTimeout(p.timer)
    p.signal.removeEventListener('abort',p.cancel)
    if(error)p.reject(error);else p.resolve(value)
  }
  server.on('connection',(ws,_req,peer)=>{
    sockets.add(ws)
    let grant
    const timeout=setTimeout(()=>{if(!grant)ws.close(1008,'Grant required')},10000)
    const stop=()=>ws.terminate()
    peer.signal.addEventListener('abort',stop,{once:true})
    const close=()=>{clearTimeout(timeout);peer.signal.removeEventListener('abort',stop);sockets.delete(ws);grant?.close()}
    ws.once('close',close)
    ws.once('error',()=>ws.terminate())
    ws.on('message',(raw,binary)=>{
      try{
        if(binary||peer.signal.aborted)throw Error('Invalid browser message')
        const msg=JSON.parse(raw.toString())
        if(!grant){
          if(msg.type!=='grant')throw Error('Grant required')
          grant=bind(ws,peer,msg)
          clearTimeout(timeout)
          ws.send(JSON.stringify({type:'ready'}))
          return
        }
        if(msg.type==='revoke'){grant.close();ws.close(1000);return}
        if(msg.type!=='result')throw Error('Unexpected browser message')
        const p=grant.pending
        if(!p||p.rpcId!==msg.rpcId)return
        if(msg.ok===true)settle(grant,null,validateResult(p.op,msg.value,p.args))
        else settle(grant,Error(typeof msg.error==='string'?msg.error.slice(0,300):'Browser file operation failed'))
      }catch(e){
        if(grant?.pending)settle(grant,Error('Invalid browser file response'))
        if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'denied',error:String(e.message).slice(0,200)}),()=>ws.close(1008))
      }
    })
  })
  ctx.effect(()=>ctx.webServer.registerUpgrade({path:'/aya-browser-workspace/ws',auth:'required',handler(req,socket,head,peer){
    if(!trusted(req,peer)||sockets.size>=32){refuse(socket);return}
    server.handleUpgrade(req,socket,head,ws=>server.emit('connection',ws,req,peer))
  }}),'aya browser workspace route')
  ctx.on('session/disposed',session=>{const g=grants.get(session.id);if(g)g.ws.terminate()})
  ctx.effect(()=>()=>{for(const g of grants.values())g.close();for(const ws of sockets)ws.terminate();server.close()},'aya browser workspace cleanup')
}
