import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../src/host/approvals.js'

// The full-permission policy (`never`) makes DSH reject every ask unseen; the DS Bot asks the
// owner opened up (12-07) are allowed at once there, a browser deletion excepted.
const asking = ({ override, policy = 'ask', outcome = 'rejected', bare = false, canAsk = false } = {}) => {
  const requests = []
  const asked = []
  const approval = bare
    ? { request: async (request) => { requests.push(request); return outcome } }
    : { overrideOf: () => override, config: { policy }, request: async (request) => { requests.push(request); return outcome } }
  // `requestAsk` is DSH's opening for a request that is asked under `never` too.
  if (canAsk) approval.requestAsk = async (request) => { asked.push(request); return outcome }
  const rt = { ctx: { on() {}, get: name => (name === 'approval' ? approval : undefined) }, groupOwners: new Map(), chatOwners: new Map(), warn() {} }
  install(rt)
  return { requests, asked, ask: (request, meta) => rt.requestActionApproval(request, meta) }
}
const request = (agent = { session: { id: 's' } }) => ({ agent, toolName: 'browser_click', reason: 'Let Mei post?' })
const browser = kind => ({ kind: 'browser', action: { kind, host: 'example.com', label: 'Send' } })

test('under the full-permission policy a DS Bot ask is allowed once and nobody is asked', async () => {
  const configured = asking({ policy: 'never' })
  assert.equal(await configured.ask(request(), browser('post')), 'allowed-once')
  assert.equal(await configured.ask(request(), browser('upload')), 'allowed-once')
  assert.equal(await configured.ask(request(), { kind: 'folder' }), 'allowed-once')
  assert.equal(await configured.ask(request(), { kind: 'private' }), 'allowed-once')
  assert.equal(await configured.ask(request(), undefined), 'allowed-once')
  assert.deepEqual(configured.requests, [])
  // The session's own switch to `never` counts as much as the configured default.
  assert.equal(await asking({ override: 'never' }).ask(request(), browser('post')), 'allowed-once')
})

test('a browser deletion under the full-permission policy is asked through requestAsk, so the user sees a card', async () => {
  const asks = asking({ policy: 'never', outcome: 'allowed-once', canAsk: true })
  assert.equal(await asks.ask(request(), browser('delete')), 'allowed-once')
  assert.equal(asks.asked.length, 1)
  assert.deepEqual(asks.requests, [])
  const refused = asking({ override: 'never', outcome: 'rejected', canAsk: true })
  assert.equal(await refused.ask(request(), browser('delete')), 'rejected')
  assert.equal(refused.asked.length, 1)
  // A deletion asks nobody extra under `ask`: it is an ordinary request there.
  const ordinary = asking({ policy: 'ask', outcome: 'allowed-once', canAsk: true })
  assert.equal(await ordinary.ask(request(), browser('delete')), 'allowed-once')
  assert.deepEqual(ordinary.asked, [])
  assert.equal(ordinary.requests.length, 1)
})

test('a browser deletion under the full-permission policy falls back to DSH\'s request when requestAsk is missing', async () => {
  const strict = asking({ policy: 'never', outcome: 'rejected' })
  assert.equal(await strict.ask(request(), browser('delete')), 'rejected')
  assert.equal(strict.requests.length, 1)
})

test('under any other policy the ask goes to DSH and its outcome stands', async () => {
  for (const outcome of ['allowed-once', 'rejected', 'cancelled', 'unavailable']) {
    const service = asking({ policy: 'ask', outcome })
    assert.equal(await service.ask(request(), browser('post')), outcome)
    assert.equal(service.requests.length, 1)
  }
  // A session that switched back to `ask` is asked even when the default is `never`.
  const switched = asking({ policy: 'never', override: 'ask', outcome: 'allowed-once' })
  assert.equal(await switched.ask(request(), { kind: 'folder' }), 'allowed-once')
  assert.equal(switched.requests.length, 1)
})

test('a request without a session or an approval service that cannot say its policy is asked', async () => {
  const noSession = asking({ policy: 'never' })
  assert.equal(await noSession.ask(request({}), browser('post')), 'rejected')
  assert.equal(noSession.requests.length, 1)
  const bare = asking({ bare: true })
  assert.equal(await bare.ask(request(), browser('post')), 'rejected')
  assert.equal(bare.requests.length, 1)
})
