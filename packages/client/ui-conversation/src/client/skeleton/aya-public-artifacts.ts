/** Presentation only. Never trust a response-provided URL; the authenticated
 * server independently checks session and artifact ownership on every read. */
export const deliveryPath = '/api/ai-builder/v5/harness/power-delivery'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export type AyaArtifact = { id: string; fileName: string; byteCount: number }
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
    result.push({ id: row.id, fileName: row.fileName, byteCount: row.byteCount })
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
  if (!canPreviewArtifact(file) || !response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/octet-stream' ||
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
