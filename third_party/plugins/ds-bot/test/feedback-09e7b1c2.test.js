// Feedback 09e7b1c2: a gateway 503 stopped a Bot's turn and nothing went on until someone noticed. A passing
// service error (502, 503, 504, a timeout, a dropped connection) is now tried again by itself on a schedule that
// survives a restart; a model with no route, a key, a content policy and a bad request stop at once; new input
// cancels the schedule; list_bots shows it; and the Main Bot hears of it only after the last try failed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install as installTurns } from '../src/host/turns.js'
import { install as installAutoRetry, passingFailure } from '../src/host/auto-retry.js'
import { SOURCE_KIND } from '../src/host/constants.js'

// Two delays of a few milliseconds stand for the minutes of the real schedule.
const FAST = [0.0002, 0.0002]

function host({ minutes = FAST, bots } = {}) {
  const sessionListeners = []
  const delivered = []
  const effects = []
  const rt = {
    config: { autoRetryMinutes: minutes },
    ctx: {
      on: (name, fn) => { if (name === 'session/event') sessionListeners.push(fn) },
      effect: (fn) => { effects.push(fn()) },
    },
    state: { exchangeTurns: {}, questions: {}, mainBotIds: ['a'], bots: bots ?? { a: { id: 'a', name: 'Chief' }, b: { id: 'b', name: 'Writer' } } },
    isBotSession: () => true,
    roomOf: () => undefined,
    groupOwners: new Map(),
    chatOwners: new Map([['a', 'a'], ['b', 'b']]),
    botOf: id => rt.state.bots[id],
    selfOf: id => id,
    chatOf: id => id,
    load: async () => {},
    readOnly: () => undefined,
    save: async () => {},
    deliver: async (args) => { delivered.push(args) },
    noteFailure() {},
    warn() {},
    switchJobs: () => [],
    userWrote() {},
    userAnswered() {},
  }
  installTurns(rt)
  installAutoRetry(rt)
  let seq = 0
  const emit = (id, type, data) => {
    const event = { type, seq: ++seq, data }
    for (const listener of sessionListeners) listener({ id }, event)
  }
  const stop = () => { for (const dispose of effects) dispose?.() }
  return { rt, emit, delivered, stop }
}
const textBlock = content => [{ type: 'text', text: content }]
const typed = { kind: 'user', rpcId: '0f3c2b1a-1111-4222-8333-944455556666' }
const retried = { kind: SOURCE_KIND, role: 'continue', senderName: 'You', exchangeId: 'x-continue' }
const failed = (code, status, extra = {}) => ({ kind: 'error', error: { code, ...(status === undefined ? {} : { status }), message: extra.message ?? 'Service Unavailable', ...extra } })
const turn = (emit, id, n, source, reason) => {
  emit(id, 'turn/start', { turn: n })
  emit(id, 'user/message', { content: textBlock('write it'), source })
  emit(id, 'turn/end', { turn: n, reason })
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const tick = () => new Promise(resolve => setImmediate(resolve))

test('only failures that pass by themselves are tried again', () => {
  for (const failure of [{ code: 'SERVER', status: 502 }, { code: 'SERVER', status: 503 }, { code: 'SERVER', status: 504 }, { code: 'HTTP_503', status: 503 },
    { code: 'SERVER' }, { code: 'TIMEOUT' }, { code: 'TRANSPORT' }, { code: 'STREAM_CLOSED' }]) assert.equal(passingFailure(failure), true, JSON.stringify(failure))
  for (const failure of [{ code: 'SERVER', status: 503, message: 'model_not_found: 当前分组 default 下对于模型 x 无可用渠道' },
    { code: 'SERVER', status: 503, message: '没有可用通道' }, { code: 'SERVER', status: 500 }, { code: 'INVALID_REQUEST', status: 400 },
    { code: 'AUTH', status: 401 }, { code: 'CONTENT_POLICY', status: 403 }, { code: 'QUOTA', status: 402 }, { code: 'RATE_LIMIT', status: 429 },
    { code: 'PI_AI_ERROR', status: 400 }, { code: 'UNKNOWN' }]) assert.equal(passingFailure(failure), false, JSON.stringify(failure))
})

test('a 503 in a Bot\'s own chat is tried again on schedule, and the Main Bot hears only after the last try failed', async (t) => {
  const { rt, emit, delivered, stop } = host()
  t.after(stop)
  turn(emit, 'b', 1, typed, failed('SERVER', 503))
  await tick()
  assert.equal(rt.state.bots.b.autoRetry.tries, 1)
  assert.match(rt.autoRetry.lineOf('b'), /^will try again automatically at .* \(try 1 of 2\)$/)
  assert.deepEqual(delivered, [], 'no notice while a try is scheduled')
  await wait(60)
  assert.deepEqual(delivered.map(job => [job.toId, job.role]), [['b', 'continue']])
  assert.match(delivered[0].text, /passing model service error \(SERVER 503\)\. This is automatic try 1 of 2\./)
  assert.match(rt.autoRetry.lineOf('b'), /^trying again automatically \(try 1 of 2\)$/)

  turn(emit, 'b', 2, retried, failed('SERVER', 503))
  await tick()
  assert.equal(rt.state.bots.b.autoRetry.tries, 2)
  await wait(60)
  assert.deepEqual(delivered.map(job => job.role), ['continue', 'continue'])

  turn(emit, 'b', 3, retried, failed('SERVER', 503))
  await tick()
  assert.equal(rt.state.bots.b.autoRetry, undefined)
  assert.deepEqual(delivered.map(job => [job.toId, job.role]), [['b', 'continue'], ['b', 'continue'], ['a', 'notice']])
  assert.match(delivered[2].text, /^Writer stopped: its model call failed \(SERVER 503\), after 2 automatic tries, at /)
})

test('a retried turn that completes ends the schedule', async (t) => {
  const { rt, emit, delivered, stop } = host()
  t.after(stop)
  turn(emit, 'b', 1, typed, failed('TIMEOUT'))
  await wait(60)
  turn(emit, 'b', 2, retried, { kind: 'completed' })
  await tick()
  assert.equal(rt.state.bots.b.autoRetry, undefined)
  assert.equal(rt.state.bots.b.lastFailure.answeredSince, true)
  assert.deepEqual(delivered.map(job => job.role), ['continue'])
})

test('a model with no route, a long Retry-After and a request from another Bot are not tried again', async (t) => {
  const { rt, emit, delivered, stop } = host()
  t.after(stop)
  turn(emit, 'b', 1, typed, failed('SERVER', 503, { message: 'model_not_found' }))
  await tick()
  assert.equal(rt.state.bots.b.autoRetry, undefined)
  assert.deepEqual(delivered.map(job => [job.toId, job.role]), [['a', 'notice']])

  // Longer than the last delay of the schedule.
  turn(emit, 'a', 2, typed, failed('SERVER', 503, { providerRetryAfterMs: 60_000 }))
  await tick()
  assert.equal(rt.state.bots.a.autoRetry, undefined)

  turn(emit, 'b', 3, { kind: SOURCE_KIND, role: 'request', senderSessionId: 'a', senderName: 'Chief', exchangeId: 'x-a' }, failed('SERVER', 503))
  await wait(60)
  assert.equal(rt.state.bots.b.autoRetry, undefined)
  assert.equal(delivered.some(job => job.role === 'continue'), false)
})

test('a Retry-After within the schedule is waited for', async (t) => {
  const { rt, emit, stop } = host({ minutes: [0.0002, 1] })
  t.after(stop)
  const before = Date.now()
  turn(emit, 'b', 1, typed, failed('SERVER', 503, { providerRetryAfterMs: 30_000 }))
  await tick()
  assert.ok(rt.state.bots.b.autoRetry.at >= before + 30_000)
})

test('new input in the chat and a Stop cancel the schedule', async (t) => {
  const { rt, emit, delivered, stop } = host({ minutes: [0.002] })
  t.after(stop)
  turn(emit, 'b', 1, typed, failed('SERVER', 502))
  await tick()
  assert.equal(rt.state.bots.b.autoRetry.tries, 1)
  emit('b', 'user/message', { content: textBlock('never mind'), source: typed })
  assert.equal(rt.state.bots.b.autoRetry, undefined)
  await wait(200)
  assert.deepEqual(delivered.filter(job => job.role === 'continue'), [])

  turn(emit, 'b', 2, typed, failed('SERVER', 502))
  await tick()
  assert.equal(rt.state.bots.b.autoRetry.tries, 1)
  await rt.stopChat('b')
  assert.equal(rt.state.bots.b.autoRetry, undefined)
})

test('a schedule a restart left goes on, and a try the restart cut off is left to the resumed turn', async (t) => {
  const bots = {
    a: { id: 'a', name: 'Chief' },
    b: { id: 'b', name: 'Writer', autoRetry: { tries: 1, at: Date.now() - 1000, since: Date.now() - 120_000, code: 'SERVER', status: 503 } },
    c: { id: 'c', name: 'Editor', autoRetry: { tries: 2, at: Date.now() - 1000, since: Date.now() - 120_000, code: 'SERVER', status: 503, running: true } },
  }
  const { rt, delivered, stop } = host({ bots })
  t.after(stop)
  await wait(30)
  assert.deepEqual(delivered.map(job => [job.toId, job.role]), [['b', 'continue']])
  assert.equal(rt.state.bots.c.autoRetry, undefined)
})

test('a bad schedule fails loud at load', () => {
  assert.throws(() => host({ minutes: [0] }), /autoRetryMinutes/)
  assert.throws(() => host({ minutes: 'often' }), /autoRetryMinutes/)
})

test('Stop cancels the running Bot even while a subagent interruption is still pending', async (t) => {
  const { rt, emit, stop } = host()
  t.after(stop)
  let finishChild
  const childPending = new Promise(resolve => { finishChild = resolve })
  const reasons = []
  const child = { id: 'child', session: { header: { parentSession: 'b', origin: 'subagent' } } }
  rt.ctx.get = name => name === 'agents' ? { list: () => [child] } : { interrupt: () => childPending }
  rt.resolveAgent = async () => ({ cancel: reason => reasons.push(reason) })
  emit('b', 'turn/start', { turn: 1 })
  let stopping
  try {
    let acknowledged = false
    stopping = rt.stopChat('b').then(result => {
      acknowledged = result
      return result
    })
    await tick()
    assert.deepEqual(reasons, [{ kind: 'user' }])
    assert.equal(acknowledged, true)
  } finally {
    finishChild()
    await stopping
  }
  assert.equal(await stopping, true)
})

test('a scheduled turn that exhausts request retries never schedules a fresh user turn', async t => {
  const { rt, emit, delivered, stop } = host()
  t.after(stop)
  turn(emit, 'b', 1, { kind: 'schedule' }, failed('SERVER', 503))
  await tick()
  assert.equal(rt.state.bots.b.autoRetry, undefined)
  assert.equal(delivered.some(job => job.role === 'continue'), false)
  turn(emit, 'b', 2, typed, failed('SERVER', 503))
  assert.equal(rt.state.bots.b.autoRetry.tries, 1)
})
