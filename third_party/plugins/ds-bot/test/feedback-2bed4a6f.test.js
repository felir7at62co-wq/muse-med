// Feedback 2bed4a6f: a stale view card held a 30-minute check for 5.6 hours; the list still said active, and the missed
// rounds vanished. DSH now skips the rounds of a hold that outlasts its skip wait; DS Bot tells the Main Bot of the first
// skip and every list says how long a task has been held and how many rounds it skipped.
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
    writer: { id: 'writer', name: '转写8', role: 'Write', sessionId: 'writer', createdAt: 2, openParts: [{ sessionId: 'writer-bg' }] },
  },
  rooms: { room: { id: 'room', name: 'Desk', members: ['chief', 'writer'], admin: 'chief', mode: 'admin', sessions: { writer: 'room-writer' }, seq: 0, log: [] } },
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  views: {},
  prefs: {},
  revision: 0,
}

async function start({ catalog = [], sessions = [] } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-2bed4a6f-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const holds = []
  const rechecks = []
  const schedule = {
    catalog: async () => catalog, list: async () => [], create: async () => ({}), delete: async () => {}, edit: async () => ({}),
    holdDelivery(check, options = {}) { const hold = { check, options }; holds.push(hold); return () => holds.splice(holds.indexOf(hold), 1) },
    recheckHeld() { rechecks.push(Date.now()) },
  }
  const ctx = fakeContext({ services: { schedule } })
  let created = 0
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: {
      create: async () => ({ sessionId: `new${++created}` }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {} } }),
      list: async () => ({ items: sessions }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = createRuntime(ctx, { home, github: false, diagnosticsFile: false })
  const tool = name => rt.teamTools.find(def => def.name === name)
  const run = (name, args, sessionId, extra = {}) => tool(name).execute(args, { agent: { id: sessionId }, callId: `call-${name}`, concludeTurn() {}, ...extra })
  await run('list_bots', {}, 'chief')
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { rt, tool, run, stop, holds, rechecks }
}

const skip = (extra = {}) => ({ id: 'patrol', title: 'Patrol', sessionId: 'writer', reason: 'waiting for the user to answer a view card',
  heldSince: new Date(Date.now() - 65 * 60_000).toISOString(), occurrenceAt: '2026-12-01T01:00:00.000Z', skipped: 1, ...extra })

test('the first skipped round of a hold reaches the Main Bot, naming the task, the chat, the wait and the way out', async (t) => {
  const { rt, stop, holds } = await start()
  t.after(stop)
  const delivered = []
  rt.deliver = async args => { delivered.push(args) }
  const [{ options }] = holds
  options.onSkipped(skip())
  options.onSkipped(skip({ skipped: 2 }))
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].toId, 'chief')
  assert.equal(delivered[0].role, 'notice')
  assert.match(delivered[0].text, /^Scheduled task "Patrol" \(patrol\) in 转写8's own chat has been held for 65 min \(waiting for the user to answer a view card\), so its round at .* was skipped, and further rounds are skipped until that is answered\. Answer or close the open card there, or ask the user to resume the task/)
  // A hold in the Main Bot's own chat would start the very turn its card waits in: no notice.
  options.onSkipped(skip({ id: 'own', sessionId: 'chief' }))
  assert.equal(delivered.length, 1)
})

test('the team list says how long a task has been held and how many rounds it skipped', async (t) => {
  const soon = new Date(Date.now() + 1_800_000).toISOString()
  const since = new Date(Date.now() - 125 * 60_000).toISOString()
  const catalog = [
    { id: 'patrol', title: 'Patrol', status: 'active', scheduledAt: soon, target: { kind: 'session', sessionId: 'writer' }, deliveryHeld: { reason: 'waiting for the user to answer a view card', since, skipped: 3 } },
  ]
  const { run, stop } = await start({ catalog })
  t.after(stop)
  assert.match(await run('list_team_schedules', {}, 'chief'), /- patrol "Patrol" — 转写8's own chat, session writer; held for 125 min \(waiting for the user to answer a view card\), 3 round\(s\) skipped, next /)
})
