import { createPublicKey, verify } from 'node:crypto'

export const name = 'aya-authentication'
export const inject = ['connection', 'connection.authentication']

function header(request, name) {
  const h = request.headers
  const v = h instanceof Headers ? h.get(name) : h?.[name]
  return typeof v === 'string' ? v : undefined
}

export function verifyAssertion(token, key, owner, now = Math.floor(Date.now() / 1000)) {
  if (!owner || !token || token.length > 4096 || !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return false
  try {
    const [, payload, signature] = token.split('.')
    const sig = Buffer.from(signature, 'base64url')
    if (sig.length !== 64 || sig.toString('base64url') !== signature || !verify(null, Buffer.from('v1.' + payload), key, sig)) return false
    const bytes = Buffer.from(payload, 'base64url')
    if (bytes.toString('base64url') !== payload) return false
    const c = JSON.parse(bytes.toString('utf8'))
    return c.iss === 'aya-sofia' && c.aud === 'aya-harness' &&
      c.sub === owner && c.role === 'ADMIN' &&
      Number.isSafeInteger(c.iat) && Number.isSafeInteger(c.exp) &&
      c.iat <= now + 2 && c.exp > now && c.exp - c.iat === 30 &&
      typeof c.jti === 'string' && /^[A-Za-z0-9_-]{22}$/.test(c.jti)
  } catch {
    return false
  }
}

/** A single configured owner, not a multi-tenant authorization system. */
export function apply(ctx) {
  const owner = process.env.AYA_HARNESS_SSO_OWNER_ID
  const encoded = process.env.AYA_HARNESS_SSO_PUBLIC_KEY_B64
  if (!owner || !encoded) throw new Error('AYA SSO configuration missing')
  const key = createPublicKey({key: Buffer.from(encoded, 'base64'), format: 'der', type: 'spki'})
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('AYA SSO key must be Ed25519')
  const peer = ctx.connection.createPeer({principal: {kind: 'owner'}})
  ctx.connection.authentication.register({
    authenticate(request) {
      if (request.signal?.aborted || request.socket?.destroyed || peer.signal.aborted) return undefined
      return verifyAssertion(header(request, 'x-aya-harness-assertion'), key, owner) ? peer : undefined
    },
  })
  // Bound the lifetime of a previously admitted browser socket. HTTP and every
  // reconnect must pass a new AYA admission check; verify reconnect behavior in QA.
  ctx.inject(['webServer'], webCtx => {
    const sockets = new Map()
    webCtx.effect(() => () => {
      for (const [socket, timer] of sockets) {
        clearTimeout(timer)
        socket.destroy()
      }
      sockets.clear()
    }, 'aya-authentication: socket leases')
    webCtx.on('webserver/upgrade', async (request, socket, _head, admittedPeer, next) => {
      if (admittedPeer !== peer) return next()
      if (!verifyAssertion(header(request, 'x-aya-harness-assertion'), key, owner)) {
        socket.destroy()
        return
      }
      const timer = setTimeout(() => socket.destroy(), 120_000)
      timer.unref()
      sockets.set(socket, timer)
      socket.once('close', () => {
        clearTimeout(timer)
        sockets.delete(socket)
      })
      try { await next() } catch (error) { socket.destroy(); throw error }
    })
  })
}
