/** Single public task-mode transcript. Native private history is authoritative;
 * the old public text composer is not mounted in this deployment mode.
 * No local storage, no raw HTML, no automatic resubmission. */
import { useEffect, useRef, useState } from 'react'
import { AyaPublicArtifacts } from './AyaPublicArtifacts.tsx'
import css from './AyaPowerConversation.module.css'
import { imageName, loadPowerHistory, size, submitPowerTask, taskReceipt, validFiles } from './aya-power-transport.ts'
import type { History, Phase } from './aya-power-transport.ts'
const copy={
 en:{provisional:'Draft response — not finalized',occupied:'The task is still active. Refresh to check again.',cancelled:'Task cancellation confirmed.',workerFailed:'Task stopped with an error. Review the conversation before retrying.',workerExited:'Worker stopped. Review the saved conversation for the result.',unknown:'Task outcome is not confirmed. Refresh to check again.',remaining:'Messages remaining',messageLimit:'Message limit reached. Your plan may also have separate provider and token limits.',admitted:'Task accepted',searching:'Searching the web…',modeling:'Generating response…',tools:'Executing tools…',finalizing:'Finalizing result…',stopping:'Stop requested. Checking task status…',limit:'Usage limit reached.',conflict:'Task is busy or already submitted. Refresh before retrying.',you:'You',assistant:'AYA SOFIA',prompt:'What would you like to do?',send:'Send',stop:'Stop',working:'Working…',loading:'Loading conversation…',retry:'Refresh',failed:'Unable to complete or confirm the request. Refresh before trying again.',unavailable:'The agent is not available for this plan.',attach:'Attach files',create:'Downloadable result',invalid:'Up to four supported files, 2 MB each and 4 MB total.',empty:'Start a conversation',remove:'Remove',model:'Model',choose:'Choose a model',vision:'Images supported',search:'Search the web',sources:'Search sources',limited:'Some sources were omitted.',noSources:'No sources returned.',searchDenied:'Turn off search or select a search-capable model. Search questions must be at most 2048 bytes.',imageDenied:'Remove images or select a vision-capable model.'},
 ar:{provisional:'مسودة الجواب — غير نهائية',occupied:'المهمة ما زالت نشطة. حدّث للتحقق مجدداً.',cancelled:'تم تأكيد إلغاء المهمة.',workerFailed:'توقفت المهمة بسبب خطأ. راجع المحادثة قبل المحاولة مجدداً.',workerExited:'انتهى تشغيل العامل. راجع المحادثة المحفوظة لمعرفة النتيجة.',unknown:'حالة المهمة غير مؤكدة. حدّث للتحقق مجدداً.',remaining:'الرسائل المتبقية',messageLimit:'تم بلوغ حد الرسائل. قد توجد أيضاً حدود مستقلة للنموذج والتوكنات.',admitted:'تم قبول المهمة',searching:'جارٍ البحث عبر الإنترنت…',modeling:'جارٍ توليد الجواب…',tools:'جارٍ تنفيذ الأدوات…',finalizing:'جارٍ إنهاء النتيجة…',stopping:'تم طلب الإيقاف. جارٍ التحقق من حالة المهمة…',limit:'تم بلوغ حد الاستخدام.',conflict:'المهمة مشغولة أو سبق إرسالها. حدّث المحادثة قبل المحاولة.',you:'أنت',assistant:'AYA SOFIA',prompt:'بماذا تريد أن أساعدك؟',send:'إرسال',stop:'إيقاف',working:'جارٍ التنفيذ…',loading:'جارٍ تحميل المحادثة…',retry:'تحديث',failed:'تعذّر إكمال الطلب أو تأكيده. حدّث المحادثة قبل المحاولة مرة أخرى.',unavailable:'الوكيل غير متاح لهذه الباقة.',attach:'إرفاق ملفات',create:'نتيجة قابلة للتنزيل',invalid:'حتى أربعة ملفات مدعومة، 2 ميغابايت لكل ملف و4 ميغابايت إجمالاً.',empty:'ابدأ محادثة',remove:'إزالة',model:'النموذج',choose:'اختر نموذجاً',vision:'يدعم الصور',search:'البحث عبر الإنترنت',sources:'مصادر البحث',limited:'لم تُعرض بعض المصادر.',noSources:'لم تُرجع مصادر.',searchDenied:'أوقف البحث أو اختر نموذجاً يدعم البحث. الحد الأقصى للسؤال 2048 بايت.',imageDenied:'أزل الصور أو اختر نموذجاً يدعم تحليل الصور.'},
 tr:{provisional:'Taslak yanıt — henüz kesinleşmedi',occupied:'Görev hâlâ etkin. Tekrar kontrol etmek için yenileyin.',cancelled:'Görevin iptali doğrulandı.',workerFailed:'Görev hatayla durdu. Yeniden denemeden önce sohbeti kontrol edin.',workerExited:'Çalışan durdu. Sonuç için kayıtlı sohbeti inceleyin.',unknown:'Görev sonucu doğrulanamadı. Tekrar kontrol etmek için yenileyin.',remaining:'Kalan mesajlar',messageLimit:'Mesaj sınırına ulaşıldı. Sağlayıcı ve token sınırları ayrıca geçerli olabilir.',admitted:'Görev kabul edildi',searching:'Web’de aranıyor…',modeling:'Yanıt oluşturuluyor…',tools:'Araçlar çalışıyor…',finalizing:'Sonuç tamamlanıyor…',stopping:'Durdurma istendi. Görev durumu kontrol ediliyor…',limit:'Kullanım sınırına ulaşıldı.',conflict:'Görev meşgul veya zaten gönderildi. Yeniden denemeden önce yenileyin.',you:'Siz',assistant:'AYA SOFIA',prompt:'Size nasıl yardımcı olabilirim?',send:'Gönder',stop:'Durdur',working:'Çalışıyor…',loading:'Sohbet yükleniyor…',retry:'Yenile',failed:'İstek tamamlanamadı veya doğrulanamadı. Tekrar denemeden önce yenileyin.',unavailable:'Bu pakette ajan kullanılamıyor.',attach:'Dosya ekle',create:'İndirilebilir sonuç',invalid:'En fazla dört desteklenen dosya, her biri 2 MB ve toplam 4 MB.',empty:'Sohbet başlat',remove:'Kaldır',model:'Model',choose:'Model seçin',vision:'Görseller desteklenir',search:'Web’de ara',sources:'Arama kaynakları',limited:'Bazı kaynaklar gösterilmedi.',noSources:'Kaynak bulunamadı.',searchDenied:'Aramayı kapatın veya arama destekli bir model seçin. Soru en fazla 2048 bayt olabilir.',imageDenied:'Görselleri kaldırın veya görsel destekli bir model seçin.'},
}
export function isAyaPowerConversation(){return (globalThis as {__AYA_POWER_BROWSER_TASK__?:unknown}).__AYA_POWER_BROWSER_TASK__===true}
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
    const value=await loadPowerHistory(sessionId,controller.signal)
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
   await submitPowerTask({sessionId,taskId,model:selectedModel,prompt:submitted,deliverFiles:create,files,webSearch:search},
    controller.signal,()=>{dispatched=true},
    p=>{if(mounted.current&&!controller.signal.aborted){setPhase(p);if(p==='model'||p==='tools')setPreviewText('')}},
    text=>{if(mounted.current&&!controller.signal.aborted)setPreviewText(previous=>previous+text)})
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
