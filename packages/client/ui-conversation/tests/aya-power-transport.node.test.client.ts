import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPowerHistory, submitPowerTask, taskReceipt } from '../src/client/skeleton/aya-power-transport.ts'

const signal = new AbortController().signal
const task = {
  sessionId: 'session-1', taskId: 'task-1', model: 'harness:qa/model',
  prompt: 'hello', deliverFiles: true, files: [], webSearch: false,
}
const json = (body: unknown) => new Response(JSON.stringify(body), {
  headers: { 'Content-Type': 'application/json' },
})

test('loads only the selected session and its approved models', async ({ mock }) => {
  mock.method(globalThis, 'fetch', async () => json({
    ok: true, sessionId: 'other-session', messages: [], model: null,
    canSubmit: false, canUpload: false, canCreate: false,
  }))
  await assert.rejects(loadPowerHistory(task.sessionId, signal), /AYA_HISTORY/)
})

test('posts once and reconciles a lost result without replaying it', async ({ mock }) => {
  let posts = 0
  const dispatched: string[] = []
  mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
    assert.equal(init.credentials, 'same-origin')
    if (init.method === 'POST') {
      posts++
      assert.deepEqual(JSON.parse(init.body as string), {
        sessionId: task.sessionId, taskId: task.taskId, model: task.model,
        prompt: task.prompt, deliverFiles: true, files: [],
      })
      throw Error('connection lost')
    }
    return json({ ok: true, task: {
      taskId: task.taskId, state: 'worker-exited', admittedAt: '2026-12-10T00:00:00Z',
      workerClosedAt: '2026-12-10T00:00:01Z',
    } })
  })
  await assert.rejects(submitPowerTask(task, signal, () => dispatched.push(task.taskId), () => {}, () => {}), /connection lost/)
  assert.equal(await taskReceipt(task.taskId, signal), 'worker-exited')
  assert.deepEqual(dispatched, [task.taskId])
  assert.equal(posts, 1)
})

test('returns a signed stream result and rejects a different task ID', async ({ mock }) => {
  let taskId = task.taskId
  const phases: string[] = []
  mock.method(globalThis, 'fetch', async () => new Response(
    [
      { type: 'progress', phase: 'admitted', taskId },
      { type: 'final', taskId, ok: true, state: 'worker-exited', finalText: 'reply' },
    ].map(line => JSON.stringify(line)).join('\n') + '\n',
    { headers: { 'Content-Type': 'application/x-ndjson' } },
  ))
  assert.equal(await submitPowerTask(task, signal, () => {}, phase => phases.push(phase), () => {}), 'reply')
  assert.deepEqual(phases, ['admitted'])
  taskId = 'unexpected'
  await assert.rejects(submitPowerTask(task, signal, () => {}, () => {}, () => {}), /AYA_STREAM/)
})
