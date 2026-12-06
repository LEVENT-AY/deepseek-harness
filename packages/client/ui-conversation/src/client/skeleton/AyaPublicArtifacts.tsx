/** Native transcript extension: show only real, owner-scoped published files.
 * No polling loop, no second header, no inline execution or fake output. */
import { useEffect, useState } from 'react'
import { artifactDownload, deliveryPath, parseAyaArtifacts, type AyaArtifact } from './aya-public-artifacts.ts'
import css from './AyaPublicArtifacts.module.css'
const copy = {
  ar: { heading: 'الملفات', download: 'تنزيل' },
  tr: { heading: 'Dosyalar', download: 'İndir' },
  en: { heading: 'Files', download: 'Download' },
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
        <a key={file.id} className={css.file} href={artifactDownload(file.id)} download={file.fileName} aria-label={words.download + ': ' + file.fileName}>
          <span dir="auto" className={css.name}>{file.fileName}</span>
          <span className={css.action}>{Math.ceil(file.byteCount / 1024)} KB · {words.download}</span>
        </a>
      ))}
    </section>
  )
}
