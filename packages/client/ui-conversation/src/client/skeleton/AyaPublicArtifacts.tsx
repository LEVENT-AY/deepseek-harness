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
export function AyaPublicArtifacts({ sessionId, running }: { sessionId: string; running: boolean }) {
  const [files, setFiles] = useState<AyaArtifact[]>([])
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const refresh = () => setRevision(n => n + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    // Clear any previously displayed result during revalidation.
    setFiles([])
    void (async () => {
      try {
        const response = await fetch(deliveryPath + '?sessionId=' + encodeURIComponent(sessionId), {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        })
        const rows = response.ok ? parseAyaArtifacts(await response.json()) : []
        if (!controller.signal.aborted) setFiles(rows)
      } catch {
        if (!controller.signal.aborted) setFiles([])
      }
    })()
    return () => controller.abort()
  }, [sessionId, running, revision])
  const lang = document.documentElement.lang.split('-')[0]
  const words = lang === 'ar' ? copy.ar : lang === 'tr' ? copy.tr : copy.en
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
