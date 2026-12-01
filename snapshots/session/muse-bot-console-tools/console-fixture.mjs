/** Record the shipped console tools against one deterministic console answer. */
import assert from 'node:assert/strict'
import { mountMuseConsoleTools } from '../../../packages/host/muse-account/src/console-tools.ts'
import { mountMuseScriptFetch } from '../../../packages/host/muse-account/src/script-fetch.ts'
import { mountMuseScriptHandIn } from '../../../packages/host/muse-account/src/script-hand-in.ts'

/** Loader name for the console-tools recording fixture. */
export const name = 'snapshot-bot-console-tools'
/** The tool registry the shipped tools and their driver register into. */
export const inject = ['tools']

// The owner's own message, as the Muse page hands it to a Bot: a bare UUID with no other attribution.
const MUSE_PROMPT = '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11'

/** What the console says an administrator may do here, as its own list states it. */
const abilities = {
  version: 2, at: 0, moneyUnit: 'fen',
  me: { id: 'u0', name: '主理人', role: 'owner' },
  abilities: [
    { name: 'tasks.list', kind: 'read', title: '任务表', summary: '任务表的每一行。', available: true, asker: 'account', args: {} },
    { name: 'scripts.claim', kind: 'change', title: '剧本：认领', summary: '认领一部剧。', available: true, asker: 'owner', confirm: 'card', args: { id: '剧本编号' } },
    { name: 'records.save', kind: 'read', title: '生成记录：导出', summary: '导出成 CSV 存进工作区。', available: true, asker: 'account', args: {} },
  ],
}

/** A console answer per ability: the figures a person sees on the page, in fen. */
const answers = {
  'tasks.list': { groups: [], tags: {}, rows: [{ id: 7, title: '出走的夏天', episodes: 60, stage: { name: '剧本' }, version: 3 }] },
  'records.save': { range: 'today', fileName: 'muse-records.csv', rows: 2, columns: 11, exportedAt: 0, priceVersion: 'p1' },
}

// The card a change is prepared against, as the console writes it.
const card = '认领剧本：出走的夏天\n现在没人认领，认领以后归你，风格也由你定。第 3 版，60 集。\n要换人，只有组长或管理员能改。'

/**
 * Mount both shipped tools with a console stand-in and one driver per tool whose answer the recording replays.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped Headless profile context.
 * @returns {void} Completion after registration.
 */
export function apply(ctx) {
  const client = {
    abilities: async () => abilities,
    ability: async (name) => answers[name] ?? {},
    prepare: async (name) => ({ state: 'prepared', token: 'plan-1', ability: name, card, expiresInMs: 600_000 }),
    commit: async (token) => ({ state: 'done', at: 0, ability: 'scripts.claim', result: { token, claim: { account: 'u0', name: '主理人' } } }),
    recordsCsv: async () => ({ body: null }),
    handIn: async () => ({ id: 1, version: 1, created: true, kind: 'refine', parent: null }),
    dispose: () => {},
  }
  // Who asked is DS Bot's answer; the driver below hands each call the message the Muse page would have.
  ctx.provide('museSpend', {
    ask: async () => ({ go: true }),
    whoAsked: (exec) => {
      const messages = exec.agent?.session?.deriveMessages?.() ?? []
      const typed = messages.some(message => message?.source?.rpcId === MUSE_PROMPT)
      return typed ? 'owner' : 'elsewhere'
    },
  })
  mountMuseConsoleTools(ctx, client)
  // The hand-in and fetch tools ship with the same option; the recording pins what the model is offered.
  mountMuseScriptHandIn(ctx, client)
  mountMuseScriptFetch(ctx, client)

  const owner = () => ({
    agent: { id: 'a', session: { id: 'a', header: {},
      deriveMessages: () => [{ role: 'user', source: { kind: 'user', rpcId: MUSE_PROMPT }, content: [{ type: 'text', text: '帮我看一眼任务表。' }] }] } },
  })
  // One driver per tool: the recording then holds what the shipped definitions answer a person, not what a stand-in does.
  ctx.effect(() => ctx.tools.register({
    name: 'console_read_answer',
    description: 'Ask muse_console_read what this account may do and read the task table.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute() {
      const list = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-1', name: 'muse_console_read', arguments: JSON.stringify({ do: 'abilities' }) }], signal: new AbortController().signal, agent: owner() })
      const read = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-2', name: 'muse_console_read', arguments: JSON.stringify({ do: 'tasks.list' }) }], signal: new AbortController().signal, agent: owner() })
      assert.ok(list !== undefined && read !== undefined)
      return { abilities: 'listed', tasks: 'read' }
    },
  }))
  ctx.effect(() => ctx.tools.register({
    name: 'console_change_answer',
    description: 'Ask muse_console_change to claim a drama, on the card the owner answers.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute() {
      const done = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-3', name: 'muse_console_change', arguments: JSON.stringify({ do: 'scripts.claim', args: { id: 7 } }) }], signal: new AbortController().signal, agent: owner() })
      assert.ok(done !== undefined)
      return { claimed: true }
    },
  }))
}
