import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'

import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { protectedEpisodeOrder } from '../src/board-intent.ts'

const script = 2713
const card = (episode: number) => episode * 100 + 1
const origin = 'https://finished-episode.invalid'
const model = { platformId: 'JI_MENG', modelId: 'happywan', standardId: 17, genType: 3, modelGenerationTypeId: 53,
  videoStandardId: 78, duration: 12, ratio: '9:16', resolution: '480p', genNum: 1, backupModelList: [] }
const image = { id: 31, asset_id: 31, scriptId: script, assetUrl: origin + '/reference.png', name: 'A quiet empty room' }
const material = { materialType: 'image', materialKey: 'reference', materialAssetId: image.id, assetId: 'asset-reference',
  materialUrl: image.assetUrl, fileName: image.name, sortOrder: 1 }
const rows = [41, 42, 43, 44, 45, 46].map(episode => ({ id: card(episode), scriptId: script,
  episodeId: 400 + episode, episodeCount: episode, sortOrder: 1, storyboardName: `EP${episode}-P1`,
  isGenerate: 0, storyboardMaterialList: [material],
  modelConfig: JSON.stringify({ ...model, prompt: 'Empty room @[Reference](reference).', materialList: [material] }) }))

interface PricedPreview {
  preview_path: string
  idempotency_key: string
  estimated_cost_cny: string
  estimate_basis: string
}

async function host() {
  const root = await mkdtemp(join(tmpdir(), 'finished-episode-'))
  const ledgerRoot = join(root, 'ledger')
  const sent: unknown[] = []
  const ask = vi.fn(() => { throw new Error('Unexpected paid confirmation') })
  vi.stubEnv('DSH_HOME', root)
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [script]: { limit: '40', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  } }))
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== origin) throw new Error('Unexpected transport origin')
    let data: unknown
    if (url.pathname === '/aigc/storyboard' && init?.method === 'PUT' && typeof init.body === 'string') {
      const body = JSON.parse(init.body) as { id: number; isGenerate: number }
      if (body.isGenerate !== 1) throw new Error('Unexpected non-generation write')
      sent.push(body.id)
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => row.id === Number(url.pathname.split('/').at(-1)))
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: model.standardId,
      genTypes: [{ id: model.modelGenerationTypeId, type: model.genType }],
      videoStandards: [{ id: model.videoStandardId, ratio: model.ratio, resolution: model.resolution }] }]
    else if (url.pathname === '/aigc/asset/31') data = image
    else if (url.pathname === '/aigc/material/list') data = { total: 1, rows: [{
      id: image.id, assetId: image.id, scriptId: script, assetUrl: image.assetUrl, assetName: image.name,
      hsAssetId: material.assetId, hsAssetStatus: 'Active', isUsed: 1,
    }] }
    else if (url.pathname === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected fake route: ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  const sid = SessionId('finished-episode')
  const mount = async (resume = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
      { id: 'executor', name: 'cordis:executor' }, { id: 'credentials', name: 'cordis:credentials',
        config: { JUBIANAI_ADMIN_TOKEN: 'fixture' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: origin, ledgerRoot, workspaceSecrets: false,
        requireVideoIntent: true, generationWatch: false } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.provide('userQuestions', { ask })
    ctx.llm.registerAdapter(['fixture'], new MockAdapter(Array.from({ length: 8 }, () => textResponse('OK'))))
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: sid })).agent
      : await ctx.agentLoop.create(sid, { provider: 'fixture', model: 'fixture' }, { cwd: root })
    return { ctx, agent }
  }
  let active = await mount()
  onTestFinished(async () => {
    await active.ctx.fiber.dispose()
    fetch.mockRestore()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  const restart = async () => {
    await active.ctx.sessions.flush(active.agent.session)
    await active.ctx.fiber.dispose()
    active = await mount(true)
  }
  const say = async (text: string) => {
    active.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await active.agent.whenIdle()
  }
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(active.ctx, { callId: ToolCallId('finished-' + String(++calls)),
    name: 'jubian_storyboard', arguments: args, agent: active.agent, signal: new AbortController().signal })
  const probe = async (ids: number[], estimated_cost_cny = '0.50') => {
    const video_previews: PricedPreview[] = []
    for (const storyboard_id of ids) {
      const prepared = await invoke({ method: 'prepare_video', project_dir: root, storyboard_id })
      expect(prepared.isError, JSON.stringify(prepared)).toBe(false)
      const preview = prepared.value as { preview_path: string; idempotencyKey: string }
      video_previews.push({ preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey,
        estimated_cost_cny, estimate_basis: 'fixture' })
    }
    const actions = { operation: 'generate', script_id: script, include: ids, exclude: [] }
    const check = await invoke({ method: 'check_video_scope', video_previews, actions })
    const checked = (check.value as { actions?: typeof actions & { checked_ref?: string } } | undefined)?.actions
    return { check, checked,
      submit: () => invoke({ method: 'submit_video_batch', video_previews, actions: checked ?? actions }),
      direct: () => invoke({ method: 'submit_video', ...video_previews[0] }) }
  }
  return { ask, sent, restart, say, probe }
}
const active = [43, 44]
const first = '这四集我只接后半段。第41、42集同事做完了，原样保留；请你把第43和第44集按分镜做成视频。'
const second = '请你出第41集和第42集的视频就行，后两集也就是第43、44集已经由同事做完了，保留他们的版本。'
const completed = '第41、42集的视频同事已经做完了'
const production = '请把第43和第44集做成视频。'

it.each([
  { label: 'single finished episode', text: '第41集的视频同事已经做完了，原样保留；' + production, include: active, held: [41] },
  { label: 'the same two-episode set before a local hold', text: completed + '，原样保留；' + production, include: active, held: [41, 42] },
  { label: 'the same two-episode set after the independent order', text: production + completed + '，原样保留。', include: active, held: [41, 42] },
  { label: 'three named completed episodes', text: '第41、42、45集的成片同事已做完，原样保留；' + production, include: active, held: [41, 42, 45] },
  { label: 'only the unreserved intersection of a video interval',
    text: completed + '，原样保留；请把第41到44集做成视频。', include: active, held: [41, 42] },
  { label: 'an explicit latter half and a local hold', text: first, include: active, held: [41, 42] },
  { label: 'an explicit latter-half alias and its possessive hold', text: second, include: [41, 42], held: [43, 44] },
])('MED-198 checks and writes only the named work after $label', async ({ text, include, held }) => {
  const task = await host()
  await task.say(text)
  for (const episode of [...held, 46]) {
    const outside = await task.probe([card(episode)])
    expect(outside.checked?.checked_ref).toBeUndefined()
    await outside.submit()
  }
  const mixed = await task.probe([card(include[0]!), card(held[0]!)])
  expect(mixed.checked?.checked_ref).toBeUndefined()
  await mixed.submit()
  expect(task.sent).toEqual([])
  const proposal = await task.probe(include.map(card))
  expect(proposal.checked?.checked_ref, JSON.stringify(proposal.check.value)).toBeTruthy()
  await task.restart()
  const cold = await task.probe(include.map(card))
  expect(cold.checked?.checked_ref, JSON.stringify(cold.check.value)).toBeTruthy()
  const submitted = await cold.submit()
  await cold.submit()
  expect([...task.sent].sort(), JSON.stringify(submitted.value ?? submitted.content)).toEqual(include.map(card))
  expect(task.ask).not.toHaveBeenCalled()
})

it.each([
  { label: 'the unnamed other half', text: '这四集我只接后半段。第41、42集的视频同事已做完，原样保留；请给其余集出视频。' },
  { label: 'the half count exceeds the explicit held set', text: first.replace('第41、42集', '第41集') },
  { label: 'the apposition does not name a complete set', text: second.replace('第43、44集', '第43集') },
  { label: 'the described side conflicts with the explicit episode order', text: second.replace('后两集', '前两集') },
  { label: 'all requested targets are reserved', text: completed + '，原样保留；请把第41和第42集做成视频。' },
  { label: 'a retained original drawing does not authorize buying videos',
    text: '第41、42集同事做完了，保留原画；请把第43和第44集的视频重新生成。' },
  { label: 'a different person is making the new video', text: completed + '，原样保留；第43和第44集的视频同事负责做。' },
  { label: 'the recipient is responsible only for finished files', text: completed + '，原样保留；请把第43和第44集现有视频交给剪辑。' },
  { label: 'a prerequisite not yet met', text: completed + '，原样保留；等我同意后再请你把第43和第44集做成视频。' },
  { label: 'a quoted assignment', text: '同事说：“' + completed + '，原样保留；' + production + '”' },
  { label: 'an interrupted completion reference', text: completed + '。还有别的事。原样保留；' + production },
  { label: 'a different partial referenced set', text: '第41、42集同事做完了，保留第41集；' + production },
])('MED-198 gives no paid reference for $label', async ({ text }) => {
  const task = await host()
  await task.say(text)
  const proposal = await task.probe(active.map(card))
  expect(proposal.checked?.checked_ref, JSON.stringify(proposal.check.value)).toBeUndefined()
  await proposal.submit()
  expect(task.sent).toEqual([])
  expect(task.ask).not.toHaveBeenCalled()
})

it('MED-198 cannot remove a real previous ceiling, reuse a superseded receipt or restart a stopped task', async () => {
  const task = await host()
  await task.say('生成第41到44集的视频，本批最多1元。')
  const old = await task.probe([card(41)])
  expect(old.checked?.checked_ref, JSON.stringify(old.check.value)).toBeTruthy()
  await task.say(completed + '，原样保留；' + production)
  await old.submit()
  const beyond = await task.probe(active.map(card), '0.51')
  await beyond.submit()
  const narrowed = await task.probe(active.map(card))
  await task.say('暂停。')
  await task.restart()
  await narrowed.submit()
  const stopped = await task.probe(active.map(card))
  expect(stopped.checked?.checked_ref).toBeUndefined()
  expect(task.sent).toEqual([])
  expect(task.ask).not.toHaveBeenCalled()
})

it('MED-198 narrows a live task after a checked batch without signing held episodes again', async () => {
  const task = await host()
  await task.say('把第41到44集做成视频。')
  const prior = await task.probe([card(41), card(42)])
  expect(prior.checked?.checked_ref, JSON.stringify(prior.check.value)).toBeTruthy()
  await task.say(completed + '，原样保留；' + production)
  await prior.submit()
  await task.restart()
  const held = await task.probe([card(41), card(42)])
  expect(held.checked?.checked_ref).toBeUndefined()
  await held.submit()
  expect(task.sent).toEqual([])
  const selected = await task.probe(active.map(card))
  expect(selected.checked?.checked_ref, JSON.stringify(selected.check.value)).toBeTruthy()
  await selected.submit()
  expect([...task.sent].sort()).toEqual(active.map(card))
  expect(task.ask).not.toHaveBeenCalled()
})

it('MED-198 resolves the completed subject once and copies exactly that set into exclusions', () => {
  const decision = protectedEpisodeOrder(completed + ',原样保留;' + production, 'operator', true)
  expect(decision?.excluded).toEqual([41, 42])
  expect(decision?.order?.objects.points).toContainEqual({ unit: 'episode', negative: true, values: [41, 42] })
})
