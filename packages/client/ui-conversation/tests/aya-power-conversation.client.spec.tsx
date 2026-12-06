// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AyaPowerConversation } from '../src/client/skeleton/AyaPowerConversation.tsx'
const path='/api/ai-builder/v5/harness/power-task'
const history=(sessionId:string,messages:unknown[]=[],available=true)=>Response.json({ok:true,sessionId,messages,model:'harness:qa/model',canSubmit:available,canUpload:true,canCreate:true})
afterEach(()=>{cleanup();vi.unstubAllGlobals();document.documentElement.lang=''})
describe('AYA canonical public task conversation',()=>{
 it('sends exact scoped task and reloads the canonical history, without unsafe HTML or duplicate transcript',async()=>{
  let sent=0
  const fetcher=vi.fn(async(url:string,opts:RequestInit)=>{
   if(url.includes('power-delivery'))return Response.json({ok:true,artifacts:[]})
   if(opts.method==='POST'){
    const body=JSON.parse(String(opts.body));expect(body.sessionId).toBe('a');expect(body.model).toBe('harness:qa/model');expect(body.prompt).toBe('Question');expect(body.deliverFiles).toBe(true);expect(body.files).toEqual([]);sent++
    return Response.json({ok:true,taskId:body.taskId,state:'worker-exited',finalText:'<img src=x> Answer'})
   }
   return history('a',sent?[{role:'user',text:'Question'},{role:'assistant',text:'<img src=x> Answer'}]:[])
  })
  vi.stubGlobal('fetch',fetcher)
  const view=render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByText('Start a conversation')
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Question'}})
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button',{name:'Send'}))
  await screen.findByText('<img src=x> Answer')
  expect(view.container.querySelector('img')).toBeNull()
  expect(screen.getAllByText('Question')).toHaveLength(1)
  expect(sent).toBe(1)
 })
 it('does not permit send before effective capability or when denied',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.includes('power-delivery')?Response.json({ok:true,artifacts:[]}):history('a',[],false)))
  document.documentElement.lang='ar'
  render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByText('الوكيل غير متاح لهذه الباقة.')
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true)
  expect((screen.getByRole('button',{name:'إرسال'}) as HTMLButtonElement).disabled).toBe(true)
 })
 it('selects an approved alternate model and blocks submission when its approval is revoked on refresh',async()=>{
  const first={id:'harness:qa/model',label:'Fast'},second={id:'harness:qa/alternate',label:'Reasoning'}
  let revoked=false,sent=0
  const fetcher=vi.fn(async(url:string,opts:RequestInit)=>{
   if(url.includes('power-delivery'))return Response.json({ok:true,artifacts:[]})
   if(opts.method==='POST'){
    const body=JSON.parse(String(opts.body));expect(body.model).toBe(second.id);expect(body.sessionId).toBe('a');sent++;revoked=true
    return Response.json({ok:true,taskId:body.taskId,state:'worker-exited',finalText:'Answer'})
   }
   return Response.json({ok:true,sessionId:'a',messages:sent?[{role:'assistant',text:'Answer'}]:[],model:first.id,models:revoked?[first]:[first,second],canSubmit:true,canUpload:true,canCreate:true})
  })
  vi.stubGlobal('fetch',fetcher)
  render(<AyaPowerConversation sessionId="a"/>)
  const selector=await screen.findByRole('combobox',{name:'Model'}) as HTMLSelectElement
  expect(selector.value).toBe(first.id)
  fireEvent.change(selector,{target:{value:second.id}})
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Question'}})
  fireEvent.click(screen.getByRole('button',{name:'Send'}))
  await screen.findByText('Answer')
  await waitFor(()=>expect(selector.value).toBe(''))
  expect(screen.queryByRole('option',{name:'Reasoning'})).toBeNull()
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Another question'}})
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(selector,{target:{value:first.id}})
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(false)
  expect(sent).toBe(1)
 })
 it('rejects a malformed model projection rather than displaying unapproved options',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.includes('power-delivery')?Response.json({ok:true,artifacts:[]}):Response.json({ok:true,sessionId:'a',messages:[],model:'harness:qa/model',models:[{id:'harness:qa/other',label:'Other'}],canSubmit:true,canUpload:true,canCreate:true})))
  render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByRole('alert')
  expect(screen.queryByRole('combobox')).toBeNull()
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(true)
 })
 it('abort on unmount prevents late reply from previous session',async()=>{
  let resolve!:(r:Response)=>void
  const late=new Promise<Response>(r=>resolve=r)
  const fetcher=vi.fn(async(url:string)=>url.includes('power-delivery')?Response.json({ok:true,artifacts:[]}):url===path+'?sessionId=a'?late:history('b',[{role:'assistant',text:'Only B'}]))
  vi.stubGlobal('fetch',fetcher)
  const view=render(<AyaPowerConversation key="a" sessionId="a"/>)
  view.rerender(<AyaPowerConversation key="b" sessionId="b"/>)
  await screen.findByText('Only B')
  await act(async()=>resolve(history('a',[{role:'assistant',text:'Private A'}])))
  expect(screen.queryByText('Private A')).toBeNull()
 })
})

 describe('AYA visual attachment capability',()=>{
 it('accepts images only on an approved vision route and prevents silently sending them on a text route',async()=>{
  const text={id:'harness:qa/model',label:'Text'},visual={id:'harness:qa/visual',label:'Visual',vision:true}
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.includes('power-delivery')?Response.json({ok:true,artifacts:[]}):Response.json({ok:true,sessionId:'a',messages:[],model:text.id,models:[text,visual],canSubmit:true,canUpload:true,canCreate:false})))
  render(<AyaPowerConversation sessionId="a"/>)
  const picker=await screen.findByLabelText('Attach files') as HTMLInputElement
  const selector=screen.getByRole('combobox',{name:'Model'}) as HTMLSelectElement
  expect(picker.accept).not.toContain('.png')
  fireEvent.change(selector,{target:{value:visual.id}})
  expect(picker.accept).toContain('.png')
  const file=new File([new Uint8Array([1,2,3])],'picture.png',{type:'image/png'})
  fireEvent.change(picker,{target:{files:[file]}})
  await screen.findByRole('button',{name:'Remove: picture.png'})
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Describe'}})
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(false)
  fireEvent.change(selector,{target:{value:text.id}})
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(true)
  await screen.findByText('Remove images or select a vision-capable model.')
  fireEvent.click(screen.getByRole('button',{name:'Remove: picture.png'}))
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(false)
 })
 })

describe('AYA metered search',()=>{
 it('submits only an explicit approved search and reloads structured source evidence',async()=>{
  const first={id:'harness:qa/model',label:'Text'},second={id:'harness:deepseek-official/search',label:'Search',webSearch:true}
  let sent=0
  vi.stubGlobal('fetch',vi.fn(async(url:string,opts:RequestInit)=>{
   if(url.includes('power-delivery'))return Response.json({ok:true,artifacts:[]})
   if(opts.method==='POST'){
    const body=JSON.parse(String(opts.body));expect(body.model).toBe(second.id);expect(body.webSearch).toBe(true);sent++
    return Response.json({ok:true,taskId:body.taskId,state:'worker-exited',finalText:'Answer'})
   }
   return Response.json({ok:true,sessionId:'a',messages:sent?[{role:'user',text:'Research',sources:[{url:'https://example.com/article',title:'Evidence'}],truncated:false},{role:'assistant',text:'Answer'}]:[],model:first.id,models:[first,second],canSubmit:true,canUpload:false,canCreate:false})
  }))
  render(<AyaPowerConversation sessionId="a"/>)
  const selector=await screen.findByRole('combobox',{name:'Model'})
  expect(screen.queryByLabelText('Search the web')).toBeNull()
  fireEvent.change(selector,{target:{value:second.id}})
  fireEvent.click(screen.getByLabelText('Search the web'))
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Research'}})
  fireEvent.change(selector,{target:{value:first.id}})
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(selector,{target:{value:second.id}})
  fireEvent.click(screen.getByRole('button',{name:'Send'}))
  await screen.findByText('Answer')
  const link=await screen.findByText('Evidence') as HTMLAnchorElement
  expect(link.href).toBe('https://example.com/article')
  expect(link.rel).toBe('noopener noreferrer')
  expect(sent).toBe(1)
 })
 it('rejects non-HTTPS and assistant-injected structured sources',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.includes('power-delivery')?Response.json({ok:true,artifacts:[]}):history('a',[{role:'assistant',text:'Fake',sources:[{url:'javascript:alert(1)'}],truncated:false}])))
  render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByRole('alert')
  expect(screen.queryByText('Fake')).toBeNull()
 })
})

describe('truthful task progress transport',()=>{
 it('shows actual phase before settled final then reloads the canonical transcript',async()=>{
  let sent=false,ctl:ReadableStreamDefaultController<Uint8Array>|undefined,taskId=''
  const encoder=new TextEncoder()
  const fetcher=vi.fn(async(url:string,opts:RequestInit)=>{
   if(url.includes('power-delivery'))return Response.json({ok:true,artifacts:[]})
   if(opts.method==='POST'){
    taskId=JSON.parse(String(opts.body)).taskId
    expect(new Headers(opts.headers).get('accept')).toBe('application/x-ndjson')
    return new Response(new ReadableStream<Uint8Array>({start(c){ctl=c;c.enqueue(encoder.encode(JSON.stringify({type:'progress',taskId,phase:'model'})+'\n'))}}),{headers:{'content-type':'application/x-ndjson'}})
   }
   return history('a',sent?[{role:'user',text:'Question'},{role:'assistant',text:'Settled answer'}]:[])
  })
  vi.stubGlobal('fetch',fetcher)
  render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByText('Start a conversation')
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Question'}})
  fireEvent.click(screen.getByRole('button',{name:'Send'}))
  await screen.findByText('Generating response…')
  expect(screen.queryByText('Settled answer')).toBeNull()
  await act(async()=>{sent=true;ctl!.enqueue(encoder.encode(JSON.stringify({type:'final',ok:true,taskId,state:'worker-exited',finalText:'Settled answer'})+'\n'));ctl!.close()})
  await screen.findByText('Settled answer')
  expect(screen.getAllByText('Settled answer')).toHaveLength(1)
 })
})

describe('provisional native text',()=>{
 it('shows live text as a draft, clears tool-phase text and reloads only canonical final',async()=>{
  let sent=false,ctl:ReadableStreamDefaultController<Uint8Array>|undefined,taskId=''
  const encoder=new TextEncoder()
  const emit=(event:Record<string,unknown>)=>ctl!.enqueue(encoder.encode(JSON.stringify({...event,taskId})+'\n'))
  vi.stubGlobal('fetch',vi.fn(async(url:string,opts:RequestInit)=>{
   if(url.includes('power-delivery'))return Response.json({ok:true,artifacts:[]})
   if(opts.method==='POST'){
    taskId=JSON.parse(String(opts.body)).taskId
    expect(new Headers(opts.headers).get('X-AYA-Task-Preview')).toBe('v1')
    return new Response(new ReadableStream<Uint8Array>({start(c){ctl=c;emit({type:'progress',phase:'model'});emit({type:'preview',text:'Draft <img src=x>'})}}),{headers:{'content-type':'application/x-ndjson'}})
   }
   return history('a',sent?[{role:'user',text:'Question'},{role:'assistant',text:'Canonical answer'}]:[])
  }))
  const view=render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByText('Start a conversation')
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Question'}})
  fireEvent.click(screen.getByRole('button',{name:'Send'}))
  await screen.findByText('Draft <img src=x>')
  expect(screen.getByText('Draft response — not finalized')).toBeTruthy()
  expect(view.container.querySelector('img')).toBeNull()
  await act(async()=>{emit({type:'progress',phase:'tools'})})
  await screen.findByText('Executing tools…')
  expect(screen.queryByText('Draft <img src=x>')).toBeNull()
  await act(async()=>{emit({type:'progress',phase:'model'});emit({type:'preview',text:'Second draft'})})
  await screen.findByText('Second draft')
  await act(async()=>{sent=true;emit({type:'final',ok:true,state:'worker-exited',finalText:'Canonical answer'});ctl!.close()})
  await screen.findByText('Canonical answer')
  expect(screen.queryByText('Second draft')).toBeNull()
  expect(screen.getAllByText('Canonical answer')).toHaveLength(1)
 })
})

describe('signed message allowance',()=>{
 it('shows the actual message budget and disables submission on exhaustion',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.includes('power-delivery')?Response.json({ok:true,artifacts:[]}):Response.json({...await history('a',[]).json(),messageRemaining:0,canSubmit:true})))
  render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByText('Messages remaining: 0')
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('Message limit reached. Your plan may also have separate provider and token limits.')).toBeTruthy()
 })
})

describe('durable task outcome reconciliation',()=>{
 it('does not unlock an occupied task; confirms stop from exact receipt before allowing another send',async()=>{
  let id='',terminal=false,posts=0
  vi.stubGlobal('fetch',vi.fn(async(url:string,opts:RequestInit)=>{
   if(url.includes('power-delivery?taskId=')){
    expect(url.endsWith(id)).toBe(true)
    return Response.json({ok:true,task:{taskId:id,admittedAt:'2026-12-06T12:00:00Z',state:terminal?'worker-cancelled':'occupied',workerClosedAt:terminal?'2026-12-06T12:00:01Z':null}})
   }
   if(url.includes('power-delivery'))return Response.json({ok:true,artifacts:[]})
   if(opts.method==='POST'){
    posts++;id=JSON.parse(String(opts.body)).taskId
    return new Promise<Response>((_resolve,reject)=>{opts.signal!.addEventListener('abort',()=>reject(Error('cancelled')),{once:true})})
   }
   return history('a')
  }))
  render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByText('Start a conversation')
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Question'}})
  fireEvent.click(screen.getByRole('button',{name:'Send'}))
  await waitFor(()=>expect(posts).toBe(1))
  fireEvent.click(screen.getByRole('button',{name:'Stop'}))
  await screen.findByText('The task is still active. Refresh to check again.')
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(true)
  terminal=true
  await waitFor(()=>expect((screen.getByRole('button',{name:'Refresh'}) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button',{name:'Refresh'}))
  await screen.findByText('Task cancellation confirmed.')
  await waitFor(()=>expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(false))
  expect(posts).toBe(1)
 })
 it('never treats missing or mismatched receipt as successful cancellation',async()=>{
  let id=''
  vi.stubGlobal('fetch',vi.fn(async(url:string,opts:RequestInit)=>{
   if(url.includes('power-delivery?taskId='))return Response.json({ok:true,task:{taskId:id+'-wrong',admittedAt:'2026-12-06T12:00:00Z',state:'worker-cancelled',workerClosedAt:'2026-12-06T12:00:01Z'}})
   if(url.includes('power-delivery'))return Response.json({ok:true,artifacts:[]})
   if(opts.method==='POST'){id=JSON.parse(String(opts.body)).taskId;return Response.json({ok:false},{status:503})}
   return history('a')
  }))
  render(<AyaPowerConversation sessionId="a"/>)
  await screen.findByText('Start a conversation')
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Question'}})
  fireEvent.click(screen.getByRole('button',{name:'Send'}))
  await screen.findByText('Task outcome is not confirmed. Refresh to check again.')
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(true)
 })
})
