import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function OfficialBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="var(--aya-public-brand-color, #7953C7)" />
      <path d="M8 24L16 7L24 24M11 18H21"
        fill="none" stroke="white" strokeWidth="2.8"
        strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function OfficialBrandName() {
  return <span style={{ fontWeight: 700, letterSpacing: '0.04em' }}>{typeof document === 'undefined' ? 'AYA SOFIA' : document.documentElement.dataset.ayaPublicBrandName ?? 'AYA SOFIA'}</span>
}
