// Feedback 30ff5f5c: a patrol task ran dozens of empty rounds, a dozen of them at night. After three idle rounds
// in a row (only reading, a line of reply) the task pauses, the Main Bot hears of it, and the lists say why;
// the user's resume clears it.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

const TEAM = {
  version: 1,
  mainBotIds: ['chief'],
  bots: {
    chief: { id: 'chief', name: 'Chief', role: 'Lead', sessionId: 'chief', createdAt: 1 },
    patrol: { id: 'patrol', name: '巡检', role: 'Watch', sessionId: 'patrol', createdAt: 2 },
  },
  rooms: {}, agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: {}, revision: 0,
}

async function start(config = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-30ff5f5c-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const task = { id: 'sch-1', title: '巡检在产工作区', status: 'active', scheduledAt: new Date(Date.now() + 1_800_000).toISOString(), target: { kind: 'session', sessionId: 'patrol' }, updatedAt: 't0' }
  const edits = []
  const schedule = {
    catalog: async () => [{ ...task }],
    list: async () => [], create: async () => ({}), delete: async () => {},
    edit: async (request) => {
      edits.push(request)
      if (request.patch?.active !== undefined) task.status = request.patch.active ? 'active' : 'paused'
      return { code: 'ok' }
    },
    holdDelivery() { return () => {} },
    recheckHeld() {},
  }
  const ctx = fakeContext({ services: { schedule } })
  const delivered = []
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 'new1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {} } }), list: async () => ({ items: [] }) },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = createRuntime(ctx, { home, github: false, diagnosticsFile: false, ...config })
  rt.deliver = async (job) => { delivered.push(job) }
  await rt.teamTools.find(def => def.name === 'list_bots').execute({}, { agent: { id: 'chief' } })
  // Lets the schedule service attach.
  for (let tries = 0; rt.scheduleEndpoint === undefined && tries < 50; tries += 1) await new Promise(resolve => setTimeout(resolve, 10))
  const emit = (type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) if (listener.length >= 2) listener({ id: 'patrol' }, { type, data })
  }
  let n = 0
  // One scheduled round: the delivery, the Bot's tool calls and text, the end of the turn.
  const round = async ({ tools = ['read'], text = '没有在产工作区，跳过。' } = {}) => {
    n += 1
    const messageId = `m-${n}`
    task.lastDelivery = { messageId, deliveredAt: new Date().toISOString(), scheduledAt: new Date().toISOString(), targetSessionId: 'patrol' }
    emit('turn/start', { turn: n })
    emit('user/message', { id: messageId, content: [{ type: 'text', text: 'reminder_prompt_json: "巡检"' }], source: { kind: 'schedule' } })
    emit('assistant/message', { message: { content: [...tools.map((name, i) => ({ type: 'tool-call', id: `c${n}-${i}`, name, arguments: '{}' })), { type: 'text', text }] } })
    emit('turn/end', { turn: n, reason: { kind: 'completed' } })
    for (let tries = 0; tries < 20; tries += 1) await new Promise(resolve => setTimeout(resolve, 5))
  }
  const stop = async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
  return { rt, task, edits, delivered, round, stop }
}

test('three idle scheduled rounds in a row pause the task, tell the Main Bot, and show why', async (t) => {
  const { rt, task, edits, delivered, round, stop } = await start()
  t.after(stop)
  await round()
  await round({ tools: ['list_bots', 'drama_progress'] })
  assert.equal(task.status, 'active')
  assert.equal(rt.state.scheduleIdle['sch-1'], 2)
  await round()
  assert.equal(task.status, 'paused')
  assert.deepEqual(edits.map(edit => edit.patch), [{ active: false }])
  assert.equal(rt.state.scheduleAutoPaused['sch-1'].rounds, 3)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].toId, 'chief')
  assert.match(delivered[0].text, /"巡检在产工作区" \(sch-1\) in 巡检's own chat did nothing in its last 3 rounds/)
  assert.match(delivered[0].text, /BYHOUR=9,10/)

  const view = await rt.scheduleEndpoint('schedules', {})
  assert.deepEqual(view.tasks.map(entry => entry.autoPaused?.rounds), [3])
  const listed = await rt.teamTools.find(def => def.name === 'list_team_schedules').execute({}, { agent: { id: 'chief' } })
  assert.match(listed, /paused automatically after 3 rounds that did nothing/)

  // The user's resume clears the reason and starts the count over.
  await rt.scheduleEndpoint('schedule-set-active', { sessionId: 'patrol', id: 'sch-1', active: true, updatedAt: 't0' })
  assert.equal(task.status, 'active')
  assert.equal(rt.state.scheduleAutoPaused['sch-1'], undefined)
})

test('a round that writes, messages, or says more is not idle and resets the count', async (t) => {
  const { rt, task, round, stop } = await start()
  t.after(stop)
  await round()
  await round()
  await round({ tools: ['read', 'write'] })
  assert.equal(rt.state.scheduleIdle['sch-1'], undefined)
  await round()
  await round()
  await round({ tools: [], text: '今天发现三处问题：'.padEnd(260, '。') })
  assert.equal(rt.state.scheduleIdle['sch-1'], undefined)
  await round()
  await round({ tools: ['message_bot'] })
  assert.equal(task.status, 'active')
})

test('scheduleIdlePauseRounds sets the count, and 0 turns the pause off', async (t) => {
  const two = await start({ scheduleIdlePauseRounds: 2 })
  t.after(two.stop)
  await two.round()
  await two.round()
  assert.equal(two.task.status, 'paused')

  const off = await start({ scheduleIdlePauseRounds: 0 })
  t.after(off.stop)
  for (let i = 0; i < 4; i += 1) await off.round()
  assert.equal(off.task.status, 'active')
  assert.equal(off.rt.state.scheduleIdle, undefined)
})
