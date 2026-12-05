// P-C22: a step admission listener turned away every round of a scheduled task for days, and DSH dropped each
// reminder with its blocked turn. After three blocked rounds in a row the host warns once, and list_team_schedules
// says the rounds never reached the Bot until one of its rounds runs.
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
const TURNED_AWAY = /turned away before its first step/

async function start(config = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-schedule-blocked-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const task = { id: 'sch-1', title: '交库', status: 'active', scheduledAt: new Date(Date.now() + 1_800_000).toISOString(), target: { kind: 'session', sessionId: 'patrol' }, updatedAt: 't0' }
  const schedule = {
    catalog: async () => [{ ...task }],
    list: async () => [], create: async () => ({}), delete: async () => {}, edit: async () => ({ code: 'ok' }),
    holdDelivery() { return () => {} },
    recheckHeld() {},
  }
  const ctx = fakeContext({ services: { schedule } })
  const warned = []
  ctx.logger.warn = (_template, line) => { warned.push(String(line)) }
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 'new1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {} } }), list: async () => ({ items: [] }) },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = createRuntime(ctx, { home, github: false, diagnosticsFile: false, ...config })
  rt.deliver = async () => {}
  await rt.teamTools.find(def => def.name === 'list_bots').execute({}, { agent: { id: 'chief' } })
  const emit = (type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) if (listener.length >= 2) listener({ id: 'patrol' }, { type, data })
  }
  const settle = async () => { for (let tries = 0; tries < 20; tries += 1) await new Promise(resolve => setTimeout(resolve, 5)) }
  let n = 0
  // The schedule delivers a reminder: DSH records it entering the Bot's inbox.
  const remind = () => {
    n += 1
    const messageId = `m-${n}`
    task.lastDelivery = { messageId, deliveredAt: new Date().toISOString(), scheduledAt: new Date().toISOString(), targetSessionId: 'patrol' }
    const reminder = { role: 'user', id: messageId, content: [{ type: 'text', text: 'reminder_prompt_json: "交库"' }], source: { kind: 'schedule' } }
    emit('agent/inbox/spliced', { target: 'turn', start: 0, inserted: [reminder] })
    return reminder
  }
  // One scheduled round: 'first-step' turns the turn away before the reminder is carried in, 'later-step' after it,
  // and 'runs' lets the Bot work and answer.
  const round = async (outcome) => {
    const reminder = remind()
    emit('turn/start', { turn: n })
    if (outcome === 'first-step') emit('turn/end', { turn: n, reason: { kind: 'blocked' } })
    else {
      emit('user/message', reminder)
      emit('assistant/message', { message: { content: [{ type: 'tool-call', id: `c${n}`, name: 'bash', arguments: '{}' }, { type: 'text', text: '交库完成。' }] } })
      emit('turn/end', { turn: n, reason: { kind: outcome === 'later-step' ? 'blocked' : 'completed' } })
    }
    await settle()
  }
  const listed = () => rt.teamTools.find(def => def.name === 'list_team_schedules').execute({}, { agent: { id: 'chief' } })
  const stop = async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
  return { rt, warned, emit, remind, round, settle, listed, stop }
}

test('three rounds turned away in a row warn once and mark the task in list_team_schedules until a round runs', async (t) => {
  const { rt, warned, round, listed, stop } = await start()
  t.after(stop)
  await round('first-step')
  await round('first-step')
  assert.equal(warned.filter(line => TURNED_AWAY.test(line)).length, 0)
  assert.doesNotMatch(await listed(), /turned away/)

  await round('first-step')
  const warnings = warned.filter(line => TURNED_AWAY.test(line))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /scheduled task sch-1 in 巡检's own chat \(session patrol\) was turned away before its first step in 3 rounds in a row; each reminder was dropped with its turn/)
  assert.match(await listed(), /- sch-1 "交库" — .*; its last 3 rounds were turned away before the Bot's first step, so their reminders never reached it \(the first at \d{4}-\d{2}-\d{2} \d{2}:\d{2}.*\)$/m)

  await round('first-step')
  assert.equal(warned.filter(line => TURNED_AWAY.test(line)).length, 1, 'one warning per run of rounds turned away')
  assert.match(await listed(), /its last 4 rounds were turned away/)

  await round('runs')
  assert.doesNotMatch(await listed(), /turned away/)
  assert.deepEqual(rt.state.scheduleBlocked, {})
})

test('blocked turns that did not drop a reminder do not count', async (t) => {
  const { rt, warned, emit, remind, round, settle, stop } = await start()
  t.after(stop)
  // A turn without a reminder in it is turned away.
  emit('turn/start', { turn: 100 })
  emit('turn/end', { turn: 100, reason: { kind: 'blocked' } })
  // A reminder that arrives while a turn runs waits in the inbox for the next turn, which carries it in.
  emit('turn/start', { turn: 101 })
  const queued = remind()
  emit('turn/end', { turn: 101, reason: { kind: 'blocked' } })
  emit('turn/start', { turn: 102 })
  emit('user/message', queued)
  emit('turn/end', { turn: 102, reason: { kind: 'completed' } })
  // The reminder is carried in and a later step is turned away.
  for (let i = 0; i < 3; i += 1) await round('later-step')
  await settle()
  assert.equal(rt.state.scheduleBlocked?.['sch-1'], undefined)
  assert.equal(warned.filter(line => TURNED_AWAY.test(line)).length, 0)
})

test('scheduleBlockedWarnRounds: 0 turns the warning and the mark off', async (t) => {
  const { rt, warned, round, listed, stop } = await start({ scheduleBlockedWarnRounds: 0 })
  t.after(stop)
  for (let i = 0; i < 3; i += 1) await round('first-step')
  assert.equal(warned.filter(line => TURNED_AWAY.test(line)).length, 0)
  assert.doesNotMatch(await listed(), /turned away/)
  assert.equal(rt.state.scheduleBlocked, undefined)
})
