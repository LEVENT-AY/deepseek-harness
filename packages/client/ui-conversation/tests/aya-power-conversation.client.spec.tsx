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
