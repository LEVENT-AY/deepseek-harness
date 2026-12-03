import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { verifyAssertion } from './index.mjs'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const { privateKey: wrongKey } = generateKeyPairSync('ed25519')
const now = 1800000000
const base = {iss:'aya-sofia',aud:'aya-harness',sub:'owner-test',role:'ADMIN',iat:now,exp:now+30,jti:randomBytes(16).toString('base64url')}
function issue(p = {}, key = privateKey) {
  const body = 'v1.' + Buffer.from(JSON.stringify({...base,...p})).toString('base64url')
  return body+'.'+sign(null,Buffer.from(body),key).toString('base64url')
}
const cases = [
 ['valid', issue(), true],
 ['missing', undefined, false],
 ['wrong role', issue({role:'USER'}), false],
 ['wrong owner', issue({sub:'other'}), false],
 ['wrong issuer', issue({iss:'other'}), false],
 ['wrong audience', issue({aud:'other'}), false],
 ['expired', issue({iat:now-30,exp:now}), false],
 ['future', issue({iat:now+3,exp:now+33}), false],
 ['long expiry', issue({exp:now+60}), false],
 ['bad signature', issue({},wrongKey), false],
 ['bad nonce', issue({jti:'short'}), false],
 ['duplicate headers', issue()+','+issue(), false],
 ['oversized', 'x'.repeat(4097), false],
 ['malformed', 'v1.bad.bad', false],
]
for (const [name, token, expected] of cases) {
  assert.equal(verifyAssertion(token,publicKey,'owner-test',now),expected,name)
}
console.log('AYA SSO verifier: '+cases.length+'/'+cases.length+' PASS')
