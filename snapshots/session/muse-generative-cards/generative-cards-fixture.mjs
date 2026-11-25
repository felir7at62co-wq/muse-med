/** Record what a generated card's live sources tell the model, and what a refused one does, over services that answer from fixed data. */
import { cp, mkdir, realpath, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cardSources } from '../../../third_party/plugins/ds-bot/src/host/card-sources.js'

/** Loader name for the generated-card fixture. */
export const name = 'snapshot-generative-cards'
/** Real tool, skill and file services of the shipped profile. */
export const inject = ['tools', 'skills', 'fs']

const READ_AT = 1_788_699_447_886
const drama = (id, title, state, episode, total) => ({
  work: { id: `hongguo:${id}`, sourceId: String(id), title, tags: [], episodeCount: total }, evaluation: null, script: null,
  job: { workId: `hongguo:${id}`, state, lane: 'new', requestedBy: null, progress: { episode, totalEpisodes: total } },
})
const shot = (n, hasVideo, task, extra = {}) => ({ id: `s${n}`, order: n, episode: 1, index: n, durationSec: 5, locked: true, hasVideo, failReason: '', stale: false, task, ...extra })
const services = {
  museAccount: {
    dataStock: async () => ({
      summary: { stock: 130, queued: 11, active: 2, failures: 1, rejected: 4, candidates: 20, addedToday: 3 },
      items: [drama(1, '闪婚后被大佬宠上天', 'transcribing', 17, 40), drama(2, '重生之我在片场当替身', 'downloading', 0, 60)], total: 2, page: 1, limit: 30,
    }),
  },
  workshopConnection: {
    scripts: async () => ({
      items: [{ id: 7, title: '盛夏芬德拉', owner: { id: 1, name: '林岸' }, episodes: 30, words: 93_000, status: 'waiting', latestVersion: 2, project: null, updatedAt: '2026-11-24T03:20:11Z' }],
      total: 1, page: 1, limit: 12, counts: { waiting: 1, picked: 0, inProduction: 0, all: 1 }, canPick: true,
    }),
  },
  jingliuConnection: {
    connection: async () => ({ identity: 'owner' }),
    selected: async () => null,
    productionProgress: async projectId => ({
      projectId, title: '渡口', aspect: '9:16', episodes: [{ number: 1, title: '', hasShots: true }],
      shots: [shot(1, true, null), shot(2, false, { state: 'running', progress: 40 }), shot(3, false, null, { failReason: '内容审核未通过' })],
      assets: { total: 6, ready: 5 }, activeTasks: 1,
    }),
    billingDetails: async () => ({ balance: { unlimited: false, available: '87.40', usedFen: 1260, heldFen: 320, enforced: true }, ledger: [] }),
  },
}

/**
 * Mount the visualize plugin with its live sources over the fixed services.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped Headless profile context.
 * @returns {Promise<void>} Completion after the tool and skill are registered.
 */
export async function apply(ctx) {
  // Saved cards are named by the home's path; the recording knows the resolved spelling alone.
  for (const name of ['MUSE_HOME', 'DSH_HOME']) {
    const home = process.env[name]
    if (home === undefined) continue
    process.env[name] = await realpath(home)
    ctx.effect(() => () => { process.env[name] = home }, 'generated cards recording: home path')
  }
  // The plugin stands outside the model's workspace with the Host peers it imports.
  const source = fileURLToPath(new URL('../../../third_party/plugins/dsh-visualize/', import.meta.url))
  const plugin = join(process.cwd(), '.dsh', 'plugins', 'dsh-visualize')
  await mkdir(plugin, { recursive: true })
  for (const part of ['lib', 'assets', 'package.json']) await cp(join(source, part), join(plugin, part), { recursive: true })
  const requireHost = createRequire(new URL('../../../apps/desktop-host/package.json', import.meta.url))
  for (const peer of ['@deepseek-ai/schemastery', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-skill']) {
    const target = join(plugin, 'node_modules', peer)
    await mkdir(dirname(target), { recursive: true })
    await symlink(dirname(requireHost.resolve(`${peer}/package.json`)), target, process.platform === 'win32' ? 'junction' : 'dir')
  }
  const load = part => import(pathToFileURL(join(plugin, part)).href)
  const { VisualizeBridge, Config } = await load('lib/bridge.js')
  const runtime = {
    ctx: { get: service => services[service] }, config: { timeZone: 'Asia/Shanghai' }, botOf: () => undefined,
    warn: (...args) => { throw new Error(args.map(String).join(' ')) },
    // The usage ledger of this team: one Bot, two calls.
    usageView: async () => ({ now: '2026-11-24 09', owners: [{ kind: 'bot', id: 'writer', name: 'Writer' }], rows: [['2026-11-24 08', 0, 0, 0, 20_000, 0, 0, 1_500, 1], ['2026-11-23 20', 0, 0, 0, 10_000, 0, 0, 500, 1]] }),
  }
  // The deployment lists the sources as the shipped composition row does; the moment of a reading is pinned.
  const bridge = new VisualizeBridge(Config({ sources: ['transcription_board', 'spending', 'script_library', 'jingliu_project', 'jingliu_shots'] }), () => READ_AT)
  // Nobody types in Muse here. The first cards are recorded as the owner gets them, those after them as the sources' own gate has it, but for one source.
  const owners = messages => !messages.some(message => message.source?.callId === 'call_spend')
  for (const entry of cardSources(runtime)) {
    const source = { ...entry, admits: caller => owners(caller.messages()) || entry.name === 'script_library' || entry.admits(caller) }
    ctx.effect(() => bridge.register(source), `generated cards recording: ${entry.name}`)
  }
  ctx.provide('visualizeBridge', bridge)
  // The refused calls are the point here; the plugin's own follow-up on them is recorded elsewhere.
  await ctx.plugin(await load('lib/index.js'), { selfRepair: false }).await()
}
