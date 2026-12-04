import { verify } from 'node:crypto'
import { isIP } from 'node:net'

const plans = new Set(['GUEST', 'STARTER', 'PRO', 'BUSINESS'])
const claimKeys = ['aud','exp','iat','iss','jti','kind','plan','sub']
const guestKeys = [...claimKeys,'clientIp'].sort()

/** A distinct, signed non-owner identity. Never usable by the admin verifier. */
export function verifyPublicAssertion(token, key, now = Math.floor(Date.now() / 1000)) {
  if (typeof token !== 'string' || token.length > 4096 || !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return undefined
  try {
    const [, payload, signature] = token.split('.')
    const sig = Buffer.from(signature, 'base64url')
    if (key.asymmetricKeyType !== 'ed25519' || sig.length !== 64 || sig.toString('base64url') !== signature || !verify(null, Buffer.from('v1.' + payload), key, sig)) return undefined
    const bytes = Buffer.from(payload, 'base64url')
    if (bytes.toString('base64url') !== payload) return undefined
    const c = JSON.parse(bytes.toString('utf8'))
    if (!c || Object.keys(c).sort().join(',') !== (c.kind==='guest'?guestKeys:claimKeys).join(',') ||
      c.iss !== 'aya-sofia' || c.aud !== 'aya-harness-public' ||
      !plans.has(c.plan) || !['guest','account'].includes(c.kind) ||
      typeof c.sub !== 'string' || c.sub.length < 1 || c.sub.length > 128 ||
      c.kind === 'guest' && (c.plan !== 'GUEST' || !/^[a-f0-9]{48}$/.test(c.sub) || typeof c.clientIp!=='string' || !isIP(c.clientIp)) ||
      !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) ||
      c.iat > now + 2 || c.exp <= now || c.exp - c.iat !== 30 ||
      typeof c.jti !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(c.jti)) return undefined
    return Object.freeze({ kind: 'aya-user', identityKind: c.kind, subject: c.sub, plan: c.plan, expiresAt: c.exp, ...(c.kind==='guest'?{clientIp:c.clientIp}:{}) })
  } catch { return undefined }
}
