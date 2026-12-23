import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as DramaSettings from '@deepseek-ai/dsh-drama-settings'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { validateNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { collectionMembership, resolveBoard } from '../src/board-intent.ts'
import * as Jubian from '../src/index.ts'
import { paymentTarget, type VideoBatchItem } from '../src/native.ts'
import { existingCardVersion } from '../src/ordered-cards.ts'
import { actionPointer, actionState, assertPaidVideoIntent, captureEpisodeContext, contextPath, matchesTaskRecord,
  paidVideoIntent, recordActionTurn, taskCollectionMatch, type VideoPaymentTarget } from '../src/video-intent.ts'

const owner = SessionId('membership-replay')
const scriptId = 4921
const message = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const event = (text: string, sequence: number) => ({
  type: 'user/message' as const, surfaceOp: 'append' as const, seq: SessionSeq(sequence), time: sequence, data: message(text),
})
const initial = (cwd?: string) => paidVideoIntent.init({ ...Session.create(owner).header, ...(cwd ? { cwd } : {}) }, SessionLogOffset(0))
const restart = (state: ReturnType<typeof paidVideoIntent.stateSchema.parse>) =>
  paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(state)))

async function workspace() {
  const home = await mkdtemp(join(tmpdir(), 'membership-replay-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const cwd = join(home, 'project')
  const config = join(cwd, 'project_config.json')
  const ledger = new JubianLedger({ root: join(home, 'ledger') })
  await mkdir(cwd)
  await mkdir(ledger.root)
  await writeFile(config, JSON.stringify({ jubian_script_id: scriptId }))
  return { home, cwd, config, ledger }
}

const rows = [1, 2].map(pack => ({
  id: 80 + pack, scriptId, episodeId: 218, episodeCount: 8, sortOrder: pack, storyboardName: `EP08-P${pack}`,
  isGenerate: 0, modelConfig: JSON.stringify({ modelId: 'happywan', prompt: `scene ${pack}` }), storyboardMaterialList: [],
}))

it('requires a version for each current card and never backfills an incomplete prior witness', async () => {
  const { cwd, ledger } = await workspace()
  const state = paidVideoIntent.apply(initial(cwd), event('第8集只生成现有的2张分镜视频。', 1))
  if (!state.grantId) throw new Error('Missing collection request')
  recordActionTurn(ledger.root, owner, state)
  captureEpisodeContext(ledger.root, owner, state)
  const file = contextPath(ledger.root, owner, state.grantId) + '.collection'
  const lookup = (inventory: Record<string, unknown>[]) => taskCollectionMatch(ledger.root, owner, restart(state),
    { scriptId, projectDir: cwd, episode: 8, providerEpisodeId: 218, storyboardId: 81 }, new AbortController().signal,
    inventory, true, ledger)
  const incomplete = rows.map(row => row.id === 82 ? { ...row, modelConfig: null } : row)
  await expect(lookup(incomplete)).resolves.toBeUndefined()
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  const bound = await lookup(rows)
  expect(bound?.inventory).toEqual([[81, 82]])
  const original = await readFile(file, 'utf8')
  const [group] = collectionMembership.parse(JSON.parse(original))
  if (!group?.versions) throw new Error('Expected a complete versioned inventory')
  expect(group.versions).toEqual(Object.fromEntries(rows.map(row => [row.id, existingCardVersion(row)])))
  await expect(lookup([...rows].reverse())).resolves.toEqual(bound)
  await expect(lookup(incomplete)).rejects.toThrow('原有分镜的完整清单或版本已变化')
  await expect(lookup(rows.map(row => row.id === 82 ? { ...row, scriptUrl: 'revision-2' } : row)))
    .rejects.toThrow('原有分镜的完整清单或版本已变化')
  expect(await readFile(file, 'utf8')).toBe(original)
  delete group.versions['82']
  const damaged = JSON.stringify([group])
  await writeFile(file, damaged)
  await expect(lookup(rows)).rejects.toThrow('原有分镜的完整清单或版本已变化')
  expect(await readFile(file, 'utf8')).toBe(damaged)
  expect(await ledger.records()).toEqual([])
})

it.each(['original', 'directory gone', 'rebound', 'invalid project', 'no directory on replay'])(
  'rechecks the prior project before resuming only the requested episode: %s', async (condition) => {
    const { cwd, config, ledger } = await workspace()
    const request = event('生成第8到9集视频。', 1)
    const stop = event('暂停。', 2)
    const again = event('只生成第8集视频，其他集暂停。', 3)
    const active = paidVideoIntent.apply(initial(cwd), request)
    const paused = paidVideoIntent.apply(active, stop)
    const pointer = actionPointer(ledger.root, owner)
    const original = contextPath(ledger.root, owner, request.data.id)
    captureEpisodeContext(ledger.root, owner, active)
    recordActionTurn(ledger.root, owner, actionState(active))
    expect(matchesTaskRecord(await readFile(pointer, 'utf8'), owner, actionState(active))).toBe(true)
    recordActionTurn(ledger.root, owner, actionState(paused))
    expect(await readFile(pointer, 'utf8')).toBe('')
    if (condition === 'directory gone') await rename(cwd, cwd + '-offline')
    if (condition === 'rebound') await writeFile(config, JSON.stringify({ jubian_script_id: scriptId + 1 }))
    if (condition === 'invalid project') await writeFile(config, JSON.stringify({ jubian_script_id: 0 }))
    const prior = condition === 'no directory on replay'
      ? paidVideoIntent.apply(paidVideoIntent.apply(initial(), request), stop) : restart(paused)
    const resumed = actionState(paidVideoIntent.apply(prior, again))
    if (condition === 'no directory on replay') {
      expect(resumed.cwd).toBeNull()
      expect(resumed.grant).toBeNull()
    } else {
      expect(resumed).toMatchObject({ messageId: again.data.id, grantId: request.data.id, excluded: [9],
        boundary: { choiceRound: request.data.id }, grant: { kind: 'episodes', only: [8] } })
    }
    recordActionTurn(ledger.root, owner, resumed)
    const saved = await readFile(pointer, 'utf8')
    if (condition === 'original') expect(matchesTaskRecord(saved, owner, resumed)).toBe(true)
    else expect(saved).toBe('')
    expect(await readFile(original, 'utf8')).toBe(JSON.stringify(String(scriptId)))
    expect(await ledger.records()).toEqual([])
  })

it.each([
  ['把做好的视频放到这个目录。', true],
  ['我已登录，你检查一下，把做好的视频存到这个目录里。', true],
  ['成片放在这个目录。', false],
  ['我已登录，切换项目，把做好的视频放在这个目录里。', false],
  ['把做好的视频放到这个目录。停止制作。', false],
] as const)('distinguishes completed-output supplements from a change of authority: %s', async (note, retains) => {
  const { cwd, ledger } = await workspace()
  const request = event('给我生成第6集', 1)
  const active = paidVideoIntent.apply(initial(cwd), request)
  const supplement = event('@Q:\\work\\finished\\ ' + note, 2)
  const observed = paidVideoIntent.apply(restart(active), supplement)
  if (retains) {
    expect(observed).toMatchObject({ messageId: request.data.id, grantId: request.data.id, requireOriginalProject: true })
    expect(observed.grant).toEqual(active.grant)
  } else {
    expect(observed).toMatchObject({ messageId: supplement.data.id, grant: null, interrupted: true })
  }
  const halted = paidVideoIntent.apply(active, event('停止制作。', 2))
  const after = paidVideoIntent.apply(restart(halted), event('@Q:\\work\\finished\\ ' + note, 3))
  expect(actionState(after).grant).toBeNull()
  expect(await ledger.records()).toEqual([])
})

async function nativeSession(seriesBudgetCents: number, writeBack = false) {
  const { home, cwd, config, ledger } = await workspace()
  vi.stubEnv('DSH_HOME', home)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const origin = 'http://127.0.0.1'
  const model = { modelId: 'happywan', platformId: 'YU_DIAN', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1, materialList: [], backupModelList: [] }
  const asset = { id: 31, scriptId, assetId: 31, hsAssetId: 'lead', assetUrl: 'https://fixtures.invalid/lead.png',
    assetName: 'Lead', name: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }
  const cards = rows.map(row => ({ ...row,
    modelConfig: JSON.stringify({ ...model, prompt: `@[Lead](lead) crosses a silent courtyard ${row.id}` }),
    storyboardMaterialList: [{ materialAssetId: asset.id, assetId: 'lead', fileName: 'Lead', materialKey: 'lead',
      materialType: 'image', materialUrl: asset.assetUrl, sortOrder: 1 }],
  }))
  const writes: number[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== origin) throw new Error('Unexpected fixture origin')
    const reply = (data: unknown) => Response.json({ code: 200, data })
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard' && typeof init.body === 'string') {
      const order = z.looseObject({ id: z.number(), isGenerate: z.literal(1) }).parse(JSON.parse(init.body))
      const card = cards.find(row => row.id === order.id)
      if (!card) throw new Error('Unknown provider card')
      if (writeBack) Object.assign(card, order)
      writes.push(order.id)
      return reply(1)
    }
    if (init?.method !== 'GET') throw new Error('Unexpected operation')
    switch (url.pathname) {
      case '/aigc/storyboard/list': return reply({ rows: cards, total: cards.length, hasMore: false })
      case '/aigc/material/list': return reply({ total: 1, rows: [asset] })
      case '/aigc/asset/31': return reply(asset)
      case '/admin/aigc/video/task/list': return reply({ rows: [], total: 0 })
      case '/model/charge/getSelectList': return reply([{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
        videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }])
      default: {
        const card = cards.find(row => url.pathname === `/aigc/storyboard/${row.id}`)
        if (card) return reply(card)
        throw new Error('Unexpected provider read')
      }
    }
  })
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'drama-settings', name: 'cordis:drama', config: { seriesBudgetCents } },
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: origin, workspaceSecrets: false, ledgerRoot: ledger.root, requireVideoIntent: true } },
  ], builtins: { drama: DramaSettings, prompt: SystemPrompt, tools: Tools, executor: NativeExecutor,
    credentials: MemoryCredentials, jubian: Jubian } })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  const projection = await ctx.sessionProjections.register(paidVideoIntent)
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('OK'), textResponse('OK'), textResponse('OK')]))
  const agent = await ctx.agentLoop.create(owner, { provider: 'mock', model: 'mock' }, { cwd })
  const say = async (text: string) => {
    agent.followup(message(text))
    await agent.whenIdle()
    return projection.stateOf(agent.session)
  }
  let call = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, { agent, signal: new AbortController().signal,
    callId: ToolCallId(`replay-${++call}`), name: 'jubian_storyboard', arguments: args })
  const prepare = async () => {
    const previews: VideoBatchItem[] = []
    for (const card of cards) {
      const result = await invoke({ method: 'prepare_video', storyboard_id: card.id, project_dir: cwd })
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      const preview = z.object({ preview_path: z.string(), idempotencyKey: z.string() }).parse(result.value)
      previews.push({ preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey,
        estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
    }
    return previews
  }
  const check = async (include: number[], previews: VideoBatchItem[], expected: 'generate' | 'fill_missing') => {
    const checked = await invoke({ method: 'check_video_scope', video_previews: previews,
      actions: { operation: 'generate', script_id: scriptId, include, exclude: [] } })
    expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
    const { actions } = z.object({ actions: z.looseObject({
      operation: z.literal(expected), include: z.array(z.number()), checked_ref: z.string().regex(/^[a-f0-9]{64}$/u),
    }) }).parse(checked.value)
    expect(actions.include).toEqual(include)
    const submit = () => invoke({ method: 'submit_video_batch', actions, video_previews: previews })
    return { actions, submit }
  }
  const verify = (candidate: VideoPaymentTarget) => assertPaidVideoIntent(ctx, projection, agent, candidate, ledger.root, undefined, false)
  return { config, cards, ledger, writes, say, check, prepare, verify }
}

async function operatorSession(boundEarlier = false, seriesBudgetCents = 100) {
  const { config, cards, ledger, writes, say, check, prepare, verify } = await nativeSession(seriesBudgetCents)
  if (!boundEarlier) await rename(config, config + '.pending')
  const earlier = await say('生成第7集视频。')
  if (!earlier.messageId) throw new Error('Missing earlier turn')
  const prior = contextPath(ledger.root, owner, earlier.messageId)
  if (boundEarlier) {
    expect(await readFile(prior, 'utf8')).toBe(JSON.stringify(String(scriptId)))
  } else {
    await expect(readFile(prior)).rejects.toMatchObject({ code: 'ENOENT' })
    await rename(config + '.pending', config)
  }
  const current = await say('第8集2个包都生成视频。')
  expect(current.board?.terms.choiceRound).toBe(earlier.messageId)
  if (!current.board || !current.messageId) throw new Error('Missing current board')
  expect(await readFile(contextPath(ledger.root, owner, current.messageId), 'utf8')).toBe(JSON.stringify(String(scriptId)))
  const match = resolveBoard(current.board, owner, scriptId, cards)
  expect(match).toMatchObject({ inventory: [[81, 82]], boundary: { source: current.messageId,
    slices: [{ unit: 'episode', episode: 8, include: [1, 2], exclude: [] }] } })
  if (!match) throw new Error('Expected a live inventory match')
  const previews = await prepare()
  const { actions, submit } = await check([81, 82], previews, 'generate')
  const first = previews[0]
  if (!first) throw new Error('Missing prepared card')
  const frozen = validateNativeVideoPreview(JSON.parse(await readFile(first.preview_path, 'utf8')))
  const target: VideoPaymentTarget = { ...paymentTarget(first.preview_path, frozen),
    checkedAction: { source: current.messageId, operation: actions.operation, match } }
  return { ledger, say, prior, target, verify, writes, previews, submit }
}

it('reconciles real writeback but does not replace a missing original version with its paid receipt', async () => {
  const { say, prepare, check, ledger, cards, writes } = await nativeSession(100, true)
  const current = await say('第8集只生成现有的2张分镜视频。')
  if (!current.grantId) throw new Error('Missing collection request')
  const [first, second] = await prepare()
  if (!first || !second) throw new Error('Missing native previews')
  const { submit } = await check([81], [first], 'fill_missing')
  const file = contextPath(ledger.root, owner, current.grantId) + '.collection'
  const original = await readFile(file, 'utf8')
  const [group] = collectionMembership.parse(JSON.parse(original))
  const card = cards[0]
  if (!card || !group?.versions) throw new Error('Missing original card versions')
  expect(group.versions['81']).toBe(existingCardVersion(card))
  expect((await submit()).value).toMatchObject({
    results: [{ idempotency_key: first.idempotency_key, put_sent: true, outcome: 'accepted' }],
  })
  const records = await ledger.records()
  expect(records).toMatchObject([{ video_storyboard_id: 81, idempotency_key: first.idempotency_key, outcome: 'accepted' }])
  expect(existingCardVersion(card)).toBeDefined()
  expect(existingCardVersion(card)).not.toBe(group.versions['81'])
  const remaining = await check([82], [second], 'fill_missing')
  const other = validateNativeVideoPreview(JSON.parse(await readFile(second.preview_path, 'utf8')))
  const replay = () => taskCollectionMatch(ledger.root, owner, restart(current), paymentTarget(second.preview_path, other),
    new AbortController().signal, cards, false, ledger)
  await expect(replay()).resolves.toMatchObject({ inventory: [[81, 82]] })
  expect(await readFile(file, 'utf8')).toBe(original)
  delete group.versions['81']
  const damaged = JSON.stringify([group])
  await writeFile(file, damaged)
  await expect(replay()).resolves.toBeUndefined()
  expect((await remaining.submit()).isError).toBe(true)
  expect(await readFile(file, 'utf8')).toBe(damaged)
  expect(writes).toEqual([81])
  expect(await ledger.records()).toEqual(records)
})

it('checks exact current membership on a fresh independent order with no earlier project', async () => {
  const { ledger, prior, target, verify, writes, previews, submit } = await operatorSession()
  const { storyboardId, ...withoutCard } = target
  expect(storyboardId).toBe(81)
  for (const changed of [withoutCard, { ...target, storyboardId: 83 }]) {
    await expect(verify(changed)).rejects.toThrow('不能核实前一条范围属于当前剧变项目')
    expect(writes).toEqual([])
    expect(await ledger.records()).toEqual([])
  }
  await expect(verify(target)).resolves.toBeUndefined()
  await expect(readFile(prior)).rejects.toMatchObject({ code: 'ENOENT' })
  const first = await submit()
  expect(first.value, JSON.stringify(first.content)).toMatchObject({ total: 2, results: previews.map(item => ({
    idempotency_key: item.idempotency_key, put_sent: true, outcome: 'accepted' })) })
  const records = await ledger.records()
  expect(records).toMatchObject(previews.map((item, index) => ({ idempotency_key: item.idempotency_key,
    video_storyboard_id: 81 + index, outcome: 'accepted', quoted_amount: '0.50', quote_unit: 'CNY' })))
  expect((await submit()).value).toMatchObject({ results: previews.map(item => ({
    idempotency_key: item.idempotency_key, put_sent: false, outcome: 'accepted' })) })
  expect(writes.toSorted()).toEqual([81, 82])
  expect(await ledger.records()).toEqual(records)
})

it('keeps a fully checked independent order unpaid when the series budget is zero', async () => {
  const { verify, target, writes, ledger, submit } = await operatorSession(false, 0)
  await expect(verify(target)).resolves.toBeUndefined()
  const blocked = await submit()
  expect(blocked.isError).toBe(true)
  expect(blocked.error?.message).toContain('授权上限 0.00 CNY')
  expect(writes).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it('does not treat a lost project file with a surviving episode witness as an unbound prior turn', async () => {
  const { prior, ledger, verify, target, writes, submit } = await operatorSession(true)
  await expect(verify(target)).resolves.toBeUndefined()
  await rename(prior, prior + '.offline')
  expect(await readFile(prior + '.episode', 'utf8')).toBe(JSON.stringify(scriptId))
  await expect(verify(target)).rejects.toThrow('不能核实前一条范围属于当前剧变项目')
  expect((await submit()).isError).toBe(true)
  expect(writes).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it.each(['暂停。', '暂停制作，不再下单。'])('rejects the checked board after a stop before the first write: %s', async (text) => {
  const { say, ledger, writes, submit } = await operatorSession()
  const stopped = await say(text)
  if (text === '暂停。') expect(stopped).toMatchObject({ interrupted: true, grant: null, stoppedOrder: { episodes: [8] } })
  else expect(stopped).toMatchObject({ grant: null, evidence: { missing: ['coordinates'] } })
  expect(stopped.board).toBeUndefined()
  expect((await submit()).isError).toBe(true)
  expect(writes).toEqual([])
  expect(await ledger.records()).toEqual([])
})
