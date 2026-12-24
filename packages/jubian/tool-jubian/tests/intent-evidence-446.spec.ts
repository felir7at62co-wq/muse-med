import { createHash } from 'node:crypto'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { buildNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { resolveBoard, type BoardMatch } from '../src/board-intent.ts'
import type { CoordinatedVideoFence } from '../src/coordinated-video-control.ts'
import { paymentTarget } from '../src/native.ts'
import { actionState, assertNamedVideoProject, assertPaidVideoIntent, canOfferPreview, captureEpisodeContext, contextPath,
  hasCurrentPreview, hasPreviewGroup, NamedVideoProjectUnverified, paidVideoIntent, preparedVideoRecorder, recordActionTurn,
  recordVideoInstruction, type VideoPaymentTarget } from '../src/video-intent.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

type Intent = ReturnType<typeof paidVideoIntent.apply>
const scriptId = 92
const model = { modelId: 'happywan', platformId: 'YU_DIAN', standardId: 11, genType: 3, modelGenerationTypeId: 7,
  videoStandardId: 91, duration: 8, genNum: 1, ratio: '9:16', resolution: '480p',
  prompt: '@[Lead](lead) enters the room', materialList: [], backupModelList: [] }

async function workspace() {
  const root = await files.realpath(await files.mkdtemp(join(tmpdir(), 'jubian-intent-')))
  const projectDir = join(root, 'project')
  const folder = join(projectDir, 'video_tasks')
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await files.rm(root, { recursive: true, force: true })
  })
  await files.mkdir(folder, { recursive: true })
  const config = join(projectDir, 'project_config.json')
  await files.writeFile(config, JSON.stringify({ jubian_script_id: scriptId }))
  const id = SessionId('video-evidence')
  const session = Session.create(id, [], { ...Session.create(id).header, cwd: projectDir })
  const actor: Agent = { id, session, ctx, options: {}, status: 'idle', get model(): never { throw new Error('No model needed') },
    inbox: { nextStep: [], nextTurn: [], clear: vi.fn(), append: vi.fn(), prepend: vi.fn(),
      replace: vi.fn(), remove: vi.fn(), splice: vi.fn() },
    send: vi.fn(), followup: vi.fn(), steer: vi.fn(), inject: vi.fn(), cancel: vi.fn(),
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal) }
  const initial = paidVideoIntent.init(session.header, SessionLogOffset(0))
  let sequence = 0
  const request = (text: string, previous: Intent = initial) => paidVideoIntent.apply(previous, {
    type: 'user/message', seq: SessionSeq(++sequence), time: sequence, surfaceOp: 'append',
    data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
  })
  const freeze = async (card: number, episode: number, title: string, withEpisode = true) => {
    const url = 'https://example.invalid/lead.png'
    const preview = buildNativeVideoPreview({ createdAt: '2026-10-11T00:00:00Z',
      storyboard: { id: card, scriptId, episodeId: 70 + episode, ...(withEpisode ? { episodeCount: episode } : {}),
        storyboardName: title, modelConfig: JSON.stringify(model), storyboardMaterialList: [
          { assetId: 'lead-id', materialAssetId: 20, fileName: 'Lead', materialKey: 'lead',
            materialType: 'image', materialUrl: url, sortOrder: 1 }] },
      assets: [{ id: 20, scriptId, assetUrl: url, hsAssetId: 'lead-id', hsAssetStatus: 'Active',
        isUsed: 1, official: true, asset_status: 'confirmed' }],
      models: [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
        videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }] })
    const key = preview.idempotencyKey
    const path = join(folder, 'storyboard-' + String(card) + '-' + key.slice(0, 12) + '.storyboard-native.prepared.json')
    await files.writeFile(path, JSON.stringify(preview))
    return { path, key, preview, target: paymentTarget(path, preview), row: preview.payload }
  }
  const first = await freeze(201, 8, 'EP08-P1')
  expect(first.target).toMatchObject({ scriptId, storyboardId: 201, episode: 8, pack: 1, key: first.key, projectDir })
  return { root, folder, projectDir, config, ledger, ctx, actor, initial, request, freeze, first }
}

async function preparation(options: { legacy?: boolean; extra?: boolean; unnumbered?: boolean; noEpisode?: boolean } = {}) {
  const task = await workspace()
  const { actor, ctx, first, freeze, ledger, projectDir, request } = task
  const state = request('请先准备预览，不要提交。')
  const round = state.messageId!
  const warnings = new Set<string>()
  const record = preparedVideoRecorder(ctx, { stateOf: () => state }, actor, ledger.root, warnings)!
  const other = await freeze(202, 9, options.unnumbered ? 'EP09-G1' : 'EP09-P2', !options.noEpisode)
  record(first.target)
  if (options.extra) record(other.target)
  expect(warnings.size).toBe(0)
  expect(await hasCurrentPreview(ledger.root, actor.id, first.target, round)).toBe(true)
  const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify([actor.id, ...parts])).digest('hex')
  const receipts = join(ledger.root, 'video-prepared-receipts')
  const group = join(receipts, digest(round))
  const member = (card: typeof first) => join(group, digest(round, scriptId, card.preview.storyboardId, card.key))
  const pointer = (card: typeof first) => join(receipts, digest(scriptId, card.preview.storyboardId))
  if (options.legacy) {
    await files.rm(group + '.window')
    await files.rm(group + '.seal')
    for (const card of options.extra ? [first, other] : [first]) {
      await files.rm(pointer(card) + '.cursor')
      await files.writeFile(member(card), '')
    }
  }
  const match: BoardMatch = {
    owner: actor.id, inventory: [[201]], receiptCards: [201], receiptEpisodes: [8],
    boundary: { source: request('请直接提交生成视频', state).messageId!, project: scriptId, priorRound: round,
      missing: false, slices: [{ episode: 8, unit: 'episode', include: [], exclude: [] }] },
  }
  const current = vi.fn(async (target: VideoPaymentTarget) => hasCurrentPreview(ledger.root, actor.id, target, round))
  const verify = (claims: BoardMatch, rows: Record<string, unknown>[] = [first.row, other.row]) =>
    hasPreviewGroup(ledger.root, claims, projectDir, { rows, current })
  const check = async (allowed: boolean, claims = match, rows?: Record<string, unknown>[]) => {
    expect(await verify(claims, rows)).toBe(allowed)
    expect(current).toHaveBeenCalledTimes(allowed ? 1 : 0)
    if (allowed) expect(current).toHaveBeenCalledWith(expect.objectContaining({ scriptId, storyboardId: 201, key: first.key }))
    expect(await ledger.records()).toEqual([])
  }
  return { ...task, other, group, receipts, member, pointer, match, check, verify, current }
}

it.each(['original', 'directory', 'swapped', 'new-key', 'truncated', 'missing'] as const)(
  'MED-446 reads the exact presented native original: %s', async (fault) => {
    const { first, other, match, check, freeze } = await preparation()
    if (fault === 'directory' || fault === 'missing') await files.rm(first.path)
    if (fault === 'directory') await files.mkdir(first.path)
    if (fault === 'swapped') await files.copyFile(other.path, first.path)
    if (fault === 'new-key') {
      const changed = await freeze(201, 8, 'EP08-P2')
      expect(changed.key).not.toBe(first.key)
      await files.copyFile(changed.path, first.path)
    }
    if (fault === 'truncated') await files.writeFile(first.path, '{')
    await check(fault === 'original', { ...match, reviewPaths: [first.path] })
  })

it.each(['original', 'wrong-folder', 'directory', 'wrong-name', 'truncated', 'wrong-episode',
  'wrong-id', 'wrong-title', 'lost-receipt'] as const)(
  'MED-446 validates the displayed other episode without adding it to payment: %s', async (fault) => {
    const { group, receipts, other, member, root, match, check } = await preparation({ extra: true })
    let path = other.path
    if (fault === 'wrong-folder') {
      path = join(root, basename(other.path))
      await files.copyFile(other.path, path)
    } else if (fault === 'directory') {
      await files.rm(path)
      await files.mkdir(path)
    } else if (fault === 'wrong-name') {
      path = other.path.replace(other.key.slice(0, 12), 'expired')
      await files.rename(other.path, path)
    } else if (fault === 'truncated') await files.writeFile(path, '{')
    else if (fault === 'lost-receipt') await files.rm(join(receipts, basename(member(other))))
    expect(await files.readdir(group)).toHaveLength(2)
    await check(fault === 'original', { ...match, reviewPaths: [path], otherEpisodesOnly: true,
      otherReviews: [{ id: 202, episodeId: fault === 'wrong-id' ? 78 : 79, episodeCount: fault === 'wrong-episode' ? 10 : 9,
        title: fault === 'wrong-title' ? 'EP09-P1' : 'EP09-P2' }] })
  })

it.each(['original', 'no-price-link', 'not-a-folder', 'missing-pointer'] as const)(
  'MED-446 requires the original key even for a legacy quote without a group directory: %s', async (fault) => {
    const { first, pointer, group, match, check } = await preparation({ legacy: true })
    const priceLink = { turn: 1, completed: true as const, pending: [], total: 200,
      cards: [{ scriptId, storyboardId: 201, idempotencyKey: first.key, video_estimate: { ...model,
        unit: '元/分钟', price: 15, base: 15, cents: 200, currency: 'CNY' as const, seconds: model.duration, episode: 8 } }] }
    await files.rm(group, { recursive: true })
    if (fault === 'not-a-folder') await files.writeFile(group, 'damaged')
    if (fault === 'missing-pointer') await files.rm(pointer(first))
    await check(fault === 'original', fault === 'no-price-link' ? match : { ...match, priceLink })
  })

it.each(['missing', 'directory', 'malformed', 'another-card', 'another-project', 'another-folder',
  'unreadable', 'missing-row'] as const)(
  'MED-446 rejects unavailable legacy membership: %s', async (fault) => {
    const { first, other, member, projectDir, root, check, match } = await preparation({ legacy: true })
    const path = member(first)
    if (fault === 'missing' || fault === 'directory') await files.rm(path)
    if (fault === 'directory') await files.mkdir(path)
    if (fault === 'malformed') await files.writeFile(path, '{')
    if (fault.startsWith('another-')) {
      const card = fault === 'another-card' ? other : first
      await files.writeFile(path, JSON.stringify({ directory: fault === 'another-folder' ? root : projectDir,
        project: fault === 'another-project' ? scriptId + 1 : scriptId, card: card.preview.storyboardId,
        key: card.key, episode: card.target.episode, pack: card.target.pack }))
    }
    if (fault === 'unreadable') {
      const read = files.readFile
      const failure = Object.assign(new Error('Member read failed'), { code: 'EIO' })
      const spy = vi.spyOn(files, 'readFile').mockImplementation(async (...args) => {
        if (args[0] === path) throw failure
        return read(...args)
      })
      onTestFinished(() => { spy.mockRestore() })
    }
    await check(false, match, fault === 'missing-row' ? [other.row] : [first.row])
  })

it.each(['numbered', 'group', 'no-episode', 'no-coordinates'] as const)(
  'MED-446 reconstructs an empty legacy member only from its own inventory: %s', async (shape) => {
    const { first, other, check, match } = await preparation({ legacy: true, extra: true, unnumbered: shape === 'group' })
    const missing = shape === 'no-episode' || shape === 'no-coordinates'
    const row = missing ? { id: other.preview.storyboardId } : other.row
    await check(!missing, match, [shape === 'no-coordinates' ? { id: first.preview.storyboardId } : first.row, row])
  })

it.each(['no-pointer', 'malformed-pointer', 'group', 'no-episode', 'no-folder', 'alias', 'misnamed', 'damaged', 'foreign'] as const)(
  'MED-446 uses only a matching original to identify an unindexed extra: %s', async (fault) => {
    const { first, other, pointer, folder, root, check, match } = await preparation({
      legacy: true, extra: true, unnumbered: fault === 'group', noEpisode: fault === 'no-episode',
    })
    if (fault === 'malformed-pointer') await files.writeFile(pointer(other), '{')
    else await files.rm(pointer(other))
    if (fault === 'no-folder' || fault === 'alias') {
      const moved = join(root, 'archived')
      await files.rename(folder, moved)
      if (fault === 'alias') await files.symlink(moved, folder, 'junction')
    } else if (fault === 'misnamed') {
      await files.rename(other.path, other.path.replace('storyboard-202-', 'storyboard-302-'))
    } else if (fault === 'damaged') {
      await files.writeFile(other.path, '{')
    } else if (fault === 'foreign') {
      await files.rename(other.path, join(folder, 'unrelated.json'))
    }
    await check(['no-pointer', 'malformed-pointer', 'group'].includes(fault), match, [first.row, other.row])
  })

it('MED-446 propagates a non-Error storage rejection instead of treating it as a missing legacy file', async () => {
  const { other, pointer, match, verify, current, ledger } = await preparation({ legacy: true, extra: true })
  await files.rm(pointer(other))
  const failure = { code: 'EIO', path: other.path }
  const read = files.readFile
  const spy = vi.spyOn(files, 'readFile').mockImplementation(async (...args) => {
    if (args[0] === other.path) throw failure
    return read(...args)
  })
  onTestFinished(() => { spy.mockRestore() })
  await expect(verify(match)).rejects.toBe(failure)
  expect(current).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})

type Workspace = Awaited<ReturnType<typeof workspace>>

function bind(task: Workspace, state: Intent) {
  const { actor, ledger } = task
  captureEpisodeContext(ledger.root, actor.id, actionState(state))
  recordVideoInstruction(ledger.root, actor.id, state)
  recordActionTurn(ledger.root, actor.id, state)
}

function inspect(task: Workspace, state: Intent, target = task.first.target, report?: (cents: number) => void) {
  return assertPaidVideoIntent(task.ctx, { stateOf: () => state }, task.actor, target, task.ledger.root,
    undefined, false, undefined, undefined, report)
}

it('MED-446 a request in storyboard order cannot be answered with a single unsequenced preview', async () => {
  const task = await workspace()
  const state = task.request('按分镜顺序生成第8集的视频，不重复下单。')
  expect(state.conditions?.order).toMatchObject({ kind: 'board', source: state.messageId })
  expect(canOfferPreview(state, task.first.target)).toBe(false)
  bind(task, state)
  await expect(inspect(task, state)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(await task.ledger.records()).toEqual([])
})

const title = '行云纸鸢'
const namedOrder = '剧变项目' + String(scriptId) + '，按剧本制作《' + title + '》第1到9集的视频，用 HappyWan 480p，已提交的不要重复下单。'

async function namedTask(suffix = '') {
  const task = await workspace()
  const state = task.request(namedOrder + suffix)
  expect(state.board).toMatchObject({ source: state.messageId, mode: 'execute', terms: { project: scriptId, title } })
  bind(task, state)
  const path = contextPath(task.ledger.root, task.actor.id, state.grantId!)
  const claim = path + '.named-project'
  expect(JSON.parse(await files.readFile(claim, 'utf8'))).toEqual({ scriptId, title, directory: task.projectDir })
  await expect(files.stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  return { task, state, claim }
}

it.each(['bound', 'superseded', 'broken-claim', 'no-config', 'broken-config', 'changed-title', 'another-id',
  'no-live-reader', 'live-mismatch', 'live-unavailable'] as const)(
  'MED-446 rejects a stale named-project claim before reading an unrelated provider title: %s', async (fault) => {
    const { task, state, claim } = await namedTask()
    const { config, first, actor, ledger } = task
    const live = vi.fn(async () => fault === 'live-unavailable' ? undefined : fault === 'live-mismatch' ? '别剧' : title)
    if (fault === 'broken-claim') await files.writeFile(claim, '{')
    if (fault === 'no-config') await files.rm(config)
    if (fault === 'broken-config') await files.writeFile(config, '{')
    if (fault === 'changed-title' || fault === 'another-id' || fault === 'bound') {
      await files.writeFile(config, JSON.stringify({ jubian_script_id: fault === 'another-id' ? scriptId + 1 : scriptId,
        project_bible: { title: fault === 'changed-title' ? '别剧' : title } }))
    }
    const current = fault === 'superseded' ? task.request('暂停，不再生成。', state) : state
    const target = fault === 'no-live-reader' ? first.target : { ...first.target, readProjectTitle: live }
    const verified = assertNamedVideoProject(ledger.root, actor.id, current, target)
    if (fault === 'bound') await expect(verified).resolves.toBeUndefined()
    else await expect(verified).rejects.toBeInstanceOf(NamedVideoProjectUnverified)
    expect(live).toHaveBeenCalledTimes(fault === 'bound' || fault.startsWith('live-') ? 1 : 0)
    expect(await ledger.records()).toEqual([])
  })

it('MED-446 carries a project ceiling through a title-only binding to the next request', async () => {
  const { task, state } = await namedTask('本项目预算不超过0.20元。')
  expect(state.projectCeilings).toMatchObject([{ source: state.messageId, project: scriptId, cents: 20 }])
  const moved = paidVideoIntent.apply(state, { type: 'working-directory/change', seq: SessionSeq(2), time: 2,
    data: { cwd: task.projectDir } })
  const current = task.request('生成第8集。', moved)
  expect(current.projectCeilings).toEqual(state.projectCeilings)
  bind(task, current)
  const report = vi.fn()
  const check = (amount: string) => inspect(task, current, { ...task.first.target, reservation: {
    status: 'authorized', reason: '', limitCents: 1000, settledCents: 0, reservedCents: 0, chargedAmount: amount, chargedUnit: 'CNY',
  } }, report)
  await expect(check('0.20')).resolves.toBeUndefined()
  expect(report.mock.calls).toEqual([[20]])
  await expect(check('0.21')).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
  expect(report).toHaveBeenCalledTimes(1)
  expect(await task.ledger.records()).toEqual([])
})

it.each(['new-order', 'old-source', 'paused', 'prior-trial', 'prior-selection', 'prior-board'] as const)(
  'MED-446 a direct coordinator handoff requires an independent human order: %s', async (mode) => {
    const task = await workspace()
    const { request, actor, first, ctx, ledger } = task
    const order = request('生成第8集。')
    const state = mode === 'paused' ? request('暂停。')
      : mode === 'prior-trial' ? request('换 EP08-P02', request('先生成ep8-p1给我看看'))
        : mode === 'prior-selection' ? actionState(request('请直接提交生成视频', request('先准备第8集P1和P3的预览，不要提交')))
          : mode === 'prior-board' ? request('把第8集这两份预览派去做视频。', request('先看预览。')) : order
    expect(state.messageId).toEqual(expect.any(String))
    if (mode === 'paused') expect(state.grantId).toBeNull()
    else expect(state.grantId).toBe(state.messageId)
    if (mode === 'prior-trial') {
      expect(state.scopeSourceId).toEqual(expect.any(String))
      expect(state.scopeSourceId).toBe(state.trialOrigin?.source)
    }
    if (mode === 'prior-selection') {
      expect(state.grant?.kind).toBe('episodes')
      expect(state.grant).toHaveProperty('priorRound', expect.any(String))
    }
    if (mode === 'prior-board') expect(state.board?.terms.priorRound).toEqual(expect.any(String))
    const sourceId = mode === 'old-source' ? request('生成第9集。').messageId! : state.messageId!
    const read = vi.fn(async (caller: Agent, target: VideoPaymentTarget, signal: AbortSignal): Promise<CoordinatedVideoFence> => {
      expect(caller.id).toBe(actor.id)
      expect(target.key).toBe(first.key)
      expect(signal.aborted).toBe(false)
      return { kind: 'direct', sourceId }
    })
    ctx.provide('jubianCoordinatedVideoFence', read)
    bind(task, state)
    if (mode === 'new-order') await expect(inspect(task, state)).resolves.toBeUndefined()
    else await expect(inspect(task, state)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT',
      detail: '当前真人输入未建立独立的新制作任务，仍需遵守原主会话派工及停改。保留原订单和原预览。' })
    expect(read).toHaveBeenCalledTimes(mode === 'new-order' ? 2 : 1)
    expect(await ledger.records()).toEqual([])
  })

it.each(['same', 'reassigned', 'withdrawn'] as const)(
  'MED-446 rechecks the original assignment after pinning the operator scope: %s', async (mode) => {
    const task = await workspace()
    const state = task.request('生成第8集。')
    bind(task, state)
    const assigned = { kind: 'assigned' as const, identity: 'main:1' }
    const fresh: CoordinatedVideoFence = mode === 'same' ? assigned : mode === 'reassigned'
      ? { kind: 'assigned', identity: 'main:2' } : { kind: 'managed' }
    const read = vi.fn(async (): Promise<CoordinatedVideoFence> => fresh).mockResolvedValueOnce(assigned)
    task.ctx.provide('jubianCoordinatedVideoFence', read)
    if (mode === 'same') await expect(inspect(task, state)).resolves.toBeUndefined()
    else await expect(inspect(task, state)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT',
      detail: '本次派工或原任务已经变更，保留原预览及订单，按最新范围重新核对。' })
    expect(read).toHaveBeenCalledTimes(2)
    expect(await task.ledger.records()).toEqual([])
  })

it('MED-446 the payment pin denies a reviewed board when preparation did not present its originals', async () => {
  const task = await workspace()
  const { first, freeze, request, actor, ctx, ledger } = task
  const waiting = request('先看预览。')
  const second = await freeze(202, 8, 'EP08-P2')
  const warnings = new Set<string>()
  const record = preparedVideoRecorder(ctx, { stateOf: () => waiting }, actor, ledger.root, warnings)!
  const rows = [first, second].map((card, index) => {
    record(card.target)
    return { ...card.row, sortOrder: index + 1 }
  })
  expect(warnings.size).toBe(0)
  const state = request('刚才第8集这两张预览都通过了，现在提交生成。', waiting)
  expect(state.board).toMatchObject({ mode: 'execute', reviewPaths: [], terms: { priorRound: waiting.messageId } })
  const match = resolveBoard(state.board!, actor.id, scriptId, rows)
  expect(match).toMatchObject({ owner: actor.id, receiptCards: [201, 202], inventory: [[201, 202]] })
  bind(task, state)
  for (const card of [first, second]) {
    expect(await hasCurrentPreview(ledger.root, actor.id, card.target, waiting.messageId!)).toBe(true)
    await expect(inspect(task, state, { ...card.target, orderedCards: [201, 202],
      checkedAction: { source: state.messageId!, operation: 'generate', match } })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT', detail: '无法核实原会话所指的同版原生预览展示。先只读核对原卡、原键和展示清单；不换版、不代确认。',
    })
    expect(await ledger.find(card.key)).toBeUndefined()
  }
  expect(await ledger.records()).toEqual([])
})
