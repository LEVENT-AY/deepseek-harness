/** Private execution-world transport over an already verified Docker worker.
 * Reuses the upstream Native helper protocol and filesystem/subprocess
 * providers. No SSH key, host socket, model credentials or general egress.
 * The supervisor owns the container, exact image, stop proof and lease.
 * Never expose this factory to browser or model-controlled configuration. */
import { Duplex, type Readable, type Writable } from 'node:stream'
import type { Socket } from 'node:net'
import { z } from 'zod'
import { SshRpcPeer, SSH_PROTOCOL_VERSION } from './protocol.ts'
import { helloSchema, streamEndpointSchema, type SshStreamEndpoint } from './schemas.ts'
import { authenticateStream } from './stream-security.ts'

export const AYA_EXECUTION_WORKSPACE = '/data/workspace'
const DENIED = () => new Error('AYA_EXECUTION_WORLD_DENIED')
type Channel = { stdout: Readable; stdin: Writable; close: () => void }
type Config = {
  admin: Channel
  // Opens only a fixed Node Unix-socket bridge in the *same* container.
  openStream: (socketPath: string) => Channel
  helperHash: string
  signal: AbortSignal
}
const pathPattern = /^\/tmp\/dsh-ssh-[A-Za-z0-9]+$/
const endpointPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/(stdin|stdout|stderr|control|terminal)$/

export function createAyaAttachedConnection(config: Config) {
  if (!/^[a-f0-9]{64}$/.test(config.helperHash) || !(config.signal instanceof AbortSignal)) throw DENIED()
  config.signal.throwIfAborted()
  const lifetime = new AbortController()
  const signal = AbortSignal.any([config.signal, lifetime.signal])
  const channels = new Set<Channel>()
  const streams = new Set<Duplex>()
  let closing: Promise<void> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let checking = false
  let closed = false
  const rpc = new SshRpcPeer(config.admin.stdout, config.admin.stdin, 16 * 1024 * 1024, 16)
  const stop = () => {
    if (closed) return
    closed = true
    if (heartbeat !== undefined) clearInterval(heartbeat)
    lifetime.abort()
    for (const stream of streams) stream.destroy()
    for (const channel of channels) channel.close()
    rpc.close()
    config.admin.close()
  }
  rpc.once('closed', stop)
  config.signal.addEventListener('abort', stop, { once: true })
  const ready = (async () => {
    const hello = await rpc.request('hello', {
      protocol: SSH_PROTOCOL_VERSION, workspace: AYA_EXECUTION_WORKSPACE, leaseMs: 30_000,
    }, helloSchema, AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
    if (hello.hash !== config.helperHash || hello.kind !== 'node-script' || hello.platform !== 'linux' ||
        hello.workspace !== AYA_EXECUTION_WORKSPACE || !pathPattern.test(hello.root) || hello.bootstrapHash !== undefined) throw DENIED()
    heartbeat = setInterval(() => {
      if (checking || signal.aborted) return
      checking = true
      void rpc.request('heartbeat', {}, z.null(), AbortSignal.any([signal, AbortSignal.timeout(5000)]))
        .catch(stop).finally(() => { checking = false })
    }, 5000)
    heartbeat.unref()
    return hello
  })()
  void ready.catch(stop)
  async function request<T>(method: string, params: unknown, schema: z.ZodType<T>, outer?: AbortSignal, wait = false): Promise<T> {
    await ready
    if (closing && method !== 'close') throw DENIED()
    const bounded = AbortSignal.any([signal, ...(outer ? [outer] : []), ...(!wait ? [AbortSignal.timeout(30_000)] : [])])
    bounded.throwIfAborted()
    return rpc.request(method, params, schema, bounded)
  }
  async function connectStream(endpoint: SshStreamEndpoint, outer?: AbortSignal) {
    const facts = await ready
    if (closing || streams.size >= 32 || channels.size >= 32) throw DENIED()
    const parsed = streamEndpointSchema.parse(endpoint)
    const prefix = facts.root + '/'
    if (!parsed.path.startsWith(prefix) || !endpointPattern.test(parsed.path.slice(prefix.length)) || parsed.path.endsWith('/..')) throw DENIED()
    const combined = AbortSignal.any([signal, ...(outer ? [outer] : [])])
    combined.throwIfAborted()
    const channel = config.openStream(parsed.path)
    channels.add(channel)
    const raw = Duplex.from({ readable: channel.stdout, writable: channel.stdin })
    raw.on('error', () => {})
    streams.add(raw)
    const cleanup = () => { streams.delete(raw); channels.delete(channel); channel.close() }
    raw.once('close', cleanup)
    try {
      // Node TLS accepts a Duplex stream as the socket transport. Keep the
      // upstream per-stream PSK handshake, not a custom security protocol.
      const secured = await authenticateStream(raw as Socket, parsed.capability, 5000, combined)
      secured.on('error', () => {})
      secured.once('close', () => raw.destroy())
      return secured
    } catch (error) { raw.destroy(); cleanup(); throw error }
  }
  function dispose() {
    closing ??= (async () => {
      try {
        await ready
        if (!signal.aborted) await rpc.request('close', {}, z.null(), AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
      } finally { stop(); config.signal.removeEventListener('abort', stop) }
    })()
    return closing
  }
  return { ready, request, connectStream, dispose,
    get ptcLaunch(): never { throw DENIED() } // dynamic code-program transport not exposed by this profile
  }
}
