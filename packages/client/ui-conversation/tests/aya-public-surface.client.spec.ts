import { describe, expect, it } from 'vitest'
import { isAyaPublicSurface } from '../src/client/skeleton/aya-public-surface.ts'

describe('AYA public presentation scope', () => {
  it('includes only the canonical public mount and its children', () => {
    expect(isAyaPublicSurface('/aya-public-harness')).toBe(true)
    expect(isAyaPublicSurface('/aya-public-harness/')).toBe(true)
    expect(isAyaPublicSurface('/aya-public-harness/session/123')).toBe(true)
    for (const path of ['/', '/aya-harness/', '/aya-public-harness-other', '/admin', '/dashboard', '']) expect(isAyaPublicSurface(path)).toBe(false)
  })
})
