const taskPath='/api/ai-builder/v5/harness/power-task'
const maxFile=2*1024*1024,maxTotal=4*1024*1024
type Source={url:string;title?:string}
type Message={role:'user'|'assistant';text:string;sources?:Source[];truncated?:boolean}
type Model={id:string;label:string;vision?:true;webSearch?:true}
export type History={messages:Message[];model:string|null;models:Model[];canSubmit:boolean;canUpload:boolean;canCreate:boolean;messageRemaining?:number}
export const obj=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x)
export const size=(s:string)=>new TextEncoder().encode(s).length
const validModel=(s:unknown):s is string=>typeof s==='string'&&s.length<=145&&/^harness:[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:/+-]{0,135}$/.test(s)&&!s.includes('://')
function parseHistory(x:unknown,sessionId:string):History {
 if(!obj(x)||x.ok!==true||x.sessionId!==sessionId||!Array.isArray(x.messages)||x.messages.length>128||!(x.model===null||validModel(x.model))||typeof x.canSubmit!=='boolean'||typeof x.canUpload!=='boolean'||typeof x.canCreate!=='boolean')throw Error('AYA_HISTORY')
 let bytes=0
 const messages=x.messages.map(m=>{
  if(!obj(m)||m.role!=='user'&&m.role!=='assistant'||typeof m.text!=='string'||!m.text.trim()||size(m.text)>256*1024||(bytes+=size(m.text))>1024*1024)throw Error('AYA_HISTORY')
  const message:Message={role:m.role,text:m.text}
  if(m.sources!==undefined){
   if(m.role!=='user'||!Array.isArray(m.sources)||m.sources.length>8||typeof m.truncated!=='boolean')throw Error('AYA_HISTORY_SOURCES')
   const seen=new Set<string>()
   message.sources=m.sources.map(s=>{
    if(!obj(s)||typeof s.url!=='string'||s.url.length>2048||s.title!==undefined&&(typeof s.title!=='string'||s.title.length>200)||seen.has(s.url))throw Error('AYA_HISTORY_SOURCES')
    const u=new URL(s.url)
    if(u.protocol!=='https:'||u.username||u.password||u.href!==s.url)throw Error('AYA_HISTORY_SOURCES')
    seen.add(s.url);return {url:s.url,...(typeof s.title==='string'?{title:s.title}:{})}
   })
   message.truncated=m.truncated
  }else if(m.truncated!==undefined)throw Error('AYA_HISTORY_SOURCES')
  return message
 })
 const models:Model[]=[]
 if(x.models===undefined){if(x.model!==null)models.push({id:x.model,label:x.model.slice(8)})}
 else{
  if(!Array.isArray(x.models)||x.models.length>16)throw Error('AYA_HISTORY')
  const seen=new Set<string>()
  for(const m of x.models){
   if(!obj(m)||!validModel(m.id)||seen.has(m.id)||typeof m.label!=='string'||!m.label.trim()||m.label.length>160||m.vision!==undefined&&m.vision!==true||m.webSearch!==undefined&&m.webSearch!==true)throw Error('AYA_HISTORY')
   seen.add(m.id);models.push({id:m.id,label:m.label,...(m.vision===true?{vision:true as const}:{}),...(m.webSearch===true?{webSearch:true as const}:{})})
  }
  if(x.model===null?models.length!==0:!seen.has(x.model))throw Error('AYA_HISTORY')
 }
 if(x.messageRemaining!==undefined&&(typeof x.messageRemaining!=='number'||!Number.isSafeInteger(x.messageRemaining)||x.messageRemaining<0||x.messageRemaining>1000000000))throw Error('AYA_HISTORY')
 return {messages,model:x.model,models,canSubmit:x.canSubmit&&x.model!==null&&x.messageRemaining!==0,canUpload:x.canUpload,canCreate:x.canCreate,...(typeof x.messageRemaining==='number'?{messageRemaining:x.messageRemaining}:{})}
}
async function json(r:Response){
 if(!r.ok||!r.body||!r.headers.get('content-type')?.startsWith('application/json'))throw Error('AYA_RESPONSE')
 const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true})
 let count=0,text=''
 try{for(;;){const c=await reader.read();if(c.done)break;count+=c.value.byteLength;if(count>7*1024*1024)throw Error('AYA_RESPONSE');text+=decoder.decode(c.value,{stream:true})}
 return JSON.parse(text+decoder.decode()) as unknown
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
const progressType='application/x-ndjson'
const phases=['admitted','search','model','tools','finalizing'] as const
export type Phase=typeof phases[number]
async function readTask(r:Response,taskId:string,signal:AbortSignal,progress:(phase:Phase)=>void,preview:(text:string)=>void){
 if(!r.ok)throw Error('AYA_STATUS_'+r.status)
 if(r.headers.get('content-type')?.split(';')[0]!==progressType)return json(r)
 if(!r.body)throw Error('AYA_STREAM')
 const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true})
 let bytes=0,buf='',count=0,previewFrames=0,previewBytes=0,phase:Phase|null=null,final:Record<string,unknown>|null=null
 let cancelled=false
 const cancel=()=>{if(!cancelled){cancelled=true;void reader.cancel().catch(()=>{})}}
 signal.addEventListener('abort',cancel,{once:true})
 try{
  for(;;){
   signal.throwIfAborted();const c=await reader.read();signal.throwIfAborted();if(c.done)break
   bytes+=c.value.length;if(bytes>2*1024*1024)throw Error('AYA_STREAM')
   buf+=decoder.decode(c.value,{stream:true})
   let i;while((i=buf.indexOf('\n'))>=0){
    signal.throwIfAborted()
    const line=buf.slice(0,i);buf=buf.slice(i+1)
    if(final||++count>80||!line)throw Error('AYA_STREAM')
    const v:unknown=JSON.parse(line)
    if(!obj(v)||v.taskId!==taskId)throw Error('AYA_STREAM')
    const keys=Object.keys(v).sort().join(',')
    if(v.type==='progress'&&keys==='phase,taskId,type'&&typeof v.phase==='string'&&phases.includes(v.phase as Phase)){phase=v.phase as Phase;progress(phase);continue}
    if(v.type==='preview'&&keys==='taskId,text,type'&&phase==='model'&&typeof v.text==='string'&&v.text&&size(v.text)<=4096&&++previewFrames<=32&&(previewBytes+=size(v.text))<=32768){preview(v.text);continue}
    if(v.type==='error'&&keys==='status,taskId,type'&&[403,409,429,503].includes(v.status as number))throw Error('AYA_STATUS_'+v.status)
    if(v.type!=='final'||keys!=='finalText,ok,state,taskId,type'||v.ok!==true||v.state!=='worker-exited'||typeof v.finalText!=='string'||!v.finalText.trim()||size(v.finalText)>256*1024)throw Error('AYA_STREAM')
    final=v
   }
  }
  signal.throwIfAborted()
  if(buf+decoder.decode()!==''||!final)throw Error('AYA_STREAM')
  return final
 }finally{signal.removeEventListener('abort',cancel);cancel();reader.releaseLock()}
}
type ReceiptState='occupied'|'reconciliation-required'|'admitted-no-lease'|'worker-exited'|'worker-failed'|'worker-cancelled'
export async function taskReceipt(taskId:string,signal:AbortSignal):Promise<ReceiptState>{
 const x=await json(await fetch('/api/ai-builder/v5/harness/power-delivery?taskId='+encodeURIComponent(taskId),{credentials:'same-origin',cache:'no-store',redirect:'error',signal}))
 if(!obj(x)||x.ok!==true||!obj(x.task)||x.task.taskId!==taskId||typeof x.task.admittedAt!=='string'||!Number.isFinite(Date.parse(x.task.admittedAt)))throw Error('AYA_RECEIPT')
 const state=x.task.state
 if(state==='worker-exited'||state==='worker-failed'||state==='worker-cancelled'){
  if(typeof x.task.workerClosedAt!=='string'||!Number.isFinite(Date.parse(x.task.workerClosedAt)))throw Error('AYA_RECEIPT')
  return state
 }
 if((state==='occupied'||state==='reconciliation-required'||state==='admitted-no-lease')&&x.task.workerClosedAt===null)return state
 throw Error('AYA_RECEIPT')
}
export const imageName=(name:string)=>/\.(png|jpe?g|webp)$/i.test(name)
export function validFiles(files:File[],vision=false){return files.length<=4&&files.reduce((n,f)=>n+f.size,0)<=maxTotal&&files.every(f=>f.size>0&&f.size<=maxFile&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(f.name)&&!f.name.includes('..')&&(/\.(pdf|docx|xlsx|txt|csv)$/i.test(f.name)||vision&&imageName(f.name)))}
async function encode(file:File){
 const bytes=new Uint8Array(await file.arrayBuffer())
 if(bytes.length!==file.size||bytes.length>maxFile)throw Error('AYA_FILE')
 let text=''
 for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192))
 return {fileName:file.name,base64:btoa(text)}
}
export async function loadPowerHistory(sessionId:string,signal:AbortSignal):Promise<History>{
 const response=await fetch(taskPath+'?sessionId='+encodeURIComponent(sessionId),{credentials:'same-origin',cache:'no-store',redirect:'error',signal})
 return parseHistory(await json(response),sessionId)
}

export interface PowerTaskInput{
 sessionId:string
 taskId:string
 model:string
 prompt:string
 deliverFiles:boolean
 files:readonly File[]
 webSearch:boolean
}

export async function submitPowerTask(
 input:PowerTaskInput,
 signal:AbortSignal,
 onDispatched:()=>void,
 progress:(phase:Phase)=>void,
 preview:(text:string)=>void,
):Promise<string>{
 const {files,webSearch,...task}=input
 const encoded=await Promise.all(files.map(encode))
 signal.throwIfAborted()
 onDispatched()
 const response=await fetch(taskPath,{
  method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'Content-Type':'application/json',Accept:progressType,'X-AYA-Task-Preview':'v1'},
  body:JSON.stringify({...task,files:encoded,...(webSearch?{webSearch:true}:{})}),
 })
 const result=await readTask(response,task.taskId,signal,progress,preview)
 if(!obj(result)||result.ok!==true||result.taskId!==task.taskId||result.state!=='worker-exited'||typeof result.finalText!=='string'||!result.finalText.trim()||size(result.finalText)>256*1024)throw Error('AYA_TASK')
 return result.finalText
}
