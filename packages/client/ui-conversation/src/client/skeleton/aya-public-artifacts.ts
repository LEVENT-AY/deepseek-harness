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
