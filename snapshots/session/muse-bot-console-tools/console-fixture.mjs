/** Record the shipped console tools against one deterministic console answer. */
import assert from 'node:assert/strict'
import { serviceStatusData } from '../../../services/muse-console/service-status.mjs'
import { SourceError } from '../../../services/muse-console/sources.mjs'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const [{ mountMuseConsoleTools }, { mountMuseScriptFetch }, { mountMuseScriptHandIn }] = await Promise.all([
  importSnapshotModule(
    new URL('../../../packages/host/muse-account/src/console-tools.ts', import.meta.url),
    new URL('../../../packages/host/muse-account/lib/types/console-tools.js', import.meta.url),
  ),
  importSnapshotModule(
    new URL('../../../packages/host/muse-account/src/script-fetch.ts', import.meta.url),
    new URL('../../../packages/host/muse-account/lib/types/script-fetch.js', import.meta.url),
  ),
  importSnapshotModule(
    new URL('../../../packages/host/muse-account/src/script-hand-in.ts', import.meta.url),
    new URL('../../../packages/host/muse-account/lib/types/script-hand-in.js', import.meta.url),
  ),
])

/** Loader name for the console-tools recording fixture. */
export const name = 'snapshot-bot-console-tools'
/** The tool registry the shipped tools and their driver register into. */
export const inject = ['tools']

/** What the console says an administrator may do here, as its own list states it. */
const abilities = {
  version: 2, at: 0, moneyUnit: 'fen',
  me: { id: 'u0', name: '主理人', role: 'owner' },
  abilities: [
    { name: 'knowledge.read', kind: 'read', title: '知识库：阅读', summary: '读正式正文和当前版本。', available: true, asker: 'account', args: { page: '知识页 ID' } },
    { name: 'services.status', kind: 'read', title: '服务状态', summary: '媒体任务和已接入的容量。', available: true, asker: 'account', args: {} },
    { name: 'tasks.list', kind: 'read', title: '任务表', summary: '任务表的每一行。', available: true, asker: 'account', args: {} },
    { name: 'scripts.claim', kind: 'change', title: '剧本：认领', summary: '认领一部剧。', available: true, asker: 'owner', confirm: 'card', args: { id: '剧本编号' } },
    { name: 'records.save', kind: 'read', title: '生成记录：导出', summary: '导出成 CSV 存进工作区。', available: true, asker: 'account', args: {} },
  ],
}

/** A console answer per ability: the figures a person sees on the page, in fen. */
const answers = {
  'knowledge.read': { id: 'rule-platform', title: '平台规则', revision: 2, body: '番茄小说 IP 剧只上红果。', href: '/console/knowledge/rule-platform' },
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
    ability: async (name, args = {}) => {
      if (name !== 'services.status') return answers[name] ?? {}
      const limited = async () => { throw Object.assign(new SourceError('rate_limited', 429), { retryAfter: 17 }) }
      const sources = args.job ? { mediaStatus: { lookup: limited } } : {}
      return { version: 2, at: 0, do: name, result: await serviceStatusData({ sources, viewer: { session: 'snapshot-own-session' }, params: new URLSearchParams(args) }) }
    },
    prepare: async (name) => ({ state: 'prepared', token: 'plan-1', ability: name, card, expiresInMs: 600_000 }),
    commit: async (token) => ({ state: 'done', at: 0, ability: 'scripts.claim', result: { token, claim: { account: 'u0', name: '主理人' } } }),
    recordsCsv: async () => ({ body: null }),
    handIn: async () => ({ id: 1, version: 1, created: true, kind: 'refine', parent: null }),
    dispose: () => {},
  }
  // The recording is an authenticated turn from the owner's Muse.
  ctx.provide('museSpend', {
    ask: async () => ({ go: true }),
    whoAsked: (exec) => exec.agent === undefined ? 'elsewhere' : 'owner',
  })
  mountMuseConsoleTools(ctx, client)
  // The hand-in and fetch tools ship with the same option; the recording pins what the model is offered.
  mountMuseScriptHandIn(ctx, client, { roots: [] })
  mountMuseScriptFetch(ctx, client)

  // One driver per tool: the recording then holds what the shipped definitions answer a person, not what a stand-in does.
  ctx.effect(() => ctx.tools.register({
    name: 'console_read_answer',
    description: 'Ask muse_console_read what this account may do and read the task table.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(_args, exec) {
      const list = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-1', name: 'muse_console_read', arguments: JSON.stringify({ do: 'abilities' }) }], signal: new AbortController().signal, agent: exec.agent })
      const read = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-2', name: 'muse_console_read', arguments: JSON.stringify({ do: 'tasks.list' }) }], signal: new AbortController().signal, agent: exec.agent })
      const knowledge = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-4', name: 'muse_console_read', arguments: JSON.stringify({ do: 'knowledge.read', args: { page: 'rule-platform' } }) }], signal: new AbortController().signal, agent: exec.agent })
      const status = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-5', name: 'muse_console_read', arguments: JSON.stringify({ do: 'services.status' }) }], signal: new AbortController().signal, agent: exec.agent })
      assert.match(JSON.stringify(status), /not_connected/)
      assert.doesNotMatch(JSON.stringify(status), /\"available\":0/)
      const limited = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-6', name: 'muse_console_read', arguments: JSON.stringify({ do: 'services.status', args: { job: 'gj_' + 'a'.repeat(24) } }) }], signal: new AbortController().signal, agent: exec.agent })
      assert.match(JSON.stringify(limited), /rate_limited/)
      assert.match(JSON.stringify(limited), /retryAfter.{0,4}17\b/)
      assert.ok(list !== undefined && read !== undefined)
      // This retained Bot owner still has the task table, even though Desktop omits it.
      assert.match(JSON.stringify(list), /tasks\.list/)
      assert.match(JSON.stringify(read), /出走的夏天/)
      assert.match(JSON.stringify(knowledge), /番茄小说 IP 剧只上红果/)
      return { abilities: 'listed', tasks: 'read', knowledge: 'rule-platform@2' }
    },
  }))
  ctx.effect(() => ctx.tools.register({
    name: 'console_change_answer',
    description: 'Ask muse_console_change to claim a drama, on the card the owner answers.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(_args, exec) {
      const done = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'call-3', name: 'muse_console_change', arguments: JSON.stringify({ do: 'scripts.claim', args: { id: 7 } }) }], signal: new AbortController().signal, agent: exec.agent })
      assert.ok(done !== undefined)
      return { claimed: true }
    },
  }))
}
