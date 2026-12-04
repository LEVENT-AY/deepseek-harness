import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { verifyPublicAssertion } from './public-assertion.mjs'
import { verifyAssertion } from './index.mjs'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const { privateKey: wrong } = generateKeyPairSync('ed25519')
const now = 1800000000
const base = { iss:'aya-sofia',aud:'aya-harness-public',sub:'account-1',kind:'account',plan:'PRO',iat:now,exp:now+30,jti:randomBytes(16).toString('base64url') }
function issue(p={},key=privateKey){
 const message='v1.'+Buffer.from(JSON.stringify({...base,...p})).toString('base64url')
 return message+'.'+sign(null,Buffer.from(message),key).toString('base64url')
}
const account=issue()
assert.deepEqual(verifyPublicAssertion(account,publicKey,now),{kind:'aya-user',identityKind:'account',subject:'account-1',plan:'PRO',expiresAt:now+30})
const guest=issue({sub:'a'.repeat(48),kind:'guest',plan:'GUEST',clientIp:'192.0.2.5'})
assert.equal(verifyPublicAssertion(guest,publicKey,now)?.identityKind,'guest')
assert.equal(verifyPublicAssertion(guest,publicKey,now)?.clientIp,'192.0.2.5')
assert.equal(verifyPublicAssertion(issue({plan:'GUEST'}),publicKey,now)?.identityKind,'account')
for(const token of [
 undefined, '', account+','+account, account+'x', 'x'.repeat(4097), issue({},wrong),
 issue({iss:'wrong'}),issue({aud:'aya-harness'}),issue({kind:'owner'}),issue({plan:'ADMIN'}),
 issue({role:'ADMIN'}),issue({clientIp:'192.0.2.5'}),issue({kind:'guest',plan:'GUEST',sub:'a'.repeat(48)}),issue({kind:'guest',plan:'GUEST',sub:'a'.repeat(48),clientIp:'invalid'}),issue({kind:'guest',sub:'a'.repeat(48)}),issue({kind:'guest',plan:'GUEST'}),
 issue({exp:now}),issue({iat:now+3,exp:now+33}),issue({exp:now+31}),
 issue({sub:''}),issue({sub:'x'.repeat(129)}),issue({jti:'bad'})
]) assert.equal(verifyPublicAssertion(token,publicKey,now),undefined)
assert.equal(verifyAssertion(account,publicKey,'account-1',now),false)
assert.equal(verifyAssertion(guest,publicKey,'a'.repeat(48),now),false)
const owner=issue({aud:'aya-harness',role:'ADMIN',kind:undefined,plan:undefined})
assert.equal(verifyAssertion(owner,publicKey,'account-1',now),true)
assert.equal(verifyPublicAssertion(owner,publicKey,now),undefined)
console.log('Native public assertion separation PASS')
