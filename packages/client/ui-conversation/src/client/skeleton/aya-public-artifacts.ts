/** Presentation only. Never trust a response-provided URL; the authenticated
 * server independently checks session and artifact ownership on every read. */
export const deliveryPath = '/api/ai-builder/v5/harness/power-delivery'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export type AyaArtifact = { id: string; fileName: string; byteCount: number; interactivePreview?: true }
export function artifactDownload(id: string): string {
  if (!uuid.test(id)) throw new Error('INVALID_ARTIFACT_ID')
  return deliveryPath + '?artifactId=' + encodeURIComponent(id)
}
export function parseAyaArtifacts(value: unknown): AyaArtifact[] {
  if (typeof value !== 'object' || value === null || !('ok' in value) || value.ok !== true || !('artifacts' in value) || !Array.isArray(value.artifacts) || value.artifacts.length > 16) return []
  const result: AyaArtifact[] = []
  const seen = new Set<string>()
  for (const row of value.artifacts) {
    if (typeof row !== 'object' || row === null || typeof row.id !== 'string' || !uuid.test(row.id) || seen.has(row.id) || typeof row.fileName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(row.fileName) || row.fileName.includes('..') || !Number.isSafeInteger(row.byteCount) || row.byteCount < 1 || row.byteCount > 2 * 1024 * 1024) return []
    seen.add(row.id)
    result.push({ id: row.id, fileName: row.fileName, byteCount: row.byteCount, ...(row.interactivePreview === true && /\.html$/i.test(row.fileName) && row.byteCount <= 128 * 1024 ? { interactivePreview: true as const } : {}) })
  }
  return result
}

/** Bounded source/text preview. Never interpret artifact bytes as markup,
 * JavaScript, CSS, a URL or an iframe document in the AYA origin. */
export const previewLimit = 128 * 1024
export function canPreviewArtifact(file: AyaArtifact): boolean {
  return file.byteCount <= previewLimit && /\.(?:txt|md|csv|json|html?|css|js|ts|tsx|jsx|xml|yaml|yml|log|py|sql)$/i.test(file.fileName)
}
export async function readArtifactPreview(response: Response, file: AyaArtifact, signal: AbortSignal): Promise<string> {
  if (!canPreviewArtifact(file) || !response.ok || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/octet-stream' ||
    response.headers.get('content-length') !== String(file.byteCount) || !response.body) throw new Error('ARTIFACT_PREVIEW_DENIED')
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0, text = ''
  try {
    for (;;) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > file.byteCount || bytes > previewLimit) throw new Error('ARTIFACT_PREVIEW_LIMIT')
      text += decoder.decode(chunk.value, { stream: true })
    }
    text += decoder.decode()
    if (bytes !== file.byteCount || text.includes('\0')) throw new Error('ARTIFACT_PREVIEW_INVALID')
    return text
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

// Static visual projection only. Parse inside an inert template, then emit
// only a fixed vocabulary with ZERO user-controlled attributes or styles.
// Do not render raw HTML, script, links, forms, SVG, network URLs or CSS.
// Arbitrary JS applications require a separate execution-origin design.
const previewTags = new Set('main article section header footer aside nav div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre code strong b em i u s small mark sub sup table caption thead tbody tfoot tr th td figure figcaption details summary br hr'.split(' '))
const omitTags = new Set('script style template noscript iframe frame object embed link meta base img picture source audio video track svg math canvas form input button select textarea option'.split(' '))
const escapePreview = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export function canVisualizeArtifact(file: AyaArtifact): boolean {
  return canPreviewArtifact(file) && /\.html?$/i.test(file.fileName)
}
export function staticHtmlPreview(source: string, doc: Document): string {
  if (source.length > previewLimit) throw new Error('ARTIFACT_PREVIEW_LIMIT')
  const template = doc.createElement('template')
  template.innerHTML = source
  let count = 0, length = 0
  const bounded = (s: string) => {
    length += s.length
    if (length > 4 * previewLimit) throw new Error('ARTIFACT_PREVIEW_LIMIT')
    return s
  }
  function visit(node: Node, depth: number): string {
    if (++count > 4096 || depth > 48) throw new Error('ARTIFACT_PREVIEW_LIMIT')
    if (node.nodeType === 3) return bounded(escapePreview(node.textContent ?? ''))
    if (node.nodeType !== 1) return ''
    const el = node as Element, tag = el.localName
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || omitTags.has(tag)) return ''
    const children = Array.from(el.childNodes).map(child => visit(child, depth + 1)).join('')
    if (!previewTags.has(tag)) return children
    if (tag === 'br' || tag === 'hr') return bounded('<' + tag + '>')
    return bounded('<' + tag + '>') + children + bounded('</' + tag + '>')
  }
  const html = Array.from(template.content.childNodes).map(node => visit(node, 0)).join('')
  return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><meta name="referrer" content="no-referrer"><style>body{font:16px system-ui,sans-serif;line-height:1.5;margin:24px;color:#172033;background:#fff;overflow-wrap:anywhere}pre{white-space:pre-wrap}table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:6px}blockquote{border-inline-start:3px solid #aaa;padding-inline-start:12px}details{border:1px solid #ccc;padding:8px}</style></head><body>' + html + '</body></html>'
}
