import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: 'Chief', role: 'Chief of Staff', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Writer', role: '写作', model: 'deepseek/v4', instructions: '', createdAt: 2 },
    b3: { id: 'b3', sessionId: 'b3', name: 'Coder', role: '代码', instructions: '', createdAt: 3 },
  },
  rooms: {
    r1: {
      id: 'r1', name: 'Launch', named: true, members: ['b2', 'b3'], admin: 'b3', mode: 'everyone', notice: '', sessions: { b3: 'g3' },
      seq: 0,
      log: [],
    },
  },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

let rt
function start(team = TEAM) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-update-'))
  if (!existsSync(join(home, 'state.json'))) writeFileSync(join(home, 'state.json'), JSON.stringify(team))
  const ctx = fakeContext()
  const sent = []
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'v4' }],
      resolveModelInfo: async () => ({}),
    },
    sessionController: {
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId, seq: 1 }, followup: message => sent.push({ sessionId, message }) } }),
      selectModel: async () => {},
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => { route = options; return register(options) }
  rt = createRuntime(ctx, { home })
  const tool = (name, args, sessionId) => rt.teamTools.find(d => d.name === name).execute(args, { agent: { id: sessionId } })
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  const state = () => JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'))
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, tool, call, state, sent, stop }
}

test('a Bot changes itself by leaving out bot, or by naming itself', async (t) => {
  const { tool, state, stop } = start()
  t.after(stop)
  assert.match(await tool('update_bot', { name: 'King', instructions: 'Lead the team' }, 'b2'), /^Updated King\./)
  const king = state().bots.b2
  assert.equal(king.name, 'King')
  assert.equal(king.instructions, 'Lead the team')
  // Its current name resolves to it again.
  assert.equal(await tool('update_bot', { bot: 'King', role: '掌门' }, 'b2'), 'Updated King.')
  assert.equal(state().bots.b2.role, '掌门')
})

test('a Bot cannot change another Bot; a Main Bot can', async (t) => {
  const { tool, state, stop } = start()
  t.after(stop)
  assert.match(await tool('update_bot', { bot: 'Chief', role: 'boss' }, 'b2'), /^Only a Main Bot can change another Bot/)
  assert.equal(state().bots.m1.role, 'Chief of Staff')
  assert.equal(await tool('update_bot', { bot: 'Writer', role: '主笔' }, 'm1'), 'Updated Writer.')
  assert.equal(state().bots.b2.role, '主笔')
  assert.match(await tool('update_bot', { bot: 'Nobody' }, 'm1'), /^No Bot named Nobody/)
})

test('a group Session changes its own Bot; a Session outside the team changes nothing', async (t) => {
  const { tool, state, stop } = start()
  t.after(stop)
  assert.match(await tool('update_bot', { instructions: 'Ship the fix' }, 'g3'), /^Updated Coder\./)
  assert.equal(state().bots.b3.instructions, 'Ship the fix')
  assert.equal(await tool('update_bot', { name: 'King' }, 'stranger'), 'Only Bots on the team can use update_bot.')
})

test('every Bot sees the update_bot rule in its identity section', async (t) => {
  const { ctx, tool, stop } = start()
  t.after(stop)
  // The first load indexes the Sessions; without it selfOf finds no Bot.
  await tool('list_bots', {}, 'b2')
  const text = ctx.sections.get('bot-identity').text({ agent: { id: 'b2' } })
  assert.match(text, /update_bot changes your own settings/)
  assert.match(ctx.sections.get('bot-identity').text({ agent: { id: 'm1' } }), /update_bot changes your own settings/)
})

test('an instructions change goes with the next message the Bot chat reads', async (t) => {
  const { ctx, call, tool, sent, stop } = start()
  t.after(stop)
  const step = ctx.listeners.get('agent/pre-step').find(listener => /profileChanged/.test(String(listener)))
  // What one step of a Session reads beyond the messages that reached it.
  const added = async (sessionId, ...messages) => (await step(
    { agent: { id: sessionId }, step: 1, signal: AbortSignal.timeout(60_000) },
    async () => ({ messages }),
  )).messages.slice(messages.length)
  const typed = { role: 'user', content: [{ type: 'text', text: 'go on' }], source: { kind: 'user' } }

  assert.equal((await call('update-bot', { id: 'b2', instructions: 'Ship the fix' })).ok, true)
  // A step that reads no message takes nothing with it.
  assert.deepEqual(await added('b2'), [])
  const [note, ...more] = await added('b2', typed)
  assert.deepEqual(more, [])
  assert.equal(note.source.kind, 'ds-bot-profile')
  assert.match(note.content[0].text, /profile was updated/)
  assert.match(note.content[0].text, /Ship the fix/)
  // It is read once, and a patch that changes nothing adds nothing.
  assert.deepEqual(await added('b2', typed), [])
  await call('update-bot', { id: 'b2', instructions: 'Ship the fix' })
  await call('update-bot', { id: 'b2', color: 'red' })
  assert.deepEqual(await added('b2', typed), [])
  // Two changes before the next message arrive together.
  await call('update-bot', { id: 'b2', role: '主笔' })
  await call('update-bot', { id: 'b2', instructions: 'Ship twice' })
  const [both] = await added('b2', typed)
  assert.match(both.content[0].text, /Your role is now "主笔"[\s\S]*Ship twice/)

  // A Bot editing itself in its own chat just got the tool result. The same
  // edit from a group Session still reaches the Bot's own chat, not the group.
  assert.match(await tool('update_bot', { instructions: 'Own fix' }, 'b2'), /^Updated Writer\./)
  assert.deepEqual(await added('b2', typed), [])
  assert.match(await tool('update_bot', { instructions: 'From the group' }, 'g3'), /^Updated Coder\./)
  assert.deepEqual(await added('g3', typed), [])
  assert.match((await added('b3', typed))[0].content[0].text, /From the group/)
  // No change opened a turn of its own.
  assert.deepEqual(sent, [])
})

test('a Bot whose greeting is still held gets no notice before its model pick', async (t) => {
  const team = JSON.parse(JSON.stringify(TEAM))
  delete team.bots.b3.model
  team.bots.b3.kickoff = { text: 'Greet the user.', from: null }
  const { call, sent, stop } = start(team)
  t.after(stop)
  assert.equal((await call('update-bot', { id: 'b3', instructions: 'Ship the fix' })).ok, true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(sent.length, 0)
})

// Feedback 1e3f7ba8: how often a Bot reports progress is a setting of its own, rendered into its prompt.
test('update_bot progress switches a Bot between milestone updates and reporting only at the end', async (t) => {
  const { ctx, tool, state, stop } = start()
  t.after(stop)
  const prompt = id => ctx.sections.get('bot-identity').text({ agent: { id } })
  const milestones = /^- Progress: on goal rounds and batch work \(many episodes, files or items in one run\), write nothing between steps or rounds and report once, when the whole batch is done\. Other long tasks follow the milestone rule above\.$/m
  const finalOnly = /^- Progress: on every multi-step task, including goal rounds and batch work, write nothing between steps or rounds and report once, when the task is done or you are truly blocked\.$/m
  const always = '- Whatever your progress setting, say it at once, in a line, when something fails, when the user must decide something, or before you spend money (a paid generation or purchase). update_bot progress changes the setting when the user asks for more or fewer updates.'
  assert.match(prompt('b2'), milestones)
  assert.ok(prompt('b2').includes(always))
  assert.equal(await tool('update_bot', { progress: 'final_only' }, 'b2'), 'Updated Writer.')
  assert.equal(state().bots.b2.progress, 'final_only')
  assert.match(prompt('b2'), finalOnly)
  assert.doesNotMatch(prompt('b2'), milestones)
  assert.ok(prompt('b2').includes(always))
  // Other Bots keep their own setting.
  assert.match(prompt('b3'), milestones)
  // milestones is the default, so it is not stored.
  assert.equal(await tool('update_bot', { progress: 'milestones' }, 'b2'), 'Updated Writer.')
  assert.equal('progress' in state().bots.b2, false)
  assert.match(prompt('b2'), milestones)
  await assert.rejects(tool('update_bot', { bot: 'Writer', progress: 'every_step' }, 'm1'), /"progress" must be one of \["milestones","final_only"\]/)
  // The roster refuses an unknown setting too, for the settings page and other callers.
  await assert.rejects(rt.updateBot('b2', { progress: 'every_step' }), /progress is one of milestones, final_only/)
  assert.equal('progress' in state().bots.b2, false)
  assert.deepEqual(rt.teamTools.find(d => d.name === 'update_bot').parameters.properties.progress.enum, ['milestones', 'final_only'])
})
