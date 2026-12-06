// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AyaPublicArtifacts } from '../src/client/skeleton/AyaPublicArtifacts.tsx'

const id = 'b129f3c0-2e30-4cca-8891-70c03b272cf1'
const row = (fileName: string) => ({ id, fileName, byteCount: 1024 })
const response = (fileName: string) => Response.json({ ok: true, artifacts: [row(fileName)] })
function deferred() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>(r => { resolve = r })
  return { promise, resolve }
}
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.documentElement.lang = ''
})
describe('AYA native artifact delivery', () => {
  it('uses the selected session, local authenticated URL and localized download label', async () => {
    document.documentElement.lang = 'ar'
    const request = vi.fn(async () => response('result.pdf'))
    vi.stubGlobal('fetch', request)
    render(<AyaPublicArtifacts sessionId="session-a" running={false} />)
    const link = await screen.findByRole('link', { name: 'تنزيل: result.pdf' })
    expect(link.getAttribute('href')).toBe('/api/ai-builder/v5/harness/power-delivery?artifactId=' + id)
    expect(link.getAttribute('download')).toBe('result.pdf')
    expect(request).toHaveBeenCalledWith('/api/ai-builder/v5/harness/power-delivery?sessionId=session-a', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store', redirect: 'error' }))
  })
  it('never displays a late response from a previous session', async () => {
    const a = deferred(), b = deferred()
    const fetchMock = vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    vi.stubGlobal('fetch', fetchMock)
    const view = render(<AyaPublicArtifacts sessionId="a" running={false} />)
    view.rerender(<AyaPublicArtifacts sessionId="b" running={false} />)
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
    await act(async () => { b.resolve(response('b.pdf')) })
    await screen.findByRole('link', { name: 'Download: b.pdf' })
    await act(async () => { a.resolve(response('a.pdf')) })
    expect(screen.queryByText('a.pdf')).toBeNull()
    expect(screen.queryByText('b.pdf')).not.toBeNull()
  })
  it('hides existing files during fresh validation and on denied response', async () => {
    const next = deferred()
    const fetchMock = vi.fn().mockResolvedValueOnce(response('old.pdf')).mockReturnValueOnce(next.promise)
    vi.stubGlobal('fetch', fetchMock)
    const view = render(<AyaPublicArtifacts sessionId="a" running={false} />)
    await screen.findByText('old.pdf')
    view.rerender(<AyaPublicArtifacts sessionId="a" running />)
    expect(screen.queryByText('old.pdf')).toBeNull()
    await act(async () => { next.resolve(new Response(null, { status: 403 })) })
    expect(screen.queryByRole('link')).toBeNull()
  })
  it('revalidates on focus and cancels outstanding requests on unmount', async () => {
    const next = deferred()
    const fetchMock = vi.fn().mockResolvedValueOnce(response('old.pdf')).mockReturnValueOnce(next.promise)
    vi.stubGlobal('fetch', fetchMock)
    const view = render(<AyaPublicArtifacts sessionId="a" running={false} />)
    await screen.findByText('old.pdf')
    act(() => window.dispatchEvent(new Event('focus')))
    expect(screen.queryByText('old.pdf')).toBeNull()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    view.unmount()
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true)
  })
  it('does not display non-JSON or oversized responses', async () => {
    for (const result of [new Response('not json'), Response.json({ ok: true, artifacts: [row('oversized.pdf')], padding: 'x'.repeat(33000) })]) {
      const fetchMock = vi.fn().mockResolvedValueOnce(result)
      vi.stubGlobal('fetch', fetchMock)
      const view = render(<AyaPublicArtifacts sessionId="a" running={false} />)
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByRole('link')).toBeNull()
      view.unmount()
    }
  })
})
