import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

// Muse: settings other plugins keep on the Bot that speaks in a Session (the video tools' defaults).
async function start() {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-settings-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1, mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: {}, revision: 0,
    rooms: { r: { id: 'r', name: '剧组', members: ['a', 'b'], admin: 'a', mode: 'everyone', notice: '', sessions: { b: 'g-b' } } },
    bots: { a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1 },
      b: { id: 'b', name: '制片 Bot', role: 'Production', sessionId: 'b2', segments: [{ sessionId: 'b' }], createdAt: 2 } },
  }))
  const ctx = fakeContext(), provided = {}
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() {} } }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} }, sessions: { flush: async () => {} },
    provide: (name, value) => { provided[name] = value; return () => { delete provided[name] } },
  })
  const rt = createRuntime(ctx, { home })
  await rt.load()
  const saved = () => JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'))
  return { rt, ctx, provided, saved, stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

const video = { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', seconds: 'script', audio: true, saved_at: '2026-11-27T10:00:00.000Z' }

test('a Bot keeps its own video settings, read from its own chat and from its group Session', async (t) => {
  const { provided, rt, saved, stop } = await start()
  t.after(stop)
  const settings = provided.museBotSettings
  assert.equal(Object.isFrozen(settings), true)
  assert.deepEqual(Object.keys(settings), ['get', 'set'])
  assert.equal(await settings.get('b2', 'video'), undefined)
  assert.deepEqual(await settings.set('b2', 'video', video), video)
  assert.deepEqual(await settings.get('b2', 'video'), video)
  assert.deepEqual(await settings.get('g-b', 'video'), video)
  assert.equal(await settings.get('a', 'video'), undefined)
  assert.deepEqual(saved().bots.b.settings, { video })
  assert.deepEqual(rt.state.bots.b.settings.video, video)
  // What a caller holds is a copy: changing it changes nothing saved.
  const read = await settings.get('b2', 'video')
  read.model = 'other'
  assert.equal((await settings.get('b2', 'video')).model, 'seedance-2.0')
  assert.deepEqual(await settings.set('b2', 'video', { ...video, model: 'seedance-2.5' }), { ...video, model: 'seedance-2.5' })
  assert.equal(saved().bots.b.settings.video.model, 'seedance-2.5')
})

test('a Session no Bot speaks in has no settings, and an unknown name or a value that is not a small JSON object is refused', async (t) => {
  const { provided, saved, stop } = await start()
  t.after(stop)
  const settings = provided.museBotSettings
  // An archived part of the Bot's chat, a sub-task and an unknown Session.
  for (const sessionId of ['b', 'child', 'nobody']) {
    assert.equal(await settings.get(sessionId, 'video'), undefined)
    await assert.rejects(settings.set(sessionId, 'video', video), { code: 'bot/not-a-bot' })
  }
  await assert.rejects(settings.get('b2', 'voice'), { code: 'bot/invalid' })
  await assert.rejects(settings.set('b2', 'voice', video), { code: 'bot/invalid' })
  for (const value of [null, 'text', [1], new Map(), { note: 'x'.repeat(4096) }]) {
    await assert.rejects(settings.set('b2', 'video', value), { code: 'bot/invalid' }, String(value))
  }
  // Exactly 4096 bytes of JSON is accepted; multibyte text counts in bytes.
  const exact = { note: 'x'.repeat(4096 - JSON.stringify({ note: '' }).length) }
  assert.deepEqual(await settings.set('b2', 'video', exact), exact)
  await assert.rejects(settings.set('b2', 'video', { note: '镜'.repeat(1400) }), { code: 'bot/invalid' })
  assert.deepEqual(saved().bots.b.settings, { video: exact })
})

test('unloading DS Bot takes the service away', async () => {
  const { provided, stop } = await start()
  assert.ok(provided.museBotSettings)
  await stop()
  assert.equal(provided.museBotSettings, undefined)
})
