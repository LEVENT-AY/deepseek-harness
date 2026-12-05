/** Local presentation preferences, never an authorization or Host settings channel. */
export class AyaPublicPreferences {
  private readonly memory = new Map<string, string>()
  constructor(readonly scope: string | null, private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>, readonly appearance?: AyaAppearance) {}
  private key(field: string): string | null {
    return this.scope !== null && /^[a-f0-9]{64}$/.test(this.scope) ? 'aya.ui.v1.' + this.scope + '.' + field : null
  }
  get(field: string): string | null {
    if (this.memory.has(field)) return this.memory.get(field) ?? null
    const key = this.key(field)
    try { return key === null ? null : this.storage?.getItem(key) ?? null } catch { return null }
  }
  set(field: string, value: string): void {
    this.memory.set(field, value)
    const key = this.key(field)
    try { if (key !== null) this.storage?.setItem(key, value) } catch { /* volatile fallback */ }
  }
}
export function isAyaPublicPath(path: string): boolean {
  return path === '/aya-public-harness' || path.startsWith('/aya-public-harness/')
}
export type AyaAppearance = { brandName: string; brandColor: string; defaultLocale: 'auto' | 'en' | 'ar' | 'tr' }
export function readAyaAppearance(value: unknown): AyaAppearance | undefined {
  if (typeof value !== 'object' || value === null || !('brandName' in value) || !('brandColor' in value) || !('defaultLocale' in value)) return undefined
  const { brandName, brandColor, defaultLocale } = value
  if (typeof brandName !== 'string' || brandName.trim().length < 1 || brandName.trim().length > 40 || /[\p{Cc}\p{Cf}<>]/u.test(brandName)) return undefined
  if (typeof brandColor !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(brandColor)) return undefined
  if (defaultLocale !== 'auto' && defaultLocale !== 'en' && defaultLocale !== 'ar' && defaultLocale !== 'tr') return undefined
  return { brandName: brandName.trim(), brandColor, defaultLocale }
}
export async function loadAyaPublicPreferences(): Promise<AyaPublicPreferences | undefined> {
  if (typeof window === 'undefined' || !isAyaPublicPath(window.location.pathname)) return undefined
  let scope: string | null = null
  let appearance: AyaAppearance | undefined
  try {
    const response = await fetch('/api/ai-builder/v5/harness/native-ui', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(2500) })
    const data: unknown = response.ok ? await response.json() : null
    if (typeof data === 'object' && data !== null && 'ok' in data && data.ok === true && 'preferenceScope' in data
      && typeof data.preferenceScope === 'string' && /^[a-f0-9]{64}$/.test(data.preferenceScope)) scope = data.preferenceScope
    if (typeof data === 'object' && data !== null && 'ok' in data && data.ok === true && 'appearance' in data) appearance = readAyaAppearance(data.appearance)
  } catch { /* never fall back to shared Host writes */ }
  let storage: Storage | undefined
  try { storage = window.localStorage } catch { /* volatile fallback */ }
  if (appearance !== undefined) {
    document.documentElement.dataset.ayaPublicBrandName = appearance.brandName
    document.documentElement.style.setProperty('--aya-public-brand-color', appearance.brandColor)
  }
  return new AyaPublicPreferences(scope, storage, appearance)
}
