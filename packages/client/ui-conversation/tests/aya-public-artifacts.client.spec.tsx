// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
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
    expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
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

describe('bounded source preview', () => {
  const source = '<script>window.unsafe=true</script><img src="https://example.invalid/pixel">'
  const file = { id, fileName: 'index.html', byteCount: new TextEncoder().encode(source).length }
  const listing = () => Response.json({ ok: true, artifacts: [file] })
  const payload = () => new Response(source, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(file.byteCount) } })
  it('shows HTML only as escaped text, with no executable DOM or network elements', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(listing()).mockResolvedValueOnce(payload())
    vi.stubGlobal('fetch', fetchMock)
    const view = render(<AyaPublicArtifacts sessionId="a" running={false} />)
    fireEvent.click(await screen.findByRole('button', { name: 'View text: index.html' }))
    await screen.findByText(source)
    expect(view.container.querySelector('script,img,iframe')).toBeNull()
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/ai-builder/v5/harness/power-delivery?artifactId=' + id)
    fireEvent.click(screen.getByRole('button', { name: 'Close: index.html' }))
    expect(screen.queryByText(source)).toBeNull()
  })
  it('cancels pending content on session change and discards a late response', async () => {
    const late = deferred()
    const fetchMock = vi.fn().mockResolvedValueOnce(listing()).mockReturnValueOnce(late.promise).mockResolvedValueOnce(response('b.pdf'))
    vi.stubGlobal('fetch', fetchMock)
    const view = render(<AyaPublicArtifacts sessionId="a" running={false} />)
    fireEvent.click(await screen.findByRole('button', { name: 'View text: index.html' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    view.rerender(<AyaPublicArtifacts sessionId="b" running={false} />)
    expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    await screen.findByText('b.pdf')
    await act(async () => { late.resolve(payload()) })
    expect(screen.queryByText(source)).toBeNull()
    expect(screen.queryByRole('button', { name: 'View text: b.pdf' })).toBeNull()
  })
  it('fails closed on denied download and leaves download link available', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(listing()).mockResolvedValueOnce(new Response(null, { status: 403 })))
    render(<AyaPublicArtifacts sessionId="a" running={false} />)
    fireEvent.click(await screen.findByRole('button', { name: 'View text: index.html' }))
    await screen.findByText('Preview unavailable. You can try downloading the file.')
    expect(screen.getByRole('link', { name: 'Download: index.html' })).not.toBeNull()
  })
})

describe('static visual HTML projection', () => {
  it('uses sandboxed fixed markup, strips active elements, attributes and network references', async () => {
    const source = '<h1 onclick="alert(1)">Preview</h1><details><summary>More</summary><p>Text</p></details><img src="https://example.invalid/a"><script>alert(1)</script><style>body{background:url(https://example.invalid/b)}</style><a href="https://example.invalid/c">Link text</a><svg onload="alert(2)"><text>hidden</text></svg><form action="https://example.invalid/d"><input></form>'
    const file = { id, fileName: 'index.html', byteCount: new TextEncoder().encode(source).length }
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, artifacts: [file] })).mockResolvedValueOnce(new Response(source, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(file.byteCount) } }))
    vi.stubGlobal('fetch', fetchMock)
    const view = render(<AyaPublicArtifacts sessionId="a" running={false} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Visual preview: index.html' }))
    const frame = await screen.findByTitle('Visual preview: index.html')
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
    const html = frame.getAttribute('srcdoc')!
    expect(html).toContain('<h1>Preview</h1>')
    expect(html).toContain('<details><summary>More</summary><p>Text</p></details>')
    expect(html).toContain('Link text')
    expect(html).not.toMatch(/onclick|<script|<img|<svg|<form|https:\/\/example\.invalid/)
    expect(html).toContain("default-src 'none'")
    expect(screen.getByText('Static view without JavaScript or external resources')).not.toBeNull()
    view.rerender(<AyaPublicArtifacts sessionId="b" running={false} />)
    expect(screen.queryByTitle('Visual preview: index.html')).toBeNull()
  })
})

describe('offline functional preview',()=>{
 it('sends only the scoped artifact and bounded clicks and renders an image, never executable DOM',async()=>{
  const file={id,fileName:'index.html',byteCount:20,interactivePreview:true}
  const fetchMock=vi.fn(async(url:string,opts:RequestInit)=>{
   if(url.includes('power-preview')){
    const v=JSON.parse(String(opts.body));expect(v.artifactId).toBe(id);expect(v.sessionId).toBe('a')
    return Response.json({ok:true,artifactId:id,preview:{mime:'image/jpeg',width:960,height:640,base64:'/9j/2Q=='}})
   }
   return Response.json({ok:true,artifacts:[file]})
  })
  vi.stubGlobal('fetch',fetchMock)
  const view=render(<AyaPublicArtifacts sessionId="a" running={false}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Interactive preview'}))
  const img=await screen.findByRole('img',{name:'Interactive preview'})
  expect(img.getAttribute('src')).toBe('data:image/jpeg;base64,/9j/2Q==')
  expect(view.container.querySelector('iframe,script')).toBeNull()
  vi.spyOn(img,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:480,height:320,right:480,bottom:320,x:0,y:0,toJSON(){return {}}})
  fireEvent.click(img,{clientX:20,clientY:30})
  await waitFor(()=>expect(fetchMock.mock.calls.filter(c=>c[0].includes('power-preview')).length).toBe(2))
  expect(JSON.parse(String(fetchMock.mock.calls.filter(c=>c[0].includes('power-preview'))[1]![1].body)).actions).toEqual([{x:40,y:60}])
  view.rerender(<AyaPublicArtifacts sessionId="b" running={false}/>)
  expect(screen.queryByRole('img')).toBeNull()
 })
})
