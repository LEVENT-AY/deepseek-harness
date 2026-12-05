/** Account projection for the public AYA conversation header only. */
import { useEffect, useRef, useState } from 'react'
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

export function AyaPublicAccount({ running }: { running: boolean }) {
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
      <summary aria-label="AYA account">{summary?.plan ?? 'Account'}</summary>
      <div className={css.ayaAccountPanel}>
        <strong>My account</strong>
        {!loaded ? <span>Loading…</span> : summary === null ? <span>Account status unavailable</span> : <>
          <span>Plan: {summary.plan}</span>
          <span>Remaining attempts: {summary.remainingAttempts ?? '—'}</span>
          {summary.availability === 'unavailable' && <span>AI currently unavailable</span>}
        </>}
        {summary?.account === 'guest' ? <>
          <a href="/login?callbackUrl=%2Faya-native-entry">Log in</a>
          <a href="/signup?callbackUrl=%2Faya-native-entry">Create account</a>
        </> : <a href="/dashboard">My account</a>}
        {summary?.account === 'account' && <a href="/dashboard/billing">Subscription and billing</a>}
        <a href="/#plans">View plans</a>
        <a href="/">AYA SOFIA</a>
      </div>
    </details>
  )
}
