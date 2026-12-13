// Feedback 30ff5f5c: a patrol task ran dozens of empty rounds, a dozen of them at night. After three quiet rounds in
// a row (only reading, a line of reply) the task's Bot is told and decides; after many more a task not marked as
// monitoring pauses, the Main Bot hears of it, and the lists say why. The user's resume clears it.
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
  const tool = (name, args, sessionId) => rt.teamTools.find(def => def.name === name).execute(args, { agent: { id: sessionId } })
  const emit = (type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) if (listener.length >= 2) listener({ id: 'patrol' }, { type, data })
  }
  let n = 0
  // One scheduled round: the delivery, the Bot's tool calls and text, the end of the turn.
  const round = async ({ tools = ['read'], text = '没有在产工作区，跳过。', reason = { kind: 'completed' }, toolError = false } = {}) => {
    n += 1
    const messageId = `m-${n}`
    task.lastDelivery = { messageId, deliveredAt: new Date().toISOString(), scheduledAt: new Date().toISOString(), targetSessionId: 'patrol' }
    emit('turn/start', { turn: n })
    emit('user/message', { id: messageId, content: [{ type: 'text', text: 'reminder_prompt_json: "巡检"' }], source: { kind: 'schedule' } })
    emit('assistant/message', { message: { content: [...tools.map((name, i) => ({ type: 'tool-call', id: `c${n}-${i}`, name, arguments: '{}' })), { type: 'text', text }] } })
    if (toolError) emit('tool/result', { turn: n, message: { toolName: 'read', toolCallId: `c${n}-0`, isError: true, content: [] } })
    emit('turn/end', { turn: n, reason })
    for (let tries = 0; tries < 20; tries += 1) await new Promise(resolve => setTimeout(resolve, 5))
  }
  const rounds = async (count, options) => { for (let i = 0; i < count; i += 1) await round(options) }
  const stop = async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
  return { rt, task, edits, delivered, round, rounds, tool, stop }
}

test('failed and cancelled scheduled turns neither count as quiet nor pause a task', async (t) => {
  const { rt, task, edits, round, stop } = await start({ scheduleQuietRemindRounds: 0, scheduleQuietPauseRounds: 2 })
  t.after(stop)
  await round()
  await round({ reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'fixture turn failed' } } })
  await round({ reason: { kind: 'aborted', reason: { kind: 'user' } } })
  assert.equal(task.status, 'active')
  assert.deepEqual(edits, [])
  assert.deepEqual(rt.state.scheduleQuiet, {})
})

test('a failed read interrupts quiet rounds even when the turn completes', async (t) => {
  const { rt, task, edits, delivered, round, stop } = await start({ scheduleQuietRemindRounds: 2, scheduleQuietPauseRounds: 2 })
  t.after(stop)
  await round()
  await round({ toolError: true })
  assert.deepEqual(rt.state.scheduleQuiet, {})
  await round()
  assert.equal(task.status, 'active')
  assert.deepEqual(edits, [])
  assert.deepEqual(delivered, [])
})

test('three quiet rounds tell the task\'s own Bot once, and it decides; the task keeps running', async (t) => {
  const { rt, task, delivered, rounds, stop } = await start()
  t.after(stop)
  await rounds(2, { tools: ['list_bots', 'drama_progress'] })
  assert.equal(delivered.length, 0)
  await rounds(1)
  assert.equal(task.status, 'active')
  assert.deepEqual(delivered.map(job => job.toId), ['patrol'])
  assert.match(delivered[0].text, /Your scheduled task "巡检在产工作区" \(sch-1\) in 巡检's own chat did nothing in its last 3 rounds/)
  assert.match(delivered[0].text, /schedule_monitor with monitor: true/)
  assert.match(delivered[0].text, /BYHOUR=9,10/)
  assert.match(delivered[0].text, /After 24 such rounds in a row it is paused/)
  await rounds(5)
  assert.equal(delivered.length, 1, 'one reminder per run of quiet rounds')
  assert.equal(rt.state.scheduleQuiet['sch-1'], 8)
})

test('twenty-four quiet rounds pause a task, tell the Main Bot and show why; the user\'s resume clears it', async (t) => {
  const { rt, task, edits, delivered, rounds, stop } = await start()
  t.after(stop)
  await rounds(23)
  assert.equal(task.status, 'active')
  await rounds(1)
  assert.equal(task.status, 'paused')
  assert.deepEqual(edits.map(edit => edit.patch), [{ active: false }])
  assert.equal(rt.state.scheduleAutoPaused['sch-1'].rounds, 24)
  assert.deepEqual(delivered.map(job => job.toId), ['patrol', 'chief'])
  assert.match(delivered[1].text, /did nothing in its last 24 rounds, so it is paused/)

  const view = await rt.scheduleEndpoint('schedules', {})
  assert.deepEqual(view.tasks.map(entry => entry.autoPaused?.rounds), [24])
  const listed = await rt.teamTools.find(def => def.name === 'list_team_schedules').execute({}, { agent: { id: 'chief' } })
  assert.match(listed, /paused automatically after 24 rounds that did nothing/)

  await rt.scheduleEndpoint('schedule-set-active', { sessionId: 'patrol', id: 'sch-1', active: true, updatedAt: 't0' })
  assert.equal(task.status, 'active')
  assert.equal(rt.state.scheduleAutoPaused['sch-1'], undefined)
})

test('a monitoring task is reminded about but never paused; only its Bot or the Main Bot can mark it', async (t) => {
  const { rt, task, rounds, tool, stop } = await start()
  t.after(stop)
  rt.state.bots.writer = { id: 'writer', name: 'Writer', role: 'Write', sessionId: 'writer', createdAt: 3 }
  rt.chatOwners.set('writer', 'writer')
  assert.match(await tool('schedule_monitor', { id: 'sch-1', monitor: true }, 'writer'), /belongs to another Bot/)
  assert.match(await tool('schedule_monitor', { id: 'sch-1', monitor: true }, 'patrol'), /is a monitoring task/)
  await rounds(30)
  assert.equal(task.status, 'active')
  const view = await rt.scheduleEndpoint('schedules', {})
  assert.equal(view.tasks[0].monitor, true)
  assert.match(await rt.teamTools.find(def => def.name === 'list_team_schedules').execute({}, { agent: { id: 'chief' } }), /"巡检在产工作区" \[monitoring\]/)
  assert.match(await tool('schedule_monitor', { id: 'sch-1', monitor: false }, 'chief'), /no longer marked/)
  assert.equal(rt.state.scheduleMonitor['sch-1'], undefined)
})

test('a round that writes, messages, or says more is not quiet and starts the count over', async (t) => {
  const { rt, delivered, round, rounds, stop } = await start()
  t.after(stop)
  await rounds(2)
  await round({ tools: ['read', 'write'] })
  assert.equal(rt.state.scheduleQuiet['sch-1'], undefined)
  await rounds(2)
  await round({ tools: [], text: '今天发现三处问题：'.padEnd(260, '。') })
  assert.equal(rt.state.scheduleQuiet['sch-1'], undefined)
  await rounds(2)
  await round({ tools: ['message_bot'] })
  assert.equal(delivered.length, 0)
})

test('the round counts are settings, and 0 turns a step off', async (t) => {
  const quick = await start({ scheduleQuietRemindRounds: 1, scheduleQuietPauseRounds: 2 })
  t.after(quick.stop)
  await quick.rounds(2)
  assert.equal(quick.task.status, 'paused')
  assert.deepEqual(quick.delivered.map(job => job.toId), ['patrol', 'chief'])

  const off = await start({ scheduleQuietRemindRounds: 0, scheduleQuietPauseRounds: 0 })
  t.after(off.stop)
  await off.rounds(30)
  assert.equal(off.task.status, 'active')
  assert.equal(off.delivered.length, 0)
  assert.equal(off.rt.state.scheduleQuiet, undefined)
})
