/** Account projection for the public AYA conversation header only. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import css from './ConversationRoot.module.css'

type Summary = { account: 'guest' | 'account'; plan: 'GUEST' | 'STARTER' | 'PRO' | 'BUSINESS'; availability: 'available' | 'unavailable'; remainingAttempts: number | null }
function parseSummary(value: unknown): Summary | null {
  if (typeof value !== 'object' || value === null || !('ok' in value) || value.ok !== true || !('summary' in value)) return null
  const s = value.summary
  if (typeof s !== 'object' || s === null || !('account' in s) || !('plan' in s) || !('availability' in s) || !('remainingAttempts' in s)) return null
  if (s.account !== 'guest' && s.account !== 'account') return null
  if (s.plan !== 'GUEST' && s.plan !== 'STARTER' && s.plan !== 'PRO' && s.plan !== 'BUSINESS') return null
  if (s.availability !== 'available' && s.availability !== 'unavailable') return null
  if (s.remainingAttempts !== null && (typeof s.remainingAttempts !== 'number' || !Number.isSafeInteger(s.remainingAttempts) || s.remainingAttempts < 0)) return null
  return { account: s.account, plan: s.plan, availability: s.availability, remainingAttempts: s.remainingAttempts }
}

type LocaleFace = Pick<LocaleRuntime, 'getSnapshot' | 'subscribe' | 'setLocale'>
const copy = {
 en: { account: 'Account', myAccount: 'My account', loading: 'Loading…', unavailable: 'Account status unavailable', plan: 'Plan', remaining: 'Remaining attempts', paused: 'AI currently unavailable', login: 'Log in', signup: 'Create account', billing: 'Subscription and billing', plans: 'View plans', language: 'Language', logout: 'Sign out' },
 ar: { account: 'الحساب', myAccount: 'حسابي', loading: 'جاري التحميل…', unavailable: 'حالة الحساب غير متاحة', plan: 'الباقة', remaining: 'الطلبات المتبقية', paused: 'المحرك غير متاح حالياً', login: 'تسجيل الدخول', signup: 'إنشاء حساب', billing: 'الاشتراك والفواتير', plans: 'عرض الباقات', language: 'اللغة', logout: 'تسجيل الخروج' },
 tr: { account: 'Hesap', myAccount: 'Hesabım', loading: 'Yükleniyor…', unavailable: 'Hesap durumu kullanılamıyor', plan: 'Paket', remaining: 'Kalan istekler', paused: 'Yapay zekâ şu anda kullanılamıyor', login: 'Giriş yap', signup: 'Hesap oluştur', billing: 'Abonelik ve faturalandırma', plans: 'Paketleri görüntüle', language: 'Dil', logout: 'Çıkış yap' },
}
const noLocale = { active: 'en', locales: [], revision: 0 } as const
export function AyaPublicAccount({ running, locale }: { running: boolean; locale?: LocaleFace }) {
  const snapshot = useSyncExternalStore(fn => locale?.subscribe(fn) ?? (() => {}), () => locale?.getSnapshot() ?? noLocale, () => noLocale)
  const words = snapshot.active === 'ar' ? copy.ar : snapshot.active === 'tr' ? copy.tr : copy.en
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const details = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const focus = () => setRefresh(n => n + 1)
    window.addEventListener('focus', focus)
    return () => window.removeEventListener('focus', focus)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch('/api/ai-builder/v5/harness/native-ui', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
        const value: unknown = response.ok ? await response.json() : null
        if (!controller.signal.aborted) setSummary(parseSummary(value))
      } catch {
        if (!controller.signal.aborted) setSummary(null)
      } finally {
        if (!controller.signal.aborted) setLoaded(true)
      }
    })()
    return () => controller.abort()
  }, [running, refresh])
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (details.current?.open && e.target instanceof Node && !details.current.contains(e.target)) details.current.open = false
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [])
  return (
    <details ref={details} className={css.ayaAccount} onToggle={e => { if (e.currentTarget.open) setRefresh(n => n + 1) }} onKeyDown={e => {
      if (e.key === 'Escape' && details.current?.open) { details.current.open = false; details.current.querySelector('summary')?.focus(); e.stopPropagation() }
    }}>
      <summary aria-label="AYA account">{summary?.plan ?? words.account}</summary>
      <div className={css.ayaAccountPanel}>
        <strong>{words.myAccount}</strong>
        {locale !== undefined && <label>{words.language}<select data-aya-language value={snapshot.active} onChange={e => locale.setLocale(e.currentTarget.value)}>
          {snapshot.locales.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>}
        {!loaded ? <span>{words.loading}</span> : summary === null ? <span>{words.unavailable}</span> : <>
          <span>{words.plan}: {summary.plan}</span>
          <span>{words.remaining}: {summary.remainingAttempts ?? '—'}</span>
          {summary.availability === 'unavailable' && <span>{words.paused}</span>}
        </>}
        {summary?.account === 'guest' ? <>
          <a href="/login?callbackUrl=%2Faya-native-entry">{words.login}</a>
          <a href="/signup?callbackUrl=%2Faya-native-entry">{words.signup}</a>
        </> : <a href="/dashboard">{words.myAccount}</a>}
        {summary?.account === 'account' && <>
          <a href="/dashboard/billing">{words.billing}</a>
          <a href="/api/auth/signout?callbackUrl=%2Flogin">{words.logout}</a>
        </>}
        <a href="/#plans">{words.plans}</a>
        <a href="/">{document.documentElement.dataset.ayaPublicBrandName ?? 'AYA SOFIA'}</a>
      </div>
    </details>
  )
}
