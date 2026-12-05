/** Presentation scope only. Authorization stays with the existing AYA admission/runtime. */
export function isAyaPublicSurface(pathname = typeof window === 'undefined' ? '' : window.location.pathname): boolean {
  return pathname === '/aya-public-harness' || pathname.startsWith('/aya-public-harness/')
}
