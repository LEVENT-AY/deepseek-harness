/** Native transcript extension: show only real, owner-scoped published files.
 * No polling loop, no second header, no inline execution or fake output. */
import { useEffect, useState, type MouseEvent } from 'react'
import { artifactDownload, deliveryPath, parseAyaArtifacts, canPreviewArtifact, canVisualizeArtifact, staticHtmlPreview, readArtifactPreview, type AyaArtifact } from './aya-public-artifacts.ts'
import css from './AyaPublicArtifacts.module.css'
const copy = {
  ar: { interactive: 'تشغيل المعاينة', restart: 'إعادة التشغيل', click: 'انقر داخل المعاينة للتفاعل', limit: 'تم بلوغ حد التفاعل. أعد التشغيل للمتابعة.', heading: 'الملفات', download: 'تنزيل', preview: 'عرض النص', visual: 'معاينة مرئية', limited: 'عرض ثابت بدون JavaScript أو الموارد الخارجية', close: 'إغلاق', loading: 'جارٍ تحميل الملف', unavailable: 'تعذّر عرض الملف. يمكنك محاولة تنزيله.' },
  tr: { interactive: 'Etkileşimli önizleme', restart: 'Yeniden başlat', click: 'Etkileşim için önizlemeye tıklayın', limit: 'Etkileşim sınırı doldu. Yeniden başlatın.', heading: 'Dosyalar', download: 'İndir', preview: 'Metni göster', visual: 'Görsel önizleme', limited: 'JavaScript ve dış kaynaklar olmadan statik görünüm', close: 'Kapat', loading: 'Dosya yükleniyor', unavailable: 'Dosya önizlenemedi. İndirmeyi deneyebilirsiniz.' },
  en: { interactive: 'Interactive preview', restart: 'Restart', click: 'Click the preview to interact', limit: 'Interaction limit reached. Restart to continue.', heading: 'Files', download: 'Download', preview: 'View text', visual: 'Visual preview', limited: 'Static view without JavaScript or external resources', close: 'Close', loading: 'Loading file', unavailable: 'Preview unavailable. You can try downloading the file.' },
}
async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !response.body) throw new Error('ARTIFACT_RESPONSE')
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > 32768) throw new Error('ARTIFACT_RESPONSE_LIMIT')
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
export function AyaPublicArtifacts({ sessionId, running }: { sessionId: string; running: boolean }) {
  const [result, setResult] = useState<{ sessionId: string; running: boolean; revision: number; files: AyaArtifact[] } | null>(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const refresh = () => setRevision(n => n + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 8000)
    const publish = (files: AyaArtifact[]) => {
      if (!controller.signal.aborted) setResult({ sessionId, running, revision, files })
    }
    void (async () => {
      try {
        const response = await fetch(deliveryPath + '?sessionId=' + encodeURIComponent(sessionId), {
          credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
        })
        const rows = response.ok ? parseAyaArtifacts(await readBoundedJson(response)) : []
        publish(rows)
      } catch {
        publish([])
      } finally {
        window.clearTimeout(timeout)
      }
    })()
    return () => { window.clearTimeout(timeout); controller.abort() }
  }, [sessionId, running, revision])
  const lang = document.documentElement.lang.split('-')[0]
  const words = lang === 'ar' ? copy.ar : lang === 'tr' ? copy.tr : copy.en
  // A render for a different session or refresh cannot show stale metadata,
  // even before React runs the cleanup effect for the old fetch.
  const files = result?.sessionId === sessionId && result.running === running && result.revision === revision ? result.files : []
  if (files.length === 0) return null
  return (
    <section className={css.files} aria-label={words.heading} data-aya-session-artifacts="">
      <h3>{words.heading}</h3>
      {files.map(file => (
        <ArtifactRow key={JSON.stringify([sessionId, running, revision, file.id, file.fileName, file.byteCount])} file={file} sessionId={sessionId} words={words} />
      ))}
    </section>
  )
}

/** Unmount on session/turn/focus invalidation: abort the old fetch and never
 * display another session's text, even if a transport ignores cancellation. */
function ArtifactRow({ file, sessionId, words }: { file: AyaArtifact; sessionId: string; words: typeof copy.en }) {
  const [open, setOpen] = useState<'source' | 'visual' | 'interactive' | null>(null)
  const [result, setResult] = useState<{ kind: 'ready'; text: string; html?: string } | { kind: 'error' } | null>(null)
  useEffect(() => {
    if (!open || open === 'interactive') return
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => { controller.abort(); if (active) setResult({ kind: 'error' }) }, 8000)
    void (async () => {
      try {
        const response = await fetch(artifactDownload(file.id), { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal })
        const text = await readArtifactPreview(response, file, controller.signal)
        const html = open === 'visual' ? staticHtmlPreview(text, document) : undefined
        if (active && !controller.signal.aborted) setResult({ kind: 'ready', text, ...(html === undefined ? {} : { html }) })
      } catch {
        if (active && !controller.signal.aborted) setResult({ kind: 'error' })
      } finally {
        window.clearTimeout(timeout)
      }
    })()
    return () => { active = false; controller.abort(); window.clearTimeout(timeout) }
  }, [open, file])
  function toggle(mode: 'source' | 'visual' | 'interactive') { setResult(null); setOpen(value => value === mode ? null : mode) }
  return (
    <div className={css.file}>
      <span dir="auto" className={css.name}>{file.fileName}</span>
      <div className={css.actions}>
        <span className={css.action}>{Math.ceil(file.byteCount / 1024)} KB</span>
        {canPreviewArtifact(file) && <button type="button" className={css.control} aria-expanded={open === 'source'} aria-label={(open === 'source' ? words.close : words.preview) + ': ' + file.fileName} onClick={() => toggle('source')}>{open === 'source' ? words.close : words.preview}</button>}
        {canVisualizeArtifact(file) && <button type="button" className={css.control} aria-expanded={open === 'visual'} aria-label={(open === 'visual' ? words.close : words.visual) + ': ' + file.fileName} onClick={() => toggle('visual')}>{open === 'visual' ? words.close : words.visual}</button>}
        {file.interactivePreview && <button type="button" className={css.control} aria-expanded={open === 'interactive'} onClick={() => toggle('interactive')}>{open === 'interactive' ? words.close : words.interactive}</button>}
        <a className={css.control} href={artifactDownload(file.id)} download={file.fileName} aria-label={words.download + ': ' + file.fileName}>{words.download}</a>
      </div>
      {open === 'interactive' && <InteractivePreview file={file} sessionId={sessionId} words={words} />}
      {open && open !== 'interactive' && <div className={css.preview}>
        {result?.kind === 'ready' ? (open === 'visual' && result.html !== undefined ? <>
          <p>{words.limited}</p>
          <iframe className={css.frame} title={words.visual + ': ' + file.fileName} sandbox="" referrerPolicy="no-referrer" srcDoc={result.html} />
        </> : <pre dir="auto" tabIndex={0}>{result.text}</pre>) : <p role="status">{result?.kind === 'error' ? words.unavailable : words.loading}</p>}
      </div>}
    </div>
  )
}

type Click = { x: number; y: number }
/** Render only the fixed-size raster returned by the offline browser. Never
 * mount the generated page, execute its JS or follow its links in AYA. */
function InteractivePreview({file,sessionId,words}:{file:AyaArtifact;sessionId:string;words:typeof copy.en}){
 const [clicks,setClicks]=useState<Click[]>([]),[revision,setRevision]=useState(0)
 const [frame,setFrame]=useState<{clicks:Click[];revision:number;url:string}|null>(null),[failed,setFailed]=useState(false)
 const current=frame?.clicks===clicks&&frame.revision===revision?frame:null
 useEffect(()=>{
  const ctl=new AbortController();let active=true
  setFailed(false)
  const timeout=window.setTimeout(()=>{ctl.abort();if(active)setFailed(true)},56000)
  void(async()=>{
   try{
    const r=await fetch('/api/ai-builder/v5/harness/power-preview',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},signal:ctl.signal,body:JSON.stringify({sessionId,artifactId:file.id,actions:clicks})})
    if(!r.ok||!r.body||!r.headers.get('content-type')?.startsWith('application/json'))throw Error('PREVIEW')
    const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let n=0,raw=''
    try{for(;;){const c=await reader.read();if(c.done)break;n+=c.value.length;if(n>550*1024)throw Error('PREVIEW');raw+=decoder.decode(c.value,{stream:true})}raw+=decoder.decode()}
    finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
    const v=JSON.parse(raw),p=v?.preview
    if(v?.ok!==true||v.artifactId!==file.id||p?.mime!=='image/jpeg'||p.width!==960||p.height!==640||typeof p.base64!=='string'||p.base64.length>524288||p.base64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(p.base64))throw Error('PREVIEW')
    const bytes=atob(p.base64)
    if(bytes.length<4||bytes.charCodeAt(0)!==255||bytes.charCodeAt(1)!==216||bytes.charCodeAt(bytes.length-2)!==255||bytes.charCodeAt(bytes.length-1)!==217)throw Error('PREVIEW')
    if(active&&!ctl.signal.aborted)setFrame({clicks,revision,url:'data:image/jpeg;base64,'+p.base64})
   }catch{if(active&&!ctl.signal.aborted)setFailed(true)}
   finally{window.clearTimeout(timeout)}
  })()
  return()=>{active=false;ctl.abort();window.clearTimeout(timeout)}
 },[clicks,revision,file.id,sessionId])
 const interact=(e:MouseEvent<HTMLImageElement>)=>{
  if(!current||clicks.length>=8)return
  const rect=e.currentTarget.getBoundingClientRect()
  if(rect.width<=0||rect.height<=0)return
  const x=Math.floor((e.clientX-rect.left)/rect.width*960),y=Math.floor((e.clientY-rect.top)/rect.height*640)
  if(x>=0&&x<960&&y>=0&&y<640)setClicks([...clicks,{x,y}])
 }
 return <section className={css.preview}>
  <button type="button" className={css.control} onClick={()=>{setClicks([]);setRevision(n=>n+1)}}>{words.restart}</button>
  {current?<><p>{clicks.length>=8?words.limit:words.click}</p><img className={css.interactiveImage} src={current.url} alt={words.interactive} width={960} height={640} onClick={interact} draggable={false}/></>:<p role="status">{failed?words.unavailable:words.loading}</p>}
 </section>
}
