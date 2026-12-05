import { describe, expect, it } from 'vitest'
import { AyaPublicPreferences, isAyaPublicPath } from '../src/client/aya-public-preferences.ts'
describe('public AYA presentation preferences', () => {
  it('persists locale and appearance within only the verified identity namespace', () => {
    const data = new Map<string,string>()
    const storage = { getItem: (key:string) => data.get(key) ?? null, setItem: (key:string,value:string) => { data.set(key,value) } }
    const one = new AyaPublicPreferences('a'.repeat(64),storage)
    one.set('locale','ar'); one.set('theme','dark')
    const same = new AyaPublicPreferences('a'.repeat(64),storage)
    expect(same.get('locale')).toBe('ar'); expect(same.get('theme')).toBe('dark')
    const other = new AyaPublicPreferences('b'.repeat(64),storage)
    expect(other.get('locale')).toBeNull(); expect(other.get('theme')).toBeNull()
    const anonymous = new AyaPublicPreferences(null,storage)
    anonymous.set('locale','tr'); expect(anonymous.get('locale')).toBe('tr')
    expect(data.size).toBe(2)
  })
  it('keeps owner routes outside public preference scope', () => {
    expect(isAyaPublicPath('/aya-public-harness/')).toBe(true)
    expect(isAyaPublicPath('/aya-harness/')).toBe(false)
    expect(isAyaPublicPath('/aya-public-harness-other')).toBe(false)
  })
})
