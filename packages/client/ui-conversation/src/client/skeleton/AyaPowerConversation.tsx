/** Single public task-mode transcript. Native private history is authoritative;
 * the old public text composer is not mounted in this deployment mode.
 * No local storage, no raw HTML, no automatic resubmission. */
import { useEffect, useRef, useState } from 'react'
import { AyaPublicArtifacts } from './AyaPublicArtifacts.tsx'
import css from './AyaPowerConversation.module.css'
const path='/api/ai-builder/v5/harness/power-task'
const maxFile=2*1024*1024,maxTotal=4*1024*1024
type Source={url:string;title?:string}
type Message={role:'user'|'assistant';text:string;sources?:Source[];truncated?:boolean}
type Model={id:string;label:string;vision?:true;webSearch?:true}
type History={messages:Message[];model:string|null;models:Model[];canSubmit:boolean;canUpload:boolean;canCreate:boolean;messageRemaining?:number}
const copy={
 en:{provisional:'Draft response — not finalized',occupied:'The task is still active. Refresh to check again.',cancelled:'Task cancellation confirmed.',workerFailed:'Task stopped with an error. Review the conversation before retrying.',workerExited:'Worker stopped. Review the saved conversation for the result.',unknown:'Task outcome is not confirmed. Refresh to check again.',remaining:'Messages remaining',messageLimit:'Message limit reached. Your plan may also have separate provider and token limits.',admitted:'Task accepted',searching:'Searching the web…',modeling:'Generating response…',tools:'Executing tools…',finalizing:'Finalizing result…',stopping:'Stop requested. Checking task status…',limit:'Usage limit reached.',conflict:'Task is busy or already submitted. Refresh before retrying.',you:'You',assistant:'AYA SOFIA',prompt:'What would you like to do?',send:'Send',stop:'Stop',working:'Working…',loading:'Loading conversation…',retry:'Refresh',failed:'Unable to complete or confirm the request. Refresh before trying again.',unavailable:'The agent is not available for this plan.',attach:'Attach files',create:'Downloadable result',invalid:'Up to four supported files, 2 MB each and 4 MB total.',empty:'Start a conversation',remove:'Remove',model:'Model',choose:'Choose a model',vision:'Images supported',search:'Search the web',sources:'Search sources',limited:'Some sources were omitted.',noSources:'No sources returned.',searchDenied:'Turn off search or select a search-capable model. Search questions must be at most 2048 bytes.',imageDenied:'Remove images or select a vision-capable model.'},
 ar:{provisional:'مسودة الجواب — غير نهائية',occupied:'المهمة ما زالت نشطة. حدّث للتحقق مجدداً.',cancelled:'تم تأكيد إلغاء المهمة.',workerFailed:'توقفت المهمة بسبب خطأ. راجع المحادثة قبل المحاولة مجدداً.',workerExited:'انتهى تشغيل العامل. راجع المحادثة المحفوظة لمعرفة النتيجة.',unknown:'حالة المهمة غير مؤكدة. حدّث للتحقق مجدداً.',remaining:'الرسائل المتبقية',messageLimit:'تم بلوغ حد الرسائل. قد توجد أيضاً حدود مستقلة للنموذج والتوكنات.',admitted:'تم قبول المهمة',searching:'جارٍ البحث عبر الإنترنت…',modeling:'جارٍ توليد الجواب…',tools:'جارٍ تنفيذ الأدوات…',finalizing:'جارٍ إنهاء النتيجة…',stopping:'تم طلب الإيقاف. جارٍ التحقق من حالة المهمة…',limit:'تم بلوغ حد الاستخدام.',conflict:'المهمة مشغولة أو سبق إرسالها. حدّث المحادثة قبل المحاولة.',you:'أنت',assistant:'AYA SOFIA',prompt:'بماذا تريد أن أساعدك؟',send:'إرسال',stop:'إيقاف',working:'جارٍ التنفيذ…',loading:'جارٍ تحميل المحادثة…',retry:'تحديث',failed:'تعذّر إكمال الطلب أو تأكيده. حدّث المحادثة قبل المحاولة مرة أخرى.',unavailable:'الوكيل غير متاح لهذه الباقة.',attach:'إرفاق ملفات',create:'نتيجة قابلة للتنزيل',invalid:'حتى أربعة ملفات مدعومة، 2 ميغابايت لكل ملف و4 ميغابايت إجمالاً.',empty:'ابدأ محادثة',remove:'إزالة',model:'النموذج',choose:'اختر نموذجاً',vision:'يدعم الصور',search:'البحث عبر الإنترنت',sources:'مصادر البحث',limited:'لم تُعرض بعض المصادر.',noSources:'لم تُرجع مصادر.',searchDenied:'أوقف البحث أو اختر نموذجاً يدعم البحث. الحد الأقصى للسؤال 2048 بايت.',imageDenied:'أزل الصور أو اختر نموذجاً يدعم تحليل الصور.'},
 tr:{provisional:'Taslak yanıt — henüz kesinleşmedi',occupied:'Görev hâlâ etkin. Tekrar kontrol etmek için yenileyin.',cancelled:'Görevin iptali doğrulandı.',workerFailed:'Görev hatayla durdu. Yeniden denemeden önce sohbeti kontrol edin.',workerExited:'Çalışan durdu. Sonuç için kayıtlı sohbeti inceleyin.',unknown:'Görev sonucu doğrulanamadı. Tekrar kontrol etmek için yenileyin.',remaining:'Kalan mesajlar',messageLimit:'Mesaj sınırına ulaşıldı. Sağlayıcı ve token sınırları ayrıca geçerli olabilir.',admitted:'Görev kabul edildi',searching:'Web’de aranıyor…',modeling:'Yanıt oluşturuluyor…',tools:'Araçlar çalışıyor…',finalizing:'Sonuç tamamlanıyor…',stopping:'Durdurma istendi. Görev durumu kontrol ediliyor…',limit:'Kullanım sınırına ulaşıldı.',conflict:'Görev meşgul veya zaten gönderildi. Yeniden denemeden önce yenileyin.',you:'Siz',assistant:'AYA SOFIA',prompt:'Size nasıl yardımcı olabilirim?',send:'Gönder',stop:'Durdur',working:'Çalışıyor…',loading:'Sohbet yükleniyor…',retry:'Yenile',failed:'İstek tamamlanamadı veya doğrulanamadı. Tekrar denemeden önce yenileyin.',unavailable:'Bu pakette ajan kullanılamıyor.',attach:'Dosya ekle',create:'İndirilebilir sonuç',invalid:'En fazla dört desteklenen dosya, her biri 2 MB ve toplam 4 MB.',empty:'Sohbet başlat',remove:'Kaldır',model:'Model',choose:'Model seçin',vision:'Görseller desteklenir',search:'Web’de ara',sources:'Arama kaynakları',limited:'Bazı kaynaklar gösterilmedi.',noSources:'Kaynak bulunamadı.',searchDenied:'Aramayı kapatın veya arama destekli bir model seçin. Soru en fazla 2048 bayt olabilir.',imageDenied:'Görselleri kaldırın veya görsel destekli bir model seçin.'},
}
export function isAyaPowerConversation(){return (globalThis as {__AYA_POWER_BROWSER_TASK__?:unknown}).__AYA_POWER_BROWSER_TASK__===true}
const obj=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x)
const size=(s:string)=>new TextEncoder().encode(s).length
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
type Phase=typeof phases[number]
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
async function taskReceipt(taskId:string,signal:AbortSignal):Promise<ReceiptState>{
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
const imageName=(name:string)=>/\.(png|jpe?g|webp)$/i.test(name)
function validFiles(files:File[],vision=false){return files.length<=4&&files.reduce((n,f)=>n+f.size,0)<=maxTotal&&files.every(f=>f.size>0&&f.size<=maxFile&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(f.name)&&!f.name.includes('..')&&(/\.(pdf|docx|xlsx|txt|csv)$/i.test(f.name)||vision&&imageName(f.name)))}
async function encode(file:File){
 const bytes=new Uint8Array(await file.arrayBuffer())
 if(bytes.length!==file.size||bytes.length>maxFile)throw Error('AYA_FILE')
 let text=''
 for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192))
 return {fileName:file.name,base64:btoa(text)}
}
export function AyaPowerConversation({sessionId}:{sessionId:string}){return <PowerConversationSession key={sessionId} sessionId={sessionId}/>}
function PowerConversationSession({sessionId}:{sessionId:string}){
 const lang=document.documentElement.lang.split('-')[0],words=lang==='ar'?copy.ar:lang==='tr'?copy.tr:copy.en
 const [history,setHistory]=useState<History|null>(null),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0)
 const [selected,setSelected]=useState<string|null>(null)
 const selectedModel=history?.models.some(m=>m.id===selected)?selected:null
 const vision=history?.canUpload===true&&history.models.find(m=>m.id===selectedModel)?.vision===true
 const searchCapable=history?.models.find(m=>m.id===selectedModel)?.webSearch===true
 const [search,setSearch]=useState(false)
 const [phase,setPhase]=useState<Phase|null>(null),[stopRequested,setStopRequested]=useState(false),[previewText,setPreviewText]=useState('')
 const [uncertain,setUncertain]=useState(false),[checking,setChecking]=useState(false)
 const pendingTask=useRef<string|null>(null),receiptCheck=useRef<AbortController|null>(null)
 const phaseLabel=phase===null?words.working:phase==='admitted'?words.admitted:phase==='search'?words.searching:phase==='model'?words.modeling:phase==='tools'?words.tools:words.finalizing
 const [prompt,setPrompt]=useState(''),[files,setFiles]=useState<File[]>([]),[create,setCreate]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const running=useRef<AbortController|null>(null),mounted=useRef(true)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;running.current?.abort();receiptCheck.current?.abort()}},[])
 useEffect(()=>{
  const controller=new AbortController();let active=true
  setLoading(true)
  const timeout=window.setTimeout(()=>controller.abort(),15000)
  void (async()=>{
   try{
    const value=parseHistory(await json(await fetch(path+'?sessionId='+encodeURIComponent(sessionId),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal})),sessionId)
    if(active&&!controller.signal.aborted){setHistory(value);setSelected(previous=>previous===null?value.model:value.models.some(m=>m.id===previous)?previous:'');if(!value.canUpload)setFiles([]);if(!value.canCreate)setCreate(false)}
   }catch{if(active){setHistory(null);setError(words.failed)}}
   finally{window.clearTimeout(timeout);if(active)setLoading(false)}
  })()
  return()=>{active=false;window.clearTimeout(timeout);controller.abort()}
 },[sessionId,revision,words.failed])
 async function reconcile(){
  if(!pendingTask.current||receiptCheck.current)return
  const taskId=pendingTask.current,controller=new AbortController()
  receiptCheck.current=controller;setChecking(true)
  const timer=window.setTimeout(()=>controller.abort(),8000)
  try{
   const state=await taskReceipt(taskId,controller.signal)
   if(!mounted.current||controller.signal.aborted||pendingTask.current!==taskId)return
   if(state==='worker-exited'||state==='worker-failed'||state==='worker-cancelled'){
    pendingTask.current=null;setUncertain(false)
    setError(state==='worker-exited'?words.workerExited:state==='worker-failed'?words.workerFailed:words.cancelled)
    // An exited worker is not proof of answer delivery. Do not resend the
    // original draft automatically; reload the authoritative native history.
    if(state==='worker-exited'){setPrompt('');setFiles([]);setCreate(false);setSearch(false)}
   }else setError(state==='occupied'?words.occupied:words.unknown)
  }catch{if(mounted.current&&pendingTask.current===taskId)setError(words.unknown)}
  finally{
   window.clearTimeout(timer)
   if(receiptCheck.current===controller)receiptCheck.current=null
   if(mounted.current){setChecking(false);setRevision(n=>n+1)}
  }
 }
 async function send(){
  if(running.current||receiptCheck.current||loading||uncertain||!history?.canSubmit||!selectedModel||!prompt.trim()||size(prompt)>120000||!validFiles(files,vision)||files.length&&!history.canUpload||create&&!history.canCreate||search&&(!searchCapable||size(prompt)>2048))return
  const controller=new AbortController();running.current=controller;setBusy(true);setError('');setPhase(null);setPreviewText('');setStopRequested(false)
  const taskId=crypto.randomUUID(),submitted=prompt
  let dispatched=false
  try{
   const encoded=await Promise.all(files.map(encode))
   controller.signal.throwIfAborted()
   dispatched=true
   const response=await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:{'Content-Type':'application/json',Accept:progressType,'X-AYA-Task-Preview':'v1'},body:JSON.stringify({sessionId,taskId,model:selectedModel,prompt:submitted,deliverFiles:create,files:encoded,...(search?{webSearch:true}:{})})})
   const result=await readTask(response,taskId,controller.signal,p=>{if(mounted.current&&!controller.signal.aborted){setPhase(p);if(p==='model'||p==='tools')setPreviewText('')}},text=>{if(mounted.current&&!controller.signal.aborted)setPreviewText(previous=>previous+text)})
   if(!obj(result)||result.ok!==true||result.taskId!==taskId||result.state!=='worker-exited'||typeof result.finalText!=='string'||!result.finalText.trim()||size(result.finalText)>256*1024)throw Error('AYA_TASK')
   if(mounted.current&&!controller.signal.aborted){setPrompt('');setFiles([]);setCreate(false);setSearch(false)}
  }catch(e){if(mounted.current){if(dispatched){pendingTask.current=taskId;setUncertain(true)}setError(controller.signal.aborted?words.stopping:e instanceof Error&&e.message==='AYA_STATUS_429'?words.limit:e instanceof Error&&e.message==='AYA_STATUS_409'?words.conflict:words.failed)}}
  finally{
   if(running.current===controller)running.current=null
   if(mounted.current){setBusy(false);setPhase(null);setPreviewText('');if(pendingTask.current===taskId)void reconcile();else setRevision(n=>n+1)}
  }
 }
 return <section className={css.root} data-aya-power-conversation="" dir={lang==='ar'?'rtl':undefined}>
  <div className={css.history} aria-live="polite">
   {loading&&<p role="status">{words.loading}</p>}
   {!loading&&history?.messages.length===0&&<p className={css.empty}>{words.empty}</p>}
   {history?.messages.map((message,index)=><article key={index} className={message.role==='user'?css.user:css.assistant}>
    <strong>{message.role==='user'?words.you:words.assistant}</strong><div dir="auto">{message.text}</div>
    {message.sources&&<details className={css.sources}><summary>{words.sources} ({message.sources.length})</summary>
     {message.sources.length===0?<p>{words.noSources}</p>:<ul>{message.sources.map(s=><li key={s.url}><a href={s.url} target="_blank" rel="noopener noreferrer" dir="auto">{s.title||s.url}</a></li>)}</ul>}
     {message.truncated&&<p>{words.limited}</p>}
    </details>}
   </article>)}
   {busy&&!stopRequested&&previewText&&<article className={css.assistant} aria-live="off" data-aya-provisional-text=""><strong>{words.provisional}</strong><div dir="auto">{previewText}</div></article>}
   {busy&&<p className={css.progress} role="status"><span aria-hidden="true"/>{stopRequested?words.stopping:phaseLabel}</p>}
   {checking&&<p role="status">{words.stopping}</p>}
   {error&&<p role="alert">{error}</p>}
  </div>
  <AyaPublicArtifacts sessionId={sessionId} running={busy}/>
  <form className={css.composer} onSubmit={event=>{event.preventDefault();void send()}}>
   {!loading&&history&&!history.canSubmit&&<p>{history.messageRemaining===0?words.messageLimit:words.unavailable}</p>}
   {!loading&&history?.messageRemaining!==undefined&&<span dir="auto" className={css.model}>{words.remaining}: {history.messageRemaining}</span>}
   <textarea aria-label={words.prompt} placeholder={words.prompt} dir="auto" value={prompt} disabled={busy||loading||!history?.canSubmit} onChange={event=>setPrompt(event.currentTarget.value)} rows={3}/>
   {files.length>0&&<div className={css.controls}>{files.map((file,index)=><button type="button" key={index} disabled={busy} onClick={()=>setFiles(f=>f.filter((_,i)=>i!==index))}>{words.remove}: {file.name}</button>)}</div>}
   <div className={css.controls}>
    {history?.canUpload&&<label>{words.attach}<input type="file" aria-label={words.attach} multiple accept={'.pdf,.docx,.xlsx,.txt,.csv'+(vision?',.png,.jpg,.jpeg,.webp':'')} disabled={busy||loading||!history.canSubmit} onChange={event=>{const selected=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';if(validFiles(selected,vision)){setFiles(selected);setError('')}else setError(words.invalid)}}/></label>}
    {(searchCapable||search)&&<label><input type="checkbox" checked={search} disabled={busy||loading||!history?.canSubmit} onChange={event=>setSearch(event.currentTarget.checked)}/>{words.search}</label>}
    {search&&(!searchCapable||size(prompt)>2048)&&<span role="status">{words.searchDenied}</span>}
    {history?.canCreate&&<label><input type="checkbox" checked={create} disabled={busy||loading||!history.canSubmit} onChange={event=>setCreate(event.currentTarget.checked)}/>{words.create}</label>}
    {history&&history.models.length>0&&<label className={css.model}>{words.model}
     <select dir="auto" aria-label={words.model} value={selectedModel??''} disabled={busy||loading||!history.canSubmit} onChange={event=>{const next=event.currentTarget.value;if(history.models.some(m=>m.id===next))setSelected(next)}}>
      <option value="" disabled>{words.choose}</option>
      {history.models.map(m=><option key={m.id} value={m.id}>{m.label}{m.vision?' · '+words.vision:''}</option>)}
     </select>
    </label>}
    {files.some(f=>imageName(f.name))&&!vision&&<span role="status">{words.imageDenied}</span>}
    {busy?<button type="button" disabled={stopRequested} onClick={()=>{setStopRequested(true);setPreviewText('');running.current?.abort()}}>{words.stop}</button>:<button type="submit" disabled={uncertain||checking||loading||!history?.canSubmit||!selectedModel||!prompt.trim()||size(prompt)>120000||!validFiles(files,vision)||search&&(!searchCapable||size(prompt)>2048)}>{words.send}</button>}
    <button type="button" disabled={busy||checking||loading} onClick={()=>{if(pendingTask.current){void reconcile();return}setError('');setRevision(n=>n+1)}}>{words.retry}</button>
   </div>
  </form>
 </section>
}
