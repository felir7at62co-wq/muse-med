import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
import Tools from '@deepseek-ai/dsh-tools'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { goalLocalReadHandoff } from '../src/goal-local-handoff.ts'
import { goalReadObservationSource } from '../src/goal-progress-note.ts'
import { paymentTarget } from '../src/native.ts'
import { assertNamedVideoProject, captureEpisodeContext, paidVideoIntent, preparedVideoRecorder } from '../src/video-intent.ts'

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
type FixtureOptions = { localTitle?: unknown; budget?: number }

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
  const owner = say(`剧变项目${script}，按剧本制作《${title}》第1到9集的视频，用 HappyWan 480p，已提交的不要重复下单。`)
  const afterOwner = host.agent.session.seq
  const source = scope()
  expect(source).toMatchObject({ grantId: owner, messageId: owner, projectId: script,
    board: { source: owner, mode: 'execute', terms: { project: script, title } } })
  const contextFile = (round: string, identity: string = sid) =>
    join(rootLedger, 'video-episode-contexts', createHash('sha256').update(JSON.stringify([identity, round])).digest('hex') + '.json')
  const claim = contextFile(owner) + '.named-project'
  captureEpisodeContext(rootLedger, sid, source)
  const recorded = new Set<string>()
  preparedVideoRecorder(host.ctx, host.handle, host.agent, ledger.root, recorded)?.(target)
  expect(recorded.size).toBe(0)
  const pair = (turn: number, name: string, args: object, value: object) => {
    const step = 1
    const callId = ToolCallId(`fixture-${turn}`)
    const argsJson = JSON.stringify(args)
    host.agent.session.append('turn/start', { turn })
    host.agent.session.append('step/start', { turn, step })
    host.agent.session.append('assistant/message', { turn, step, stream: [], message: createAssistantMessage({
      source: { provider: 'unused-fixture', model: 'unused-fixture' },
      content: [{ type: 'tool-call', id: callId, name, arguments: argsJson }],
    }) }, { surfaceOp: 'append' })
    host.agent.session.append('tool/call', { turn, step, callId, name, arguments: argsJson })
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
  goal(1)
  pair(2, 'jubian_catalog', { method: 'episodes', script_id: script },
    { episodes: { total: 9, rows: [{ episode_count: 5, episode_id: nextEpisode }] } })
  goal(2)
  pair(3, 'jubian_storyboard', { method: 'list', script_id: script, episode_ids: [nextEpisode] },
    { script_id: script, complete: true, episodes: [{ episode_id: nextEpisode, total: nextCards.length,
      storyboards: nextCards.map(storyboard_id => ({ storyboard_id, script_id: script, episode_id: nextEpisode })),
    }] })
  for (let offset = 1; offset <= 5; offset++) {
    const acceptedKey = `accepted-fixture-${offset}`
    await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: acceptedKey, scriptId: script,
      requestSha256: createHash('sha256').update(acceptedKey).digest('hex'), videoEpisodeId: waitingEpisode,
      videoStoryboardId: held + offset, quotedAmount: '1.00', quoteUnit: 'CNY' })
    await ledger.settle(acceptedKey, { httpStatus: 200, applicationCode: 0, responseSha256: null, outcome: 'accepted' })
  }
  const current = (events?: readonly SessionEvent[]) => goalLocalReadHandoff(host.agent, owner,
    events ?? host.agent.session.snapshotEvents().filter(event => event.seq >= afterOwner),
    scope, ledger, new AbortController().signal, selection)
  const restart = async () => {
    expect(await host.ctx.sessions.flush(host.agent.session)).toBe(true)
    await host.ctx.fiber.dispose()
    host = await mount(true)
  }
  const observationSource = () => goalReadObservationSource(host.agent, host.agent.session.snapshotEvents(), scope())
  return { current, scope, config, claim, contextFile, directory, ledger, owner, sid, restart, say, target, key, observationSource }
}

it('MED-189 keeps the title-matched local path and uses the normal v137 source', async () => {
  const task = await fixture({ localTitle: title })
  expect(paidVideoIntent.stateVersion).toBe(137)
  const report = await task.current()
  expect(report?.actionable).toBe(true)
  expect(report?.text).toContain('另有 5 张已受理')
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
