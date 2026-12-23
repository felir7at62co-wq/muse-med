import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as files from 'node:fs/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { GoalId } from '@deepseek-ai/dsh-goal'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { stableSha256, submissionSemantics, validateNativeVideoPreview, videoDurationRange } from '@deepseek-ai/dsh-jubian-api'
import Llm, { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types'
import Tools from '@deepseek-ai/dsh-tools'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { goalLocalReadHandoff } from '../src/goal-local-handoff.ts'
import { goalProgressNote, goalReadObservationSource } from '../src/goal-progress-note.ts'
import { paymentTarget } from '../src/native.ts'
import { actionState, assertNamedVideoProject, captureEpisodeContext, paidVideoIntent, preparedVideoRecorder } from '../src/video-intent.ts'
import { bodyHash } from '../src/write.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

const script = 811029
const title = '行云纸鸢'
const nextCards = [911541, 911512, 911588, 911507, 911503, 911591]
const held = 911401
const waitingEpisode = 811004
const nextEpisode = 811005
const write = (path: string, value: unknown) => writeFile(path, JSON.stringify(value))
const model = { modelId: 'happywan', resolution: '480p', duration: 8, genNum: 1, standardId: 11, genType: 3,
  modelGenerationTypeId: 7, videoStandardId: 91, platformId: 'YU_DIAN', ratio: '9:16', materialList: [],
  prompt: '@[Lead](lead) in an empty corridor', backupModelList: [] }
const selection = { key: `${model.standardId}:${model.resolution}`, revision: 1, modelId: model.modelId, modelName: model.modelId,
  resolution: model.resolution, platformId: model.platformId, standardId: model.standardId, genTypes: [model.genType],
  ratios: [model.ratio], maxDurationSeconds: videoDurationRange(model.modelId)?.maximum ?? null }
type FixtureOptions = {
  localTitle?: unknown
  budget?: number
  ordinaryRange?: string
  acceptedCount?: number
  namedEpisodes?: string
  deferInventory?: boolean
  boardOnly?: boolean
  beforeMount?: (ledger: JubianLedger) => Promise<void>
}

async function fixture(options: FixtureOptions = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'goal-named-project-')))
  const directory = join(root, '纸鸢素材自动化')
  const previews = join(directory, 'video_tasks')
  const config = join(directory, 'project_config.json')
  const rootLedger = join(root, 'ledger')
  await mkdir(previews, { recursive: true })
  await mkdir(rootLedger)
  await write(config, { jubian_script_id: script, project_bible: { title: options.localTitle } })
  const ledger = new JubianLedger({ root: rootLedger, defaultLimitCents: () => options.budget ?? 10000 })
  const asset = { assetId: 'fixture-lead', materialAssetId: 81285, fileName: 'Lead', materialKey: 'lead',
    materialType: 'image', materialUrl: 'https://example.invalid/lead.png', sortOrder: 1 }
  const payload = { id: held, scriptId: script, episodeId: waitingEpisode, episodeCount: 4, storyboardName: 'EP04-P1',
    isGenerate: 1, storyboardMaterialList: [asset], modelConfig: JSON.stringify(model) }
  const key = stableSha256(submissionSemantics(payload))
  const preview = validateNativeVideoPreview({ version: 1, operation: 'prepare_storyboard_native_video', status: 'prepared',
    createdAt: '2025-01-01T00:00:00Z', scriptId: script, storyboardId: held, idempotencyKey: key, estimatedSubmissions: 1,
    assetSummary: { count: 1, orderedAssets: [{ assetId: asset.assetId, materialAssetId: asset.materialAssetId,
      materialKey: asset.materialKey, materialName: asset.fileName, imageUrl: asset.materialUrl }] },
    payload, nextAction: 'submit_video' })
  const previewPath = join(previews, 'fixture-original.json')
  await write(previewPath, preview)
  const target = paymentTarget(previewPath, preview)
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('Fixture forbids external transport') })
  const sid = SessionId('native-named-handoff-fixture')
  await options.beforeMount?.(ledger)

  const mount = async (reopen = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    ], builtins: { prompt: SystemPrompt, tools: Tools } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    const handle = await ctx.sessionProjections.register(paidVideoIntent)
    const agent = reopen ? (await ctx.agents.resume({ resumeSessionId: sid })).agent
      : await ctx.agentLoop.create(sid, { provider: 'unused-fixture', model: 'unused-fixture' }, { cwd: directory })
    return { ctx, handle, agent }
  }
  let host = await mount()
  onTestFinished(async () => {
    try {
      await host.ctx.fiber.dispose()
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      fetch.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })
  const say = (text: string) => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    host.agent.session.append('user/message', message, { surfaceOp: 'append' })
    return message.id
  }
  const scope = () => host.handle.stateOf(host.agent.session)
  const namedEpisodes = options.namedEpisodes ?? '第1到9集'
  const owner = say(options.ordinaryRange
    ?? `剧变项目${script}，按剧本制作《${title}》${namedEpisodes}的视频，用 HappyWan 480p，已提交的不要重复下单。`)
  const afterOwner = host.agent.session.seq
  const source = scope()
  if (options.ordinaryRange === undefined) {
    expect(source).toMatchObject({ grantId: owner, messageId: owner, projectId: script,
      board: { source: owner, mode: 'execute', terms: { project: script, title } } })
  } else {
    expect(source).toMatchObject({ grantId: owner, messageId: owner })
    if (options.boardOnly) expect(source.board?.mode).toBe('execute')
    else expect(actionState(source).grant).toMatchObject({ kind: 'episodes' })
  }
  const contextFile = (round: string, identity: string = sid) =>
    join(rootLedger, 'video-episode-contexts', createHash('sha256').update(JSON.stringify([identity, round])).digest('hex') + '.json')
  const claim = contextFile(owner) + '.named-project'
  captureEpisodeContext(rootLedger, sid, source)
  const recorded = new Set<string>()
  preparedVideoRecorder(host.ctx, host.handle, host.agent, ledger.root, recorded)?.(target)
  expect(recorded.size).toBe(0)
  const pair = (turn: number, name: string, args: object | string, value: object, onCall?: (callId: ToolCallId) => void) => {
    const step = 1
    const callId = ToolCallId(`fixture-${turn}`)
    const argsJson = typeof args === 'string' ? args : JSON.stringify(args)
    host.agent.session.append('turn/start', { turn })
    host.agent.session.append('step/start', { turn, step })
    host.agent.session.append('assistant/message', { turn, step, stream: [], message: createAssistantMessage({
      source: { provider: 'unused-fixture', model: 'unused-fixture' },
      content: [{ type: 'tool-call', id: callId, name, arguments: argsJson }],
    }) }, { surfaceOp: 'append' })
    host.agent.session.append('tool/call', { turn, step, callId, name, arguments: argsJson })
    onCall?.(callId)
    host.agent.session.append('tool/result', { turn, step,
      message: createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] }),
    }, { surfaceOp: 'append' })
    host.agent.session.append('step/end', { turn, step })
    host.agent.session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const goal = (round: number) => host.agent.session.append('user/message', createUserMessage({
    source: { kind: 'goal', goalId: GoalId('goal-named-fixture'), revision: 1, round },
    content: [{ type: 'text', text: 'Synthetic goal checks the pre-existing episode inventory.' }],
  }), { surfaceOp: 'append' })
  pair(1, 'jubian_storyboard', { method: 'submit_video', storyboard_id: held, idempotency_key: key },
    { status: 'waiting_for_voice_reference', put_sent: false, storyboard_id: held, idempotency_key: key, preview_path: previewPath })
  if (!options.deferInventory) {
    goal(1)
    pair(2, 'jubian_catalog', { method: 'episodes', script_id: script },
      { episodes: { total: 9, rows: [{ episode_count: 5, episode_id: nextEpisode }] } })
    goal(2)
    pair(3, 'jubian_storyboard', { method: 'list', script_id: script, episode_ids: [nextEpisode] },
      { script_id: script, complete: true, episodes: [{ episode_id: nextEpisode, total: nextCards.length,
        storyboards: nextCards.map(storyboard_id => ({ storyboard_id, script_id: script, episode_id: nextEpisode })),
      }] })
  }
  for (let offset = 1; offset <= (options.acceptedCount ?? 5); offset++) {
    const acceptedKey = `accepted-fixture-${offset}`
    await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: acceptedKey, scriptId: script,
      requestSha256: createHash('sha256').update(acceptedKey).digest('hex'), videoEpisodeId: waitingEpisode,
      videoStoryboardId: held + offset, quotedAmount: '1.00', quoteUnit: 'CNY' })
    await ledger.settle(acceptedKey, { httpStatus: 200, applicationCode: 0, responseSha256: null, outcome: 'accepted' })
  }
  const current = (events?: readonly SessionEvent[], selected: typeof selection | null = selection) =>
    goalLocalReadHandoff(host.agent, owner, events ?? host.agent.session.snapshotEvents().filter(event => event.seq >= afterOwner),
      scope, ledger, new AbortController().signal, selected ?? undefined)
  const restart = async () => {
    expect(await host.ctx.sessions.flush(host.agent.session)).toBe(true)
    await host.ctx.fiber.dispose()
    host = await mount(true)
  }
  const events = () => host.agent.session.snapshotEvents()
  const observationSource = (observed = events()) => goalReadObservationSource(host.agent, observed, scope())
  const progressNote = () => goalProgressNote(host.agent, owner,
    host.agent.session.snapshotEvents().filter(event => event.seq > afterOwner),
    scope, ledger, new AbortController().signal)
  const switchModel = () => host.agent.session.append('model/selection', { provider: 'unused-fixture', model: 'changed-fixture' })
  const recordPreview = (value: ReturnType<typeof paymentTarget>) => {
    preparedVideoRecorder(host.ctx, host.handle, host.agent, ledger.root, new Set())?.(value)
  }
  const nested = (turn: number, name: string, args: object, result: object) => {
    pair(turn, 'run_code', { code: 'fixture replay of an already recorded nested tool call' }, {}, (parent) => {
      const dispatch = { rootCallId: parent, parentCallId: parent, subCallId: ToolCallId(`${parent}:ptc:1`), name, arguments: args }
      host.agent.session.append('tool/ptc-dispatch-start', dispatch)
      host.agent.session.append('tool/ptc-dispatch', { ...dispatch, isError: false,
        content: [{ type: 'text', text: JSON.stringify(result) }] })
    })
  }
  return { current, scope, config, claim, contextFile, directory, ledger, owner, sid, restart, say, target, key,
    observationSource, pair, preview, previewPath, progressNote, switchModel, nested, events, recordPreview, goal }
}

it('MED-189 keeps the title-matched local path and uses the normal v138 source', async () => {
  const task = await fixture({ localTitle: title })
  expect(paidVideoIntent.stateVersion).toBe(138)
  const accepted = await task.ledger.records()
  expect(accepted).toHaveLength(5)
  const report = await task.current()
  expect(report?.actionable).toBe(true)
  expect(report?.text).toContain('另有 5 张已受理')
  await task.restart()
  const recovered = await task.current()
  expect(recovered?.actionable).toBe(true)
  expect(recovered?.text).toContain('另有 5 张已受理')
  expect(await task.ledger.records()).toEqual(accepted)
})

it('MED-247 keeps the prior named-project and full inventory evidence after a voice note and another process mount', async () => {
  const task = await fixture()
  const before = await task.current()
  expect(before?.actionable).toBe(true)
  expect(before?.text).toContain('完整单集清单有 6 张卡')
  const records = await task.ledger.records()
  task.say('电话声暂时可作为首个对白；从生成的回片里提取首个对白后继续任务。')
  expect(task.observationSource()).toBe(task.owner)
  expect(await task.current()).toEqual(before)
  await task.restart()
  expect(task.observationSource()).toBe(task.owner)
  expect(await task.current()).toEqual(before)
  expect(await task.ledger.records()).toEqual(records)
  task.say('暂停制作，先不要提交。')
  expect(task.observationSource()).toBeUndefined()
  expect(await task.current()).toBeUndefined()
})

it('MED-189 uses the original named-project witness for a free identity read after cold resume', async () => {
  const task = await fixture()
  const before = await task.ledger.records()
  const config = await readFile(task.config, 'utf8')
  expect(JSON.parse(await readFile(task.claim, 'utf8'))).toEqual({ title, scriptId: script, directory: task.directory })
  await task.restart()
  const report = await task.current()
  expect(report, JSON.stringify(report)).toMatchObject({ actionable: true })
  expect(report?.text).toMatch(/先.{0,18}只读.{0,35}剧名/u)
  expect(report?.text).toContain('不表示全剧盘点或允许提交')
  expect(report?.text).toContain('完整单集清单有 6 张卡')
  expect(report?.text).toContain('另有 5 张已受理')
  expect(await task.ledger.records()).toEqual(before)
  expect(await readFile(task.config, 'utf8')).toBe(config)
})

type Fixture = Awaited<ReturnType<typeof fixture>>
const invalidWitnesses: Array<{ label: string; change: (task: Fixture) => Promise<void> }> = [
  { label: 'no witness', change: task => rm(task.claim) },
  { label: 'a different owner event', change: async (task) => {
    await write(task.contextFile('another-user-event') + '.named-project', { title, scriptId: script, directory: task.directory })
    await rm(task.claim)
  } },
  { label: 'a different session', change: async (task) => {
    await write(task.contextFile(task.owner, 'other-session') + '.named-project', { title, scriptId: script, directory: task.directory })
    await rm(task.claim)
  } },
  { label: 'a different title', change: task => write(task.claim, { title: title + '试做', scriptId: script, directory: task.directory }) },
  { label: 'a different ID', change: task => write(task.claim, { title, scriptId: script + 1, directory: task.directory }) },
  { label: 'a different physical root', change: task => write(task.claim, { title, scriptId: script, directory: dirname(task.directory) }) },
  { label: 'a relative root', change: task => write(task.claim, { title, scriptId: script, directory: '.' }) },
  { label: 'a malformed receipt', change: task => writeFile(task.claim, '{') },
  { label: 'a directory instead of a receipt', change: async (task) => {
    await rm(task.claim)
    await mkdir(task.claim)
  } },
  { label: 'a conflicting original project record', change: task => write(task.contextFile(task.owner), String(script + 1)) },
]

it.each(invalidWitnesses)('MED-189 does not suggest moving on with $label', async ({ change }) => {
  const task = await fixture()
  await change(task)
  expect(await task.current()).toMatchObject({ actionable: false })
})

it.each(['别的剧名', ' ', null])('MED-189 never overrides an explicit local title %s with a receipt', async (localTitle) => {
  const task = await fixture()
  await write(task.config, { jubian_script_id: script, project_bible: { title: localTitle } })
  expect(await task.current()).toMatchObject({ actionable: false })
})

it.each(['receipt', 'configuration'])('MED-189 catches a %s change during the local read', async (kind) => {
  const task = await fixture()
  let reads = 0
  const original = task.ledger.records.bind(task.ledger)
  vi.spyOn(task.ledger, 'records').mockImplementation(async () => {
    const items = await original()
    if (++reads === 3) {
      if (kind === 'receipt') await write(task.claim, { title, scriptId: script, directory: dirname(task.directory) })
      else await write(task.config, { jubian_script_id: script, project_bible: { title: '另一个剧名' } })
    }
    return items
  })
  expect(await task.current()).toMatchObject({ actionable: false })
  expect(reads).toBeGreaterThanOrEqual(3)
})

it('MED-189 still requires the same project and active human scope', async () => {
  const task = await fixture()
  await write(task.config, { jubian_script_id: script + 1 })
  expect(await task.current()).toBeUndefined()
  await write(task.config, { jubian_script_id: script, project_bible: {} })
  task.say('暂停所有生成，不用继续。')
  await task.restart()
  expect(await task.current()).toBeUndefined()
})

it('MED-189 does not recover when accepted original orders exhaust the budget', async () => {
  const task = await fixture({ budget: 500 })
  expect(await task.current()).toBeUndefined()
})

it('MED-189 refuses an otherwise matching title claim without the original preview receipt', async () => {
  const task = await fixture()
  const receipt = createHash('sha256').update(JSON.stringify([task.sid, task.owner, script, held, task.key])).digest('hex')
  await rm(join(task.ledger.root, 'video-prepared-receipts', receipt))
  expect(await task.current()).toBeUndefined()
})

it('MED-189 does not reinterpret an unsettled or unknown original as free inventory', async () => {
  const task = await fixture()
  await task.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: task.key, scriptId: script,
    requestSha256: task.key, videoStoryboardId: held, videoEpisodeId: waitingEpisode, quotedAmount: '1.00', quoteUnit: 'CNY' })
  expect(await task.current()).toBeUndefined()
  await task.ledger.settle(task.key, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  expect(await task.current()).toBeUndefined()
})

it('MED-189 leaves a matching remote title mandatory for paid validation', async () => {
  const task = await fixture()
  const readProjectTitle = vi.fn<() => Promise<string | undefined>>().mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce('另一个剧名').mockResolvedValueOnce(title)
  const check = () => assertNamedVideoProject(task.ledger.root, task.sid, task.scope(), { ...task.target, readProjectTitle })
  expect(await task.current()).toMatchObject({ actionable: true })
  expect(readProjectTitle).not.toHaveBeenCalled()
  await expect(check()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(check()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(check()).resolves.toBeUndefined()
  expect(readProjectTitle).toHaveBeenCalledTimes(3)
})

it.each([
  { label: 'another verified episode', sourceEpisode: waitingEpisode, sourceMatches: true, previewEvidence: 'missing', result: 'retained' },
  { label: 'the destination episode', sourceEpisode: nextEpisode, sourceMatches: true, previewEvidence: 'missing', result: 'withheld' },
  { label: 'an unavailable original preview for a legacy order', sourceEpisode: undefined,
    sourceMatches: true, previewEvidence: 'missing', result: 'refresh' },
  { label: 'a matching legacy preview from another episode', sourceEpisode: undefined,
    sourceMatches: true, previewEvidence: 'verified', result: 'retained' },
  { label: 'a legacy preview whose payload hash disagrees', sourceEpisode: undefined,
    sourceMatches: true, previewEvidence: 'modified', result: 'refresh' },
  { label: 'a source receipt whose digest disagrees with the ledger', sourceEpisode: waitingEpisode,
    sourceMatches: false, previewEvidence: 'missing', result: 'withheld' },
])('reconciles existing HD with the next-episode inventory for $label', async (
  { sourceEpisode, sourceMatches, previewEvidence, result },
) => {
  const task = await fixture({ localTitle: title })
  const before = await task.current()
  expect(before?.actionable).toBe(true)
  expect(before?.text).toContain(nextCards.join('、'))
  const upscaleKey = 'f'.repeat(64)
  const sourceTask = 89373
  const originalCard = held + 12
  const previewPath = join(task.directory, 'video_tasks', 'retained-source.json')
  const sourceDigest = 'a'.repeat(64)
  const upscaleDigest = 'b'.repeat(64)
  const payload = { ...task.preview.payload, id: originalCard, storyboardName: 'EP04-P2' }
  const originalKey = stableSha256(submissionSemantics(payload))
  if (previewEvidence !== 'missing') {
    await write(previewPath, validateNativeVideoPreview({
      ...task.preview, storyboardId: originalCard, idempotencyKey: originalKey, payload,
    }))
  }
  await task.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: originalKey, scriptId: script,
    requestSha256: previewEvidence === 'modified' ? bodyHash({ ...payload, episodeId: nextEpisode }) : bodyHash(payload),
    videoStoryboardId: originalCard, videoPreviewPath: previewPath,
    ...(sourceEpisode === undefined ? {} : { videoEpisodeId: sourceEpisode }),
    quotedAmount: '1.00', quoteUnit: 'CNY' })
  await task.ledger.settle(originalKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 0, responseSha256: sourceDigest })
  const receipt = {
    status: 'submitted', outcome: 'accepted', put_sent: true, storyboard_id: originalCard, idempotency_key: originalKey,
    preview_path: previewPath, task_id: String(sourceTask), response_sha256: sourceMatches ? sourceDigest : upscaleDigest,
  }
  if (previewEvidence === 'missing') {
    task.pair(4, 'jubian_storyboard', { method: 'submit_video', storyboard_id: originalCard, idempotency_key: originalKey }, receipt)
  } else {
    task.pair(4, 'jubian_storyboard', { method: 'submit_video_batch', video_previews: [{ idempotency_key: originalKey }] }, {
      results: [receipt],
    })
  }
  task.pair(5, 'jubian_storyboard', { method: 'list', script_id: script, episode_ids: [nextEpisode] }, {
    script_id: script, complete: true, episodes: [{ episode_id: nextEpisode, total: nextCards.length,
      storyboards: nextCards.map(storyboard_id => ({ storyboard_id, script_id: script, episode_id: nextEpisode })),
    }],
  })
  const refreshed = await task.current()
  expect(refreshed?.actionable).toBe(true)
  expect(refreshed?.text).toContain(nextCards.join('、'))
  await task.ledger.begin({ method: 'video_upscale', idempotencyKey: upscaleKey, scriptId: script, requestSha256: upscaleKey,
    upscaleSourceTaskId: sourceTask, quotedAmount: '1.00', quoteUnit: 'CNY' })
  await task.ledger.settle(upscaleKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 0, responseSha256: upscaleDigest })
  task.pair(6, 'jubian_video', { method: 'upscale', script_id: script, task_id: sourceTask, idempotency_key: upscaleKey }, {
    outcome: 'accepted', response_sha256: upscaleDigest, accepted_task_id: 89375,
  })
  const records = await task.ledger.records()
  const report = await task.current()
  if (result === 'retained') {
    expect(report?.actionable).toBe(true)
    expect(report?.text).toContain(nextCards.join('、'))
  } else if (result === 'refresh') {
    expect(report).toEqual({ actionable: false,
      text: '已受理高清保留原单，不重复提交。第5集最新清单仍待核；仅建议免费只读刷新，不沿用旧卡号或数量。' })
  } else {
    expect(report).toBeUndefined()
  }
  await task.restart()
  expect(await task.current()).toEqual(report)
  expect(await task.ledger.records()).toEqual(records)
})

it.each(['missing', 'different key', 'credential-like field'])(
  'fails closed before offering local work when the original single preview has a %s',
  async (condition) => {
    const task = await fixture({ ordinaryRange: '直接生成第1-9集' })
    expect((await task.current())?.actionable).toBe(true)
    expect(await task.progressNote()).toMatch(/第4集.*第5集.*免费/u)
    const records = await task.ledger.records()
    const path = task.previewPath
    if (condition === 'missing') await rm(path)
    else if (condition === 'different key') {
      const payload = { ...task.preview.payload, modelConfig: JSON.stringify({ ...model, prompt: model.prompt + ' at sunset' }) }
      const idempotencyKey = stableSha256(submissionSemantics(payload))
      expect(idempotencyKey).not.toBe(task.key)
      await write(path, validateNativeVideoPreview({ ...task.preview, payload, idempotencyKey }))
    } else await write(path, { ...task.preview, token: 'fixture-field' })
    if (condition === 'different key') {
      await expect(task.current()).rejects.toThrow('Video preview key differs from its fingerprint')
      await expect(task.progressNote()).rejects.toThrow('Video preview key differs from its fingerprint')
    } else {
      await expect(task.current()).rejects.toMatchObject({ code: condition === 'missing' ? 'ENOENT' : 'CONTRACT_CHANGED' })
      await expect(task.progressNote()).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    }
    expect(await task.ledger.records()).toEqual(records)
  },
)

it('does not infer a local handoff model from an object-valued legacy preview', async () => {
  const task = await fixture({ localTitle: title })
  expect((await task.current())?.actionable).toBe(true)
  const records = await task.ledger.records()
  const payload = { ...task.preview.payload, modelConfig: model }
  const idempotencyKey = stableSha256(submissionSemantics(payload))
  const legacy = validateNativeVideoPreview({ ...task.preview, payload, idempotencyKey })
  const path = join(task.directory, 'video_tasks', 'legacy-model.json')
  const target = paymentTarget(path, legacy)
  expect(idempotencyKey).not.toBe(task.key)
  expect(target.model).toBeUndefined()
  await write(path, legacy)
  task.recordPreview(target)
  task.pair(4, 'jubian_storyboard', { method: 'submit_video', storyboard_id: held, idempotency_key: idempotencyKey }, {
    status: 'waiting_for_voice_reference', put_sent: false, storyboard_id: held, idempotency_key: idempotencyKey, preview_path: path,
  })
  rereadNextEpisode(task, 5, 3)
  expect(await task.current()).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})

function rereadNextEpisode(task: Fixture, firstTurn: number, firstRound: number) {
  task.goal(firstRound)
  task.pair(firstTurn, 'jubian_catalog', { method: 'episodes', script_id: script },
    { episodes: { total: 9, rows: [{ episode_count: 5, episode_id: nextEpisode }] } })
  task.goal(firstRound + 1)
  task.pair(firstTurn + 1, 'jubian_storyboard', { method: 'list', script_id: script, episode_ids: [nextEpisode] },
    { script_id: script, complete: true, episodes: [{ episode_id: nextEpisode, total: nextCards.length,
      storyboards: nextCards.map(storyboard_id => ({ storyboard_id, script_id: script, episode_id: nextEpisode })),
    }] })
}

async function journalLegacySource(task: Fixture, card: number, sourceTask: number, archive = 'valid') {
  const raw = { ...task.preview.payload, id: card, storyboardName: 'EP04-P2' }
  const missingAxis = archive === 'no-provider' ? 'episodeId' : archive === 'no-number' ? 'episodeCount' : undefined
  const payload = Object.fromEntries(Object.entries(raw).filter(([name]) => name !== missingAxis))
  const key = stableSha256(submissionSemantics(payload))
  const folder = archive === 'outside' ? task.directory : join(task.directory, 'video_tasks')
  const path = join(folder, `legacy-${card}.json`)
  const preview = validateNativeVideoPreview({ ...task.preview, payload, storyboardId: card, idempotencyKey: key })
  if (archive === 'broken' || archive === 'oversize') {
    await writeFile(path, archive === 'broken' ? '{"payload":' : 'x'.repeat(256 * 1024 + 1))
  } else await write(path, preview)
  const digest = bodyHash({ id: sourceTask })
  await task.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: key, scriptId: script,
    requestSha256: bodyHash(payload), videoStoryboardId: card, videoPreviewPath: path, quotedAmount: '1.00', quoteUnit: 'CNY' })
  await task.ledger.settle(key, { outcome: 'accepted', httpStatus: 200, applicationCode: 0, responseSha256: digest })
  const request = { method: 'submit_video', storyboard_id: card, idempotency_key: key }
  const receipt = { status: 'submitted', outcome: 'accepted', put_sent: true, storyboard_id: card, idempotency_key: key,
    preview_path: path, task_id: String(sourceTask), response_sha256: digest }
  return { request, receipt, sourceTask }
}

async function journalUpscale(task: Fixture, sourceTask: number, turn: number, projectId = script, settle = true) {
  const key = createHash('sha256').update(`upscale-source-${sourceTask}`).digest('hex')
  const digest = bodyHash({ accepted_task_id: sourceTask + 1000 })
  await task.ledger.begin({ method: 'video_upscale', idempotencyKey: key, scriptId: projectId, requestSha256: key,
    upscaleSourceTaskId: sourceTask, quotedAmount: '1.00', quoteUnit: 'CNY' })
  if (settle) await task.ledger.settle(key, { outcome: 'accepted', httpStatus: 200, applicationCode: 0, responseSha256: digest })
  task.pair(turn, 'jubian_video', { method: 'upscale', script_id: projectId, task_id: sourceTask, idempotency_key: key }, {
    outcome: 'accepted', response_sha256: digest, accepted_task_id: sourceTask + 1000,
  })
}

it.each([
  { label: 'eight valid archived previews', count: 8, archive: 'valid', permits: true },
  { label: 'a ninth source preview', count: 9, archive: 'valid', permits: false },
  { label: 'a corrupt source preview', count: 1, archive: 'broken', permits: false },
  { label: 'a source preview outside the project video folder', count: 1, archive: 'outside', permits: false },
  { label: 'an oversized source preview', count: 1, archive: 'oversize', permits: false },
  { label: 'a source preview without the provider episode ID', count: 1, archive: 'no-provider', permits: false },
  { label: 'a source preview without the episode number', count: 1, archive: 'no-number', permits: false },
])('requires fresh free inventory when the local archive cannot prove $label', async ({ count, archive, permits }) => {
  const task = await fixture({ localTitle: title })
  const origins: Array<Awaited<ReturnType<typeof journalLegacySource>>> = []
  for (let index = 0; index < count; index++) {
    const origin = await journalLegacySource(task, held + 30 + index, 88801 + index, archive)
    task.pair(4 + index, 'jubian_storyboard', origin.request, origin.receipt)
    origins.push(origin)
  }
  rereadNextEpisode(task, 4 + count, 3)
  expect((await task.current())?.actionable).toBe(true)
  for (const [index, origin] of origins.entries()) await journalUpscale(task, origin.sourceTask, 6 + count + index)
  const records = await task.ledger.records()
  const note = await task.current()
  expect(note?.actionable).toBe(permits)
  if (permits) expect(note?.text).toContain(nextCards.join('、'))
  else {
    expect(note?.text).toContain('已受理高清保留原单，不重复提交')
    expect(note?.text).not.toContain(nextCards.join('、'))
  }
  expect(await task.ledger.records()).toEqual(records)
})

it.each(['mismatched-key', 'one-key-two-task-ids', 'one-task-id-two-keys', 'foreign-upscale', 'unsettled-upscale', 'unrecorded-upscale'])(
  'declines to carry incomplete HD lineage into the next inventory: %s', async (condition) => {
    const task = await fixture({ localTitle: title })
    const origin = await journalLegacySource(task, held + 30, 88801)
    if (condition === 'mismatched-key') {
      task.pair(4, 'jubian_storyboard', { method: 'submit_video_batch', video_previews: [{ idempotency_key: 'a'.repeat(64) }] },
        { results: [origin.receipt] })
    } else task.pair(4, 'jubian_storyboard', origin.request, origin.receipt)
    if (condition === 'one-key-two-task-ids') {
      task.pair(5, 'jubian_storyboard', origin.request, { ...origin.receipt, task_id: String(origin.sourceTask + 1) })
    } else if (condition === 'one-task-id-two-keys') {
      const second = await journalLegacySource(task, held + 31, origin.sourceTask)
      task.pair(5, 'jubian_storyboard', second.request, second.receipt)
    }
    rereadNextEpisode(task, 6, 3)
    const prior = await task.current()
    expect(prior?.actionable).toBe(true)
    if (condition === 'unrecorded-upscale') {
      task.pair(8, 'jubian_video', { method: 'upscale', script_id: script, task_id: origin.sourceTask, idempotency_key: 'f'.repeat(64) },
        { outcome: 'accepted', response_sha256: bodyHash({ accepted_task_id: 89814 }), accepted_task_id: 89814 })
    } else {
      await journalUpscale(task, origin.sourceTask, 8, condition === 'foreign-upscale' ? script + 1 : script,
        condition !== 'unsettled-upscale')
    }
    const records = await task.ledger.records()
    const note = await task.current()
    expect(note).toEqual(condition === 'foreign-upscale' ? prior : undefined)
    expect(await task.ledger.records()).toEqual(records)
  },
)

it('requires the first whole inventory when the earlier HD order arrives before any catalog read', async () => {
  const task = await fixture({ localTitle: title, deferInventory: true })
  const origin = await journalLegacySource(task, held + 30, 88801)
  task.pair(2, 'jubian_storyboard', origin.request, origin.receipt)
  await journalUpscale(task, origin.sourceTask, 3)
  const records = await task.ledger.records()
  expect(await task.current()).toBeUndefined()
  rereadNextEpisode(task, 4, 1)
  const refreshed = await task.current()
  expect(refreshed?.actionable).toBe(true)
  expect(refreshed?.text).toContain(nextCards.join('、'))
  expect(await task.ledger.records()).toEqual(records)
})

it('requests a free inventory refresh if a legacy preview disappears between validation and reading', async () => {
  const task = await fixture({ localTitle: title })
  const origin = await journalLegacySource(task, held + 30, 88801)
  task.pair(4, 'jubian_storyboard', origin.request, origin.receipt)
  rereadNextEpisode(task, 5, 3)
  await journalUpscale(task, origin.sourceTask, 7)
  expect((await task.current())?.actionable).toBe(true)
  const records = await task.ledger.records()
  const stat = files.lstat
  let checks = 0
  const race = vi.spyOn(files, 'lstat').mockImplementation(async (...args: Parameters<typeof stat>) => {
    if (args[0] === origin.receipt.preview_path && ++checks === 2) await rm(origin.receipt.preview_path)
    return stat(...args)
  })
  onTestFinished(() => { race.mockRestore() })
  const note = await task.current()
  expect(note).toEqual({ actionable: false,
    text: '已受理高清保留原单，不重复提交。第5集最新清单仍待核；仅建议免费只读刷新，不沿用旧卡号或数量。' })
  expect(checks).toBe(2)
  expect(await task.ledger.records()).toEqual(records)
})

it('withdraws local handoff when the operator stops during the final on-disk witness read', async () => {
  const task = await fixture()
  expect((await task.current())?.actionable).toBe(true)
  const records = await task.ledger.records()
  const open = files.open
  let witnessedReads = 0
  const intercept = vi.spyOn(files, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    if (args[0] === task.claim && ++witnessedReads === 2) task.say('暂停制作，先不要提交。')
    return handle
  })
  onTestFinished(() => { intercept.mockRestore() })
  expect(await task.current()).toBeUndefined()
  expect(witnessedReads).toBe(2)
  expect(await task.ledger.records()).toEqual(records)
})

async function replacementReceipt(task: Fixture, variant: { projectId: number; card: number; fileMatches: boolean; accepted: boolean }) {
  const payload = { ...task.preview.payload, modelConfig: JSON.stringify({ ...model, prompt: model.prompt + ' at sunset' }) }
  const replacementKey = stableSha256(submissionSemantics(payload))
  const path = join(task.directory, 'video_tasks', 'prepared-replacement.json')
  const replacement = validateNativeVideoPreview({ ...task.preview, payload, idempotencyKey: replacementKey })
  await write(path, replacement)
  task.recordPreview(paymentTarget(path, replacement))
  task.pair(4, 'jubian_storyboard', { method: 'prepare_video', storyboard_id: held }, {
    storyboardId: held, idempotencyKey: replacementKey, preview_path: path,
  })
  await task.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: replacementKey, scriptId: variant.projectId,
    requestSha256: bodyHash(payload), videoStoryboardId: variant.card, videoEpisodeId: waitingEpisode,
    videoPreviewPath: variant.fileMatches ? path : task.previewPath, quotedAmount: '1.00', quoteUnit: 'CNY' })
  await task.ledger.settle(replacementKey, {
    outcome: variant.accepted ? 'accepted' : 'unknown', httpStatus: variant.accepted ? 200 : null,
    applicationCode: variant.accepted ? 0 : null, responseSha256: null,
  })
  task.pair(5, 'jubian_storyboard', { method: 'submit_video', storyboard_id: held, idempotency_key: replacementKey }, {
    status: 'submitted', outcome: 'accepted', put_sent: true, task_id: '14701', storyboard_id: held,
    idempotency_key: replacementKey, preview_path: path,
  })
}

it.each([
  { label: 'the same order in the ledger', projectId: script, card: held, fileMatches: true, accepted: true, permitted: true },
  { label: 'an order in another project', projectId: script + 1, card: held, fileMatches: true, accepted: true, permitted: false },
  { label: 'an order for another card', projectId: script, card: held + 1, fileMatches: true, accepted: true, permitted: false },
  { label: 'an order for the old preview', projectId: script, card: held, fileMatches: false, accepted: true, permitted: false },
  { label: 'an unsettled replacement in the ledger', projectId: script, card: held, fileMatches: true, accepted: false, permitted: false },
])('uses the next held card only after reconciling the earlier one with $label', async (variant) => {
  const task = await fixture({ localTitle: title })
  await replacementReceipt(task, variant)
  const card = held + 19
  const payload = { ...task.preview.payload, id: card, storyboardName: 'EP04-P3' }
  const key = stableSha256(submissionSemantics(payload))
  const path = join(task.directory, 'video_tasks', 'another-held-card.json')
  const preview = validateNativeVideoPreview({ ...task.preview, payload, storyboardId: card, idempotencyKey: key })
  await write(path, preview)
  task.recordPreview(paymentTarget(path, preview))
  task.pair(6, 'jubian_storyboard', { method: 'submit_video', storyboard_id: card, idempotency_key: key }, {
    status: 'waiting_for_voice_reference', put_sent: false, storyboard_id: card, idempotency_key: key, preview_path: path,
  })
  rereadNextEpisode(task, 7, 3)
  const records = await task.ledger.records()
  const report = await task.current()
  if (variant.permitted) {
    expect(report?.actionable).toBe(true)
    expect(report?.text).toContain(`原卡 ${card} 等声线`)
    expect(report?.text).not.toContain(`原卡 ${held} 等声线`)
  } else expect(report).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})

it('stops reporting the voice hold when its exact replacement settles', async () => {
  const task = await fixture({ ordinaryRange: '第1到34集按剧本做成视频，全部转高清。' })
  expect(await task.progressNote()).toMatch(/第4集.*第5集.*免费/u)
  await replacementReceipt(task, { projectId: script, card: held, fileMatches: true, accepted: true })
  const records = await task.ledger.records()
  expect(await task.progressNote()).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})

it('requires the actual initiating message even when current projected ownership still matches', async () => {
  const task = await fixture()
  expect(task.observationSource()).toBe(task.owner)
  const withoutOwner = task.events().filter(event => event.type !== 'user/message' || event.data.id !== task.owner)
  expect(task.observationSource(withoutOwner)).toBeUndefined()
  expect(task.observationSource()).toBe(task.owner)
})

it.each([
  { request: '第5到34集按剧本做成视频，全部转高清。', next: null },
  { request: '第4集和第6集按剧本做成视频，全部转高清。', next: 6 },
])('filters the held and next episodes through the actual operator range: $request', async ({ request, next }) => {
  const task = await fixture({ ordinaryRange: request })
  const records = await task.ledger.records()
  const note = await task.progressNote()
  if (next === null) expect(note).toBeUndefined()
  else {
    expect(note).toContain('第4集有一张原卡等待声线')
    expect(note).toContain(`第${next}集在当前范围内`)
    expect(note).not.toContain('第5集在当前范围内')
  }
  expect(await task.ledger.records()).toEqual(records)
})

it.each([
  { carrier: 'native', method: 'preview', scriptId: script, keep: true },
  { carrier: 'native', method: 'apply', scriptId: script, keep: false },
  { carrier: 'native', method: 'apply', scriptId: script + 1, keep: true },
  { carrier: 'native', method: null, scriptId: script, keep: false },
  { carrier: 'PTC', method: 'preview', scriptId: script, keep: true },
  { carrier: 'PTC', method: 'apply', scriptId: script, keep: false },
])('revalidates held media after $carrier model setting operation $method on $scriptId', async ({ carrier, method, scriptId, keep }) => {
  const task = await fixture({ localTitle: title })
  const prior = await task.current()
  expect(prior?.actionable).toBe(true)
  const plan = { method, script_id: scriptId, project_dir: task.directory,
    ...(method === 'preview' ? { scope: 'storyboards', storyboard_ids: [held], resolution: '480p' }
      : { idempotency_key: 'd'.repeat(64), preview_path: join(task.directory, 'model-plan.json') }),
  }
  const result = { status: method === 'preview' ? 'preview' : 'reconcile_required' }
  if (carrier === 'PTC') task.nested(4, 'jubian_model', plan, result)
  else task.pair(4, 'jubian_model', method ? plan : '{"method":', result)
  const records = await task.ledger.records()
  expect(await task.current()).toEqual(keep ? prior : undefined)
  expect(await task.ledger.records()).toEqual(records)
})

async function recordSettings(ledger: JubianLedger, target?: number, accepted = true) {
  const plan = 'd'.repeat(64)
  const idempotencyKey = target === undefined ? plan : `${plan}:${target}`
  await ledger.begin({ method: 'storyboard_model_settings', idempotencyKey, requestSha256: `sha256:${idempotencyKey}`,
    ...(accepted ? { scriptId: script } : {}),
  })
  if (accepted) {
    await ledger.settle(idempotencyKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 0, responseSha256: null })
  }
}

it.each([
  { label: 'an affected card', target: held, keep: false },
  { label: 'an unrelated card', target: held + 20, keep: true },
  { label: 'unattributed settings for the project', target: undefined, keep: false },
])('checks current settings receipts for $label before handing off', async ({ target, keep }) => {
  const task = await fixture({ localTitle: title })
  const prior = await task.current()
  expect(prior?.actionable).toBe(true)
  await recordSettings(task.ledger, target)
  const records = await task.ledger.records()
  expect(await task.current()).toEqual(keep ? prior : undefined)
  expect(await task.ledger.records()).toEqual(records)
})

it.each([true, false])('reads an older settings record as a historical marker only when appropriate: accepted=%s', async (accepted) => {
  const task = await fixture({ localTitle: title, beforeMount: ledger => recordSettings(ledger, accepted ? held : undefined, accepted) })
  const records = await task.ledger.records()
  const report = await task.current()
  expect(report?.actionable).toBe(true)
  if (accepted) expect(report?.text).not.toContain('旧设置批次记账')
  else expect(report?.text).toContain('旧设置批次记账不是付款或现状凭据')
  expect(report?.text).toContain('未核下集预览、报价和付费权限')
  expect(await task.ledger.records()).toEqual(records)
})

it.each([
  { label: 'an accepted order which claims the reserved preview under another key', identical: true },
  { label: 'an accepted order with its own unrelated preview', identical: false },
])('checks $label before offering work from the next inventory', async ({ identical }) => {
  const task = await fixture({ localTitle: title })
  const prior = await task.current()
  expect(prior?.actionable).toBe(true)
  const key = 'e'.repeat(64)
  await task.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: key, scriptId: script, requestSha256: key,
    videoStoryboardId: held + 28, videoEpisodeId: nextEpisode + 1, quotedAmount: '1.00', quoteUnit: 'CNY',
    videoPreviewPath: identical ? task.previewPath : join(task.directory, 'video_tasks', 'unrelated-preview.json') })
  await task.ledger.settle(key, { outcome: 'accepted', httpStatus: 200, applicationCode: 0, responseSha256: null })
  const records = await task.ledger.records()
  expect(await task.current()).toEqual(identical ? undefined : prior)
  expect(await task.ledger.records()).toEqual(records)
})

it.each(['configuration', 'ledger'])('discards a formerly valid handoff when the %s changes during the read', async (field) => {
  const task = await fixture({ localTitle: title })
  expect((await task.current())?.actionable).toBe(true)
  const records = await task.ledger.records()
  let reads = 0
  const read = task.ledger.records.bind(task.ledger)
  const spy = vi.spyOn(task.ledger, 'records').mockImplementation(async () => {
    reads++
    if (field === 'configuration' && reads === 1) {
      await write(task.config, { jubian_script_id: script, project_bible: { title: title + '新版' } })
    }
    if (field === 'ledger' && reads === 3) await recordSettings(task.ledger, held + 20)
    return read()
  })
  onTestFinished(() => { spy.mockRestore() })
  expect(await task.current()).toBeUndefined()
  expect(reads).toBeGreaterThanOrEqual(field === 'configuration' ? 1 : 3)
  const after = await read()
  if (field === 'configuration') expect(after).toEqual(records)
  else {
    expect(after.slice(0, records.length)).toEqual(records)
    expect(after.slice(records.length)).toHaveLength(1)
    expect(after[records.length]?.method).toBe('storyboard_model_settings')
  }
})

it.each([
  { request: '直接生成第1-9集', first: 1, last: 9, pack: null, permitted: true },
  { request: '直接生成第4集整集', first: 4, last: 4, pack: null, permitted: false },
  { request: '直接生成第4集P1', first: 4, last: 4, pack: 1, permitted: false },
  { request: '直接生成第4-5集', first: 4, last: 5, pack: null, permitted: true },
  { request: '直接生成第5-9集', first: 5, last: 9, pack: null, permitted: false },
  { request: '直接生成第1-502集', first: 1, last: 502, pack: null, permitted: false },
])('holds the local recovery to the real legacy range: $request', async ({ request, first, last, pack, permitted }) => {
  const task = await fixture({ ordinaryRange: request })
  expect(task.scope().grant).toMatchObject({ kind: 'episodes', first, last, pack })
  const records = await task.ledger.records()
  const report = await task.current()
  if (permitted) {
    expect(report?.actionable).toBe(true)
    expect(report?.text).toContain(nextCards.join('、'))
    expect(report?.text).toContain('可先免费核对这些分镜、原单及依赖')
    expect(task.scope().grant).not.toHaveProperty('only')
    expect(await task.progressNote()).toMatch(/第4集.*第5集.*免费/u)
  } else expect(report).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})

it('reports the verified card detail without claiming any settled original order', async () => {
  const task = await fixture({ localTitle: title, acceptedCount: 0 })
  const card = nextCards[1]
  task.pair(4, 'jubian_storyboard', { method: 'get', storyboard_id: card }, {
    storyboard: { script_id: script, storyboard_id: card, snapshot: { episodeId: nextEpisode } },
  })
  const report = await task.current()
  expect(report?.actionable).toBe(true)
  expect(report?.text).toContain(`其中 ${card} 的详情已按项目和分集核对`)
  expect(report?.text).not.toContain('张已受理原卡')
  expect(await task.ledger.records()).toEqual([])
})

it('does not fill the gap in a named production request for two separate episodes', async () => {
  const task = await fixture({ localTitle: title, namedEpisodes: '第4集和第6集' })
  const selected = task.scope().board?.objects.points.flatMap(point => point.values)
  expect(selected).toEqual([4, 6])
  const records = await task.ledger.records()
  expect(await task.current()).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})

it('does not offer the next episode from a recovered scope with a skipped episode', async () => {
  const task = await fixture({ ordinaryRange: '第4集和第6集按剧本做成视频，全部转高清。' })
  expect(actionState(task.scope()).grant).toMatchObject({ kind: 'episodes', only: [4, 6] })
  expect(await task.current()).toBeUndefined()
  expect(await task.progressNote()).toContain('第6集在当前范围内')
})

it('preserves a separate episode exclusion when deciding whether to hand off local production', async () => {
  const task = await fixture({ ordinaryRange: '先生成第4到5集的视频。第6集不归我，别碰。', boardOnly: true })
  expect(task.scope().excluded).toEqual([6])
  const records = await task.ledger.records()
  expect(await task.current()).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})

it('withdraws the free progress hint if the project bound to the original request changes on disk', async () => {
  const task = await fixture({ ordinaryRange: `剧变项目${script}，第1到34集按剧本做成视频，全部转高清。` })
  expect(task.scope().projectId).toBe(script)
  expect(await task.progressNote()).toMatch(/第4集.*第5集.*免费/u)
  const records = await task.ledger.records()
  await write(task.config, { jubian_script_id: script + 1 })
  expect(await task.progressNote()).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})

it.each([
  { label: 'a relative reference', kind: 'relative' },
  { label: 'a reference outside video_tasks', kind: 'outside' },
  { label: 'a directory instead of the preview', kind: 'directory' },
  { label: 'an oversized preview', kind: 'oversize' },
  { label: 'the entire preview folder pointing elsewhere', kind: 'redirect' },
])('refuses local handoff with $label', async ({ kind }) => {
  const task = await fixture({ localTitle: title })
  expect((await task.current())?.actionable).toBe(true)
  const path = task.previewPath
  if (kind === 'relative' || kind === 'outside') {
    const previewPath = kind === 'relative' ? 'foreign.json' : join(task.directory, 'foreign.json')
    task.pair(4, 'jubian_storyboard', { method: 'submit_video', storyboard_id: held, idempotency_key: task.key }, {
      status: 'waiting_for_voice_reference', put_sent: false, storyboard_id: held, idempotency_key: task.key, preview_path: previewPath,
    })
  } else if (kind === 'directory') {
    await rm(path)
    await mkdir(path)
  } else if (kind === 'oversize') {
    await writeFile(path, 'x'.repeat(256 * 1024 + 1))
  } else {
    const folder = join(task.directory, 'video_tasks')
    const moved = join(task.directory, 'old-video-tasks')
    await rename(folder, moved)
    await symlink(moved, folder, 'junction')
  }
  const records = await task.ledger.records()
  expect(await task.current()).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})

it.each([
  { label: 'registered standard', change: { standardId: selection.standardId + 1 } },
  { label: 'model identity', change: { modelId: 'another-fixture-model' } },
  { label: 'provider', change: { platformId: 'another-fixture-provider' } },
  { label: 'resolution', change: { resolution: '720p' } },
])('free handoff requires the held preview to match the current $label', async ({ change }) => {
  const task = await fixture({ localTitle: title })
  expect((await task.current())?.actionable).toBe(true)
  const records = await task.ledger.records()
  expect(await task.current(undefined, { ...selection, ...change })).toBeUndefined()
  const direct = await task.current(undefined, null)
  expect(direct?.actionable).toBe(true)
  expect(direct?.text).not.toContain('这张原卡仍须重新核对声线绑定。')
  expect(await task.ledger.records()).toEqual(records)
})

it.each([
  { label: 'a remaining episode in the original range', last: 34, budget: 10000, canReadNext: true },
  { label: 'the hold on the last authorized episode', last: 4, budget: 10000, canReadNext: false },
  { label: 'a fully spent budget', last: 34, budget: 500, canReadNext: false },
])('only reports free next work for $label and never changes the ledger', async ({ last, budget, canReadNext }) => {
  const task = await fixture({ ordinaryRange: `第1到${last}集按剧本做成视频，全部转高清。`, budget })
  const records = await task.ledger.records()
  const note = await task.progressNote()
  if (canReadNext) {
    expect(note).toMatch(/第4集.*第5集.*免费/u)
    expect(note).toContain('可付费状态仍待核')
    task.switchModel()
    expect(task.observationSource()).toBeUndefined()
    expect(await task.progressNote()).toBeUndefined()
  } else expect(note).toBeUndefined()
  expect(await task.ledger.records()).toEqual(records)
})
