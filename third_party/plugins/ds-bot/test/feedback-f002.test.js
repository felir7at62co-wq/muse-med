// Feedback f002 for the team tools: ask_user takes plain string options, list_bots tells
// Bots apart by folder and shows each Session, create_bot warns about a close name, a
// Main Bot reads every team task with list_team_schedules, and a Bot takes back its own
// unanswered card with withdraw_card.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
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
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-f002-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const holds = []
  const rechecks = []
  const schedule = {
    catalog: async () => catalog, list: async () => [], create: async () => ({}), delete: async () => {}, edit: async () => ({}),
    holdDelivery(check) { holds.push(check); return () => holds.splice(holds.indexOf(check), 1) },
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

test('ask_user takes options as label strings or as { label, description } objects', async (t) => {
  const { rt, tool, run, stop } = await start()
  t.after(stop)
  const schema = tool('ask_user').parameters
  assert.deepEqual(validateJsonSchemaValue(schema, { question: 'Next?', options: ['Write', 'Revise'] }), [])
  assert.deepEqual(validateJsonSchemaValue(schema, { question: 'Next?', options: [{ label: 'Write', description: 'From the outline' }] }), [])
  assert.notDeepEqual(validateJsonSchemaValue(schema, { question: 'Next?', options: [{ text: 'Write' }] }), [])
  assert.match(schema.properties.options.description, /\["Write the draft", "Revise the outline"\] both work/)
  await run('ask_user', { question: 'Next?', options: ['Write', { label: 'Revise' }] }, 'writer')
  assert.deepEqual(rt.state.questions.writer.options, [{ label: 'Write' }, { label: 'Revise' }])
})

test('list_bots counts each Bot\'s Sessions, and with bot lists each one with its folder and last activity', async (t) => {
  const updated = Date.UTC(2026, 10, 29, 6, 30)
  const { rt, run, stop } = await start({ sessions: [
    { sessionId: 'writer', updatedAt: updated, cwd: '/work/drama-a' },
    { sessionId: 'writer-bg', updatedAt: updated - 60_000, cwd: '/work/drama-a' },
    { sessionId: 'room-writer', updatedAt: updated - 120_000 },
  ] })
  t.after(stop)
  const all = await run('list_bots', {}, 'chief')
  assert.match(all, /- 转写8 \(Write\)\n {2}now: idle\n {2}sessions: 3 \(0 working\), last active \d{4}-\d\d-\d\d \d\d:\d\d \(UTC[+-]\d\d:\d\d\)/)
  const one = await run('list_bots', { bot: '转写8' }, 'chief')
  assert.match(one, /\n {2}- writer: own chat, idle, last active [^,]+, folder \/work\/drama-a/)
  assert.match(one, /\n {2}- writer-bg: another of its conversations, idle/)
  assert.ok(one.includes(`\n  - room-writer: group "${rt.roomOf('room').name}", idle`))
})

test('create_bot names the Bots whose names are close to the new one', async (t) => {
  const { run, stop } = await start()
  t.after(stop)
  const close = await run('create_bot', { name: '飞书转写8', role: 'Write', instructions: 'Transcribe' }, 'chief')
  assert.match(close, /^Created 飞书转写8\. .*Its name is close to 转写8: /)
  const apart = await run('create_bot', { name: 'Editor', role: 'Edit', instructions: 'Edit' }, 'chief')
  assert.doesNotMatch(apart, /close to/)
})

test('a Main Bot reads every team task with list_team_schedules; other Bots are refused', async (t) => {
  const soon = new Date(Date.now() + 3_600_000).toISOString()
  const catalog = [
    { id: 't1', title: 'Morning check', status: 'active', scheduledAt: soon, target: { kind: 'session', sessionId: 'writer' }, lastDelivery: { deliveredAt: '2026-11-29T01:00:00.000Z', scheduledAt: '2026-11-29T01:00:00.000Z', messageId: 'm1', targetSessionId: 'writer' } },
    { id: 't2', title: 'Group recap', status: 'paused', scheduledAt: soon, target: { kind: 'session', sessionId: 'room' } },
    { id: 't3', title: 'Outside', status: 'active', scheduledAt: soon, target: { kind: 'session', sessionId: 'someone-else' } },
  ]
  const { rt, run, stop } = await start({ catalog })
  t.after(stop)
  const all = await run('list_team_schedules', {}, 'chief')
  assert.match(all, /^Scheduled tasks \(2\):/)
  assert.match(all, /- t1 "Morning check" — 转写8's own chat, session writer; scheduled, next [^;]+\(UTC[^;]+; last delivered /)
  assert.ok(all.includes(`- t2 "Group recap" — group "${rt.roomOf('room').name}", session room; paused; never delivered`))
  assert.doesNotMatch(all, /Outside/)
  assert.match(await run('list_team_schedules', { bot: '转写8' }, 'chief'), /^Scheduled tasks \(1\):\n- t1 /)
  assert.match(await run('list_team_schedules', { active: false }, 'chief'), /^Scheduled tasks \(1\):\n- t2 /)
  assert.match(await run('list_team_schedules', {}, 'writer'), /^Only a Main Bot can see/)
})

test('withdraw_card closes the Bot\'s own unanswered card, which then no longer waits', async (t) => {
  const { rt, run, stop } = await start()
  t.after(stop)
  await run('ask_user', { question: 'Next?', options: ['Write', 'Revise'] }, 'writer')
  const callId = rt.state.questions.writer.callId
  assert.equal(rt.userWaitsOf('writer').length, 1)
  assert.equal(await run('withdraw_card', {}, 'writer'), 'The card is closed.')
  assert.equal(rt.state.questions.writer, undefined)
  assert.equal(rt.state.closedCards.writer[callId], 'withdrawn')
  assert.deepEqual(rt.userWaitsOf('writer'), [])
  assert.equal(await run('withdraw_card', {}, 'writer'), 'You have no unanswered card to take back.')
})

// Feedback 92baeb01: a timed reminder waits while the Bot's chat waits for the user to answer a view card.
// A question card holds nothing (the owner, 12-01: a scheduled task never hangs on an unanswered question).
test('a chat with an unanswered view card holds its timed reminders, a question card does not, and closing the view rechecks them', async (t) => {
  const { rt, run, stop, holds, rechecks } = await start()
  t.after(stop)
  assert.equal(holds.length, 1)
  const held = sessionId => holds[0](sessionId)
  assert.equal(held('writer'), undefined)
  await run('ask_user', { question: 'Next?', options: ['Write', 'Revise'] }, 'writer')
  assert.equal(held('writer'), undefined)
  rt.state.views.writer = { id: 'v1', callId: 'call-view', title: 'Pick', askedAt: Date.now() }
  await rt.save()
  assert.equal(held('writer'), 'waiting for the user to answer a view card')
  assert.equal(held('chief'), undefined)
  const before = rechecks.length
  await run('withdraw_card', { kind: 'view' }, 'writer')
  assert.equal(held('writer'), undefined)
  assert.equal(rechecks.length, before + 1)
})

// Feedback cda72ecf: a drama folder whose name carries a mistyped Hongguo id stays empty beside the dramas in
// production; list_bots marks it, and deletes nothing.
test('list_bots marks a working folder named with a Hongguo id that has no source video and no script', async (t) => {
  const { mkdirSync, writeFileSync: write, existsSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-shell-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const shell = join(root, '误入婚房-7000000000000000001')
  const filmed = join(root, '误入婚房-7000000000000000002')
  const written = join(root, '误入婚房-7000000000000000003')
  const plain = join(root, 'notes')
  for (const dir of [shell, join(filmed, '原片'), join(written, 'episodes'), plain]) mkdirSync(dir, { recursive: true })
  write(join(shell, 'readme.txt'), 'nothing yet')
  write(join(filmed, '原片', 'ep01.MP4'), '')
  write(join(written, 'episodes', 'ep01.md'), '# 1')
  const { run, stop } = await start({ sessions: [
    { sessionId: 'writer', cwd: shell }, { sessionId: 'writer-bg', cwd: filmed }, { sessionId: 'chief', cwd: written },
  ] })
  t.after(stop)
  const out = await run('list_bots', {}, 'chief')
  assert.ok(out.includes(`\n  workspace_empty_shell: true — ${shell} (Hongguo id 7000000000000000001) has no source video and no script yet`))
  assert.doesNotMatch(out, /7000000000000000002 has|7000000000000000003\) has/)
  assert.equal((out.match(/workspace_empty_shell/g) ?? []).length, 1)
  assert.ok(existsSync(shell))
  const { emptyShellOf } = await import('../src/host/empty-shell.js')
  assert.equal(await emptyShellOf(plain), undefined)
  assert.equal(await emptyShellOf(join(root, 'missing-7000000000000000009')), undefined)
})
