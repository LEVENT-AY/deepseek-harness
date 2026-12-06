/** Actual Cordis Native loop/registry/session integration; synthetic model
 * and inert tool only. Not a Docker execution-world or live provider test. */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'
import { createNativeToolGate, createTrustedNativeAgentStream, createNativeAgentRunRouter } from '../../../../integrations/aya-sso/public-agent-projection.mjs'

describe('AYA POWER real Native loop permission boundary', () => {
  it.each([true, false])('routes canonical history and exact registered definition through the gate: %s', async allowed => {
    const ctx = new Context()
    const ctl = new AbortController()
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, { agents: [] })
      const adapter = new MockAdapter([], undefined, 128)
      ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
      const executed: string[] = []
      const tool = defineContentToolFixture({
        name: 'aya_fixture_echo',
        description: 'Echo a synthetic value',
        parameters: { text: { type: 'string', required: true } },
        async execute({ text }) {
          executed.push(text)
          return [{ type: 'text', text: 'result:' + text }]
        },
      })
      ctx.tools.register(tool)
      const agent = await ctx.agentLoop.create(brandString<SessionId>('aya-gate-actual'), { provider: 'mock', model: 'mock' })
      const run = {
        scope: { sessionId: agent.session.id },
        profile: { provider: 'mock', model: 'mock', maxOutputTokens: 128, tools: [{ name: tool.name, description: tool.description, parameters: tool.parameters }] },
        signal: ctl.signal,
        maxToolCalls: 1,
      }
      const gate = createNativeToolGate({ run, agent, definitions: [tool], authorize: async () => allowed })
      ctx.tools.guard(exec => gate.guard(exec))
      ctx.on('tools/execute', (exec, next) => gate.execute(exec, next))
      const projected: unknown[] = []
      let calls = 0
      const stream = createTrustedNativeAgentStream({
        isAgentLoopRequest,
        resolveRun: async (id: string) => {
          expect(id).toBe(agent.session.id)
          return run
        },
        async *dispatch(_run: unknown, body: any) {
          projected.push(body)
          calls++
          if (calls === 1) {
            expect(body.messages.at(-1).content).toEqual([{ type: 'text', text: 'Create fixture' }])
            yield* toolCallResponse('aya-call', tool.name, { text: 'hello' })
          } else {
            const result = body.messages.at(-1)
            expect(result.role).toBe('tool')
            expect(result.toolCallId).toBe('aya-call')
            expect(result.isError).toBe(!allowed)
            if (allowed) expect(JSON.stringify(result.content)).toContain('result:hello')
            yield* textResponse('finished')
          }
        },
        toolGate: gate,
      })
      ctx.on('llm/stream', request => stream(request))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Create fixture' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      expect(projected).toHaveLength(2)
      expect(adapter.requests).toEqual([])
      expect(executed).toEqual(allowed ? ['hello'] : [])
      expect(agent.session.deriveMessages().at(-1)?.content).toEqual([{ type: 'text', text: 'finished' }])
      gate.close()
    } finally {
      ctl.abort()
      await ctx.fiber.dispose()
    }
  })
})

describe('AYA POWER private Native run router', () => {
  it('isolates two concurrent actual Native sessions and denies unregistered calls', async () => {
    const ctx = new Context()
    const ctl = new AbortController()
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, { agents: [] })
      const adapter = new MockAdapter([], undefined, 128)
      ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
      const executed: string[] = []
      const tool = defineContentToolFixture({
        name: 'aya_router_echo',
        description: 'Echo a synthetic session value',
        parameters: { text: { type: 'string', required: true } },
        async execute({ text }) {
          executed.push(text)
          return [{ type: 'text', text: 'result:' + text }]
        },
      })
      ctx.tools.register(tool)
      const router = createNativeAgentRunRouter({ isAgentLoopRequest, maxRuns: 2 })
      ctx.tools.guard(exec => router.guard(exec))
      ctx.on('tools/execute', (exec, next) => router.execute(exec, next))
      ctx.on('llm/stream', request => router.stream(request))
      const setup = async (label: string, allowed: boolean) => {
        const agent = await ctx.agentLoop.create(brandString<SessionId>('aya-router-' + label), { provider: 'mock', model: 'mock' })
        const run = {
          scope: { sessionId: agent.session.id },
          profile: { provider: 'mock', model: 'mock', maxOutputTokens: 128, tools: [{ name: tool.name, description: tool.description, parameters: tool.parameters }] },
          signal: ctl.signal,
          maxToolCalls: 1,
        }
        let calls = 0
        const input = {
          run, agent, definitions: [tool], authorize: async () => allowed,
          async *dispatch(actual: unknown, body: any, signal: AbortSignal) {
            expect(actual).toBe(run)
            expect(signal.aborted).toBe(false)
            calls++
            expect(body.messages.some((m: any) => m.role === 'user' && m.content.some((b: any) => b.text === 'prompt:' + label))).toBe(true)
            if (calls === 1) {
              yield* toolCallResponse('shared-call-id', tool.name, { text: label })
            } else {
              const result = body.messages.at(-1)
              expect(result.toolCallId).toBe('shared-call-id')
              expect(result.isError).toBe(!allowed)
              if (allowed) expect(JSON.stringify(result.content)).toContain('result:' + label)
              yield* textResponse('finished:' + label)
            }
          },
        }
        const handle = router.register(input)
        expect(() => router.register(input)).toThrow('DENIED')
        return { agent, handle, input, calls: () => calls, label }
      }
      const a = await setup('a', true)
      const b = await setup('b', false)
      expect(router.guard({ agent: { session: { id: 'foreign' } } })).toBe('AYA_NATIVE_TOOL_NOT_AUTHORIZED')
      await expect(router.execute({ agent: { session: { id: 'foreign' } } }, async () => { throw Error('must not run') })).rejects.toThrow('DENIED')
      for (const item of [a, b]) item.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'prompt:' + item.label }], source: { kind: 'user' } }))
      await Promise.all([a.agent.whenIdle(), b.agent.whenIdle()])
      expect([a.calls(), b.calls()]).toEqual([2, 2])
      expect(executed).toEqual(['a'])
      expect(adapter.requests).toEqual([])
      for (const item of [a, b]) expect(item.agent.session.deriveMessages().at(-1)?.content).toEqual([{ type: 'text', text: 'finished:' + item.label }])
      await Promise.all([a.handle.close(), b.handle.close()])
      expect(router.guard({agent:a.agent})).toBe('AYA_NATIVE_TOOL_NOT_AUTHORIZED')
    } finally {
      ctl.abort()
      await ctx.fiber.dispose()
    }
  })
})
