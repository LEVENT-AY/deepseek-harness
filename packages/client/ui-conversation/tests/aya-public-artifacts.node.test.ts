import assert from 'node:assert/strict'
import { test } from 'node:test'
import { artifactDownload, parseAyaArtifacts } from '../src/client/skeleton/aya-public-artifacts.ts'
const id = 'b129f3c0-2e30-4cca-8891-70c03b272cf1'
const row = { id, fileName: 'result.pdf', byteCount: 1024 }
test('only validated artifact metadata and local download links', () => {
  assert.deepEqual(parseAyaArtifacts({ ok: true, artifacts: [{ ...row, downloadPath: 'https://example.invalid' }] }), [row])
  assert.equal(artifactDownload(id), '/api/ai-builder/v5/harness/power-delivery?artifactId=' + id)
  assert.throws(() => artifactDownload('https://example.invalid'))
})
test('malformed, duplicate, excessive, unavailable or unsafe results never display', () => {
  for (const value of [null, { ok: false }, { ok: true, artifacts: [row, row] }, { ok: true, artifacts: [{ ...row, fileName: '../a' }] }, { ok: true, artifacts: [{ ...row, byteCount: 0 }] }, { ok: true, artifacts: [{ ...row, byteCount: 2097153 }] }, { ok: true, artifacts: Array(17).fill(row) }]) {
    assert.deepEqual(parseAyaArtifacts(value), [])
  }
})
