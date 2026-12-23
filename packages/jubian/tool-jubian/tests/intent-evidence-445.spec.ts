import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { reviewLimit } from '../src/board-intent.ts'
import { paidVideoIntent } from '../src/video-intent.ts'

const directory = join(tmpdir(), 'operator-project')
const batch = '请生成第12到14集视频。'
const hold = '暂时都别做视频，等我说。'
const omit = '请生成第8到9集视频，不用第8集P2。'
const divided = '第41集的成片同事已做完。第42到43集的视频交给你生成。原卡不要重建；字幕我来加。'
const replacement = '撤销原计划。第45到46集的视频现在交给你生成，原分镜卡不要重建；字幕我来做。'

function conversation() {
  const id = SessionId('intent-evidence')
  const session = Session.create(id, [], { ...Session.create(id).header, cwd: directory })
  const current = () => paidVideoIntent.stateSchema.parse(session.snapshotEvents().reduce<ReturnType<typeof paidVideoIntent.apply>>(
    (state, event) => paidVideoIntent.apply(state, event), paidVideoIntent.init(session.header, session.inheritedEventCount)))
  const say = (text: string, peer = false) => {
    const source = peer ? { kind: 'user', principal: { kind: 'peer' } } as const : { kind: 'user' } as const
    const message = createUserMessage({ source, content: [{ type: 'text', text }] })
    session.append('user/message', message, { surfaceOp: 'append' })
    return current()
  }
  const choose = (revision = 1) => {
    session.append('jubian/video-selection', { menuSession: id, selection: {
      key: '135:480p', standardId: 135, modelId: 'happywan', modelName: 'HappyWan', platformId: 'channel',
      resolution: '480p', revision, genTypes: [3], ratios: ['9:16'], maxDurationSeconds: 15,
    } })
    return current()
  }
  return { session, current, say, choose }
}

const preview = (card: number) => join(directory, 'video_tasks',
  'storyboard-' + String(card) + '-0123456789ab.storyboard-native.prepared.json')

function show(task: ReturnType<typeof conversation>, paths = [preview(201)]) {
  const files = paths.map(path => ({ path }))
  const callId = ToolCallId('review')
  task.session.append('turn/start', { turn: 1 })
  task.session.append('tool/call', { name: 'present', arguments: JSON.stringify({ files }), callId, turn: 1, step: 1 })
  task.session.append('deliverables/presented', { turn: 1, files, callId })
  task.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return task.current()
}

it.each(['turn', 'selection'])('clears pending submission attribution at a new %s without a receipt', (change) => {
  const task = conversation()
  const plan = task.say(batch)
  expect(plan.planRound).toBe(plan.messageId)
  task.session.append('turn/start', { turn: 1 })
  const input = { method: 'submit_video', preview_path: preview(201), idempotency_key: 'original' }
  task.session.append('tool/call', { name: 'jubian_storyboard', arguments: JSON.stringify(input),
    callId: ToolCallId('dispatch'), turn: 1, step: 1 })
  expect(task.current().submissionCheck).toMatchObject({ callId: 'dispatch' })
  if (change === 'selection') task.choose()
  else task.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(task.current().submissionCheck).toBeUndefined()
  expect(task.current().grantId).toBe(plan.grantId)
})

it('bounds review calls and rejects a cumulative file overflow without retaining partial proof', () => {
  const task = conversation()
  task.say('先看预览。')
  task.session.append('turn/start', { turn: 1 })
  for (let index = 1; index <= reviewLimit + 1; index++) {
    const callId = ToolCallId('show-' + String(index))
    const files = [{ path: preview(index) }, { path: join(directory, 'notes.txt') }]
    task.session.append('tool/call', { name: 'present', arguments: JSON.stringify({ files }), callId, turn: 1, step: index })
    task.session.append('deliverables/presented', { turn: 1, callId, files })
    if (index === reviewLimit) {
      const state = task.current()
      expect(state.verifiedReviewPaths).toEqual(Array.from({ length: reviewLimit }, (_, offset) => preview(offset + 1)))
    }
  }
  const conflict = task.current()
  expect(conflict.reviewCalls).toHaveLength(reviewLimit)
  expect(conflict.reviewCalls).not.toContain('show-' + String(reviewLimit + 1))
  expect(conflict.presentationConflict).toBe(true)
  expect(conflict.verifiedReviewPaths).toBeUndefined()
  expect(conflict.presentedPreviews).toBeUndefined()
  expect(conflict.grantId).toBeNull()
})

it('keeps one displayed preview distinct from a pending approval and unrelated files', () => {
  const task = conversation()
  const waiting = task.say('先给我看预览，等我确认后再提交。')
  expect(waiting).toMatchObject({ interrupted: true, previewApproval: true, grantId: null })
  expect(show(task, [preview(201), join(directory, 'notes.txt')]).verifiedReviewPaths).toEqual([preview(201)])
  expect(task.say('预览没问题，直接提交生成视频。').grant).toEqual({
    kind: 'prepared', round: waiting.messageId, unique: true, presented: { path: preview(201) },
  })
})

it('retains the exact review round and file across a second narrowing to the original pack', () => {
  const task = conversation()
  const review = task.say('第8集先看预览。')
  show(task)
  const first = task.say('预览我看过了，生成第8集P1视频。')
  const second = task.say('只生成第8集P1视频。')
  expect(first.boundaryPreviewGroup).toMatchObject({ round: review.messageId, reviewPaths: [preview(201)] })
  expect(second.boundaryPreviewGroup).toEqual(first.boundaryPreviewGroup)
  expect(second.boundary).toMatchObject({ priorRound: review.messageId, slices: [{ episode: 8, unit: 'pack', include: [1] }] })
})

it.each(['第8集先看预览。', '先看第8集P1预览。'])('binds an explicit decision to the displayed selection: %s', (text) => {
  const task = conversation()
  const prior = task.say(text)
  show(task)
  const next = task.say('预览确认通过，直接生成视频。')
  expect(next.board).toMatchObject({ mode: 'execute', terms: { priorRound: prior.messageId },
    choice: { source: prior.messageId, objects: prior.previewRequest }, reviewPaths: [preview(201)] })
})

it.each(['按选好的模型拍摄第8集全部分镜。', '按选好的模型继续拍摄第8集全部分镜。'])(
  'pins the selected model only to the current revision: %s', (text) => {
    const task = conversation()
    task.choose()
    const state = task.say(text)
    expect(state.board).toMatchObject({ completeInput: true, mode: 'execute',
      terms: { modelId: 'happywan', resolution: '480p', menuReferenceSeq: 2 },
      objects: { points: [{ unit: 'episode', values: [8], whole: true }] } })
    expect(state.menuBound).toBe(true)
    expect(task.choose(2)).toMatchObject({ interrupted: true, grantId: null })
  })

it('does not treat a storyboard-only request as an order after menu selection', () => {
  const task = conversation()
  task.choose()
  const state = task.say('按选好的模型生成第8集全部分镜。')
  expect(state.board).toBeUndefined()
  expect(state.grant).toBeNull()
  expect(state.evidence?.missing).toEqual(['immediate_action'])
})

it('invalidates a resumed plan after the conversation selection changes', () => {
  const task = conversation()
  const active = task.say(batch)
  task.say(hold)
  const resumed = task.say('第13集按原计划生成视频吧。')
  expect(resumed.boundary).toMatchObject({ priorRound: active.messageId, heldEpisodes: [12, 14] })
  expect(task.choose()).toMatchObject({ interrupted: true, grantId: null, excluded: [12, 14] })
  expect(task.current().boundary).toBeUndefined()
})

it.each([
  [divided, '撤销原计划。第41集的视频交给你生成，原卡不用重建。'],
  ['第8集生成视频，第9集不要。', '撤销原计划。第9集的视频交给你生成，原卡不用重建。'],
  [omit, replacement], ['第8集生成视频，竖屏。', replacement],
  ['请生成第8到9集视频，竖屏。', '请生成第9集的视频，横屏，跳过第9集P1。'],
  ['请生成第8集和第9集的视频，别生成第10集。', '跳过第8集P1。'],
  ['第8集生成P1和P3视频。', '跳过第8集P1。'],
  ['第8集生成视频，第9集不要。', '跳过第8集P1。'],
  [omit, '跳过第8集第1张卡。'],
  ['第8集除了第二包，其余两包拍成视频。', '跳过第8集P1。'],
])('blocks an incompatible change to an established selection: %s / %s', (initial, change) => {
  const task = conversation()
  expect(task.say(initial).grantId).toBeTruthy()
  expect(task.say(change)).toMatchObject({ grant: null, grantId: null, interrupted: true })
})

it('keeps the original owner when replacing a disjoint assignment with another whole range', () => {
  const task = conversation()
  const first = task.say(divided)
  expect(first.excluded).toEqual([41])
  const next = task.say(replacement)
  expect(next.scopeSourceId).toBe(first.messageId)
  expect(next.board?.objects.points).toEqual([{ unit: 'episode', values: [45, 46], whole: true, negative: false }])
})

it.each([['1', 100], ['8', 500]])('narrows pack omissions without resetting batch spending at %s CNY', (offer, limit) => {
  const task = conversation()
  const initial = task.say('请生成第8到9集视频，本批最多5元，不用第8集P2。')
  const next = task.say('生成第9集视频，本批最多' + offer + '元，不用第9集P2。')
  expect(next.board).toMatchObject({ spendingRound: initial.messageId, terms: { batchCeiling: limit },
    objects: { points: [{ unit: 'episode', values: [9], whole: true }, { unit: 'episode', values: [9] },
      { unit: 'pack', values: [2], negative: true }] } })
})

it('keeps an ordinal omission separate from numbered inventory', () => {
  const state = conversation().say('第8集除了第2张卡，其余两张卡拍成视频。')
  expect(state.board?.objects).toMatchObject({ points: [{ unit: 'episode', values: [8], whole: true },
    { unit: 'ordinal', values: [2], negative: true }], counts: [{ unit: 'selected', value: 2 }] })
  expect(state.board?.numberedInventory).toBeUndefined()
})

it('keeps the project ceiling when a later omission says nothing about price', () => {
  const task = conversation()
  const first = task.say('第8到9集视频全部生成，项目预算最多5元。')
  const next = task.say('请生成第9集视频，不用第9集P1。')
  expect(next.scopeSourceId).toBe(first.messageId)
  expect(next.board?.terms.ceiling).toBe(500)
  expect(next.board?.objects.points.at(-1)).toEqual({ unit: 'pack', values: [1], negative: true })
})

it('does not let a delegated follow-up convert an initial selection into an order', () => {
  const task = conversation()
  const prior = task.say('选第8集。')
  expect(prior.choiceStep).toBe('selected')
  const next = task.say('生成视频。', true)
  expect(next.choiceStep).toBeUndefined()
  expect(next.messageId).toBe(prior.messageId)
  expect(next.grant).toBeNull()
  expect(next.board?.mode).not.toBe('execute')
})

it.each([
  '现在请你只生成第13集和第14集视频，其他集继续停着。',
  '现在请你只做第13集，其他集继续停着。',
  '请你只生成第13集整集视频，其他集继续停着。',
  '现在只做第13集，直接帮我把这集做成视频，其他集继续停着。',
])('keeps the whole paused plan when resumption is not a single proven assignment: %s', (command) => {
  const task = conversation()
  task.say(batch)
  task.say('全部暂停。')
  expect(task.say(command)).toMatchObject({ interrupted: true, grantId: null, grant: null, parkedEpisodes: [12, 13, 14] })
})

it('treats a count of all cards on a separate episode as inventory rather than a revived batch', () => {
  const task = conversation()
  task.say(batch)
  task.say(hold)
  const next = task.say('第16集共3张分镜卡，全部生成视频。')
  expect(next.scopeSourceId).toBeNull()
  expect(next.board?.objects).toMatchObject({
    points: [{ unit: 'episode', values: [16], whole: true }], counts: [{ unit: 'inventory', value: 3 }],
  })
})

it('keeps a fresh named series limited to missing videos within a paused range', () => {
  const task = conversation()
  task.say(batch)
  task.say(hold)
  const next = task.say('给《小夜曲》第12到13集用HappyWan 480p生成视频，只补缺。')
  expect(next.board).toMatchObject({ mode: 'execute', terms: { title: '小夜曲', missing: true, modelId: 'happywan', resolution: '480p' },
    objects: { points: [{ unit: 'episode', values: [12, 13], whole: true }] } })
  expect(next.projectId).toBeNull()
})

it.each([
  ['请生成第8到9集视频。', '用HappyWan 480p生成第8到10集的视频。'],
  ['请按分镜生成第8到9集视频。', '用HappyWan 480p生成第8到10集的视频。'],
])('does not expand a parked assignment into the next episode: %s', (initial, change) => {
  const task = conversation()
  task.say(initial)
  task.say(hold)
  expect(task.say(change)).toMatchObject({ grantId: null, interrupted: true, grant: null })
})

it.each([
  ['请生成第8集和第9集的视频，别生成第10集。', '用HappyWan 480p生成第8到9集的视频。'],
  ['第8集生成P1和P3视频。', '用HappyWan 480p生成第8到9集的视频。'],
  ['第8到9集的视频都交给你生成。', '用HappyWan 480p生成第8到10集的视频。'],
])('does not inherit a different series boundary on a new explicit request: %s', (initial, change) => {
  const task = conversation()
  const prior = task.say(initial)
  const next = task.say(change)
  expect(next.grantId).not.toBe(prior.grantId)
  expect(next.grant).toMatchObject({ kind: 'episodes', first: 8, last: change.includes('10集') ? 10 : 9,
    boundProjectRequired: true, model: { modelId: 'happywan', resolution: '480p' } })
  expect(next.board).toBeUndefined()
})

it('anchors an explicit order exclusion to the previously assigned episode range', () => {
  const task = conversation()
  const prior = task.say('请生成第8到9集视频。')
  const next = task.say('第8到9集请生成视频，已有订单的跳过。')
  expect(next.scopeSourceId).toBe(prior.messageId)
  expect(next.board).toMatchObject({ skipOccupied: true, objects: { points: [{ values: [8, 9] }] } })
})

it('does not carry an old range into unrelated retained episodes', () => {
  const task = conversation()
  task.say('请生成第42到44集的视频。')
  expect(task.say('第43集同事已做完，生成第41集的视频，原卡不用重建。'))
    .toMatchObject({ interrupted: true, grantId: null, grant: null })
})

it.each(['第8集的第1到第3包生成视频。', '请生成第8到9集视频，跳过第8集第1张卡。'])(
  'rejects a second exclusion without a compatible whole-episode pack scope: %s', (initial) => {
    const task = conversation()
    task.say(initial)
    expect(task.say('跳过第8集P1。')).toMatchObject({ interrupted: true, grantId: null })
  })

it('binds the original pack on a direct submission after showing one preview', () => {
  const task = conversation()
  const prior = task.say('第8集P1先看预览。')
  show(task)
  expect(task.say('直接生成视频。').grant).toMatchObject({
    kind: 'prepared', round: prior.messageId, presented: { path: preview(201), episode: 8, pack: 1 },
  })
})

it.each(['生成第42集P2视频。', '第42集P1、P2都做视频。'])('does not broaden a partial assignment into a series after %s', (text) => {
  const task = conversation()
  task.say(text)
  expect(task.say(divided)).toMatchObject({ interrupted: true, grantId: null, grant: null })
})

it('keeps only the delegated whole episodes within the existing series', () => {
  const task = conversation()
  const prior = task.say('生成第42到44集的视频。')
  expect(task.say(divided)).toMatchObject({ scopeSourceId: prior.messageId, excluded: [41],
    board: { mode: 'execute', objects: { points: [
      { unit: 'episode', values: [42, 43], negative: false, whole: true },
      { unit: 'episode', values: [41], negative: true },
    ] } } })
})

it.each(['第8集生成P1、P3视频，跳过第8集P2。', '第8集P1和P3，不要第8集P2。', '第8集P1、P3，跳过第8集P2。'])('rejects ambiguous interleaved pack subtraction %s', (text) => {
  expect(conversation().say(text)).toMatchObject({ interrupted: true, grantId: null, grant: null })
})

const skipExisting = '用HappyWan 480p生成第8到9集的视频，已有订单的跳过。'

it('keeps the owner of a range when narrowing to unoccupied cards', () => {
  const task = conversation()
  const prior = task.say('第8到9集的视频都交给你生成。')
  expect(task.say(skipExisting)).toMatchObject({ scopeSourceId: prior.messageId, board: {
    mode: 'execute', terms: { modelId: 'happywan', resolution: '480p', missing: true }, skipOccupied: true,
  } })
})

it('does not silently drop prior aspect requirements when skipping orders', () => {
  const task = conversation()
  task.say('第8到9集生成视频，竖屏。')
  const next = task.say(skipExisting)
  expect(next).toMatchObject({ interrupted: true, grant: null })
  expect(next.board).toBeUndefined()
})

it.each(['直接生成视频。', '预览没问题，直接提交生成视频。', '预览我看过了，生成视频。'])('retains an episode review as a group for %s', (text) => {
  const task = conversation()
  const prior = task.say('第8集先看预览。')
  show(task)
  expect(task.say(text)).toMatchObject({ grant: null, board: { mode: 'execute', originalPreviewGroup: true,
    choice: { source: prior.messageId }, reviewPaths: [preview(201)] } })
})

it.each(['第8集先看预览。', '先看预览。'])('does not resolve a singular reference across two displayed paths after %s', (text) => {
  const task = conversation()
  task.say(text)
  show(task, [preview(201), preview(202)])
  const next = task.say('按这张预览提交生成视频。')
  expect(next).toMatchObject({ grantId: null, grant: null })
  expect(next.board).toBeUndefined()
})

it.each(['第8集先看预览。', '先看预览。'])('keeps both review paths while narrowing to a named pack after %s', (text) => {
  const task = conversation()
  const prior = task.say(text)
  const files = [preview(201), preview(202)]
  show(task, files)
  expect(task.say('按这张预览生成第8集P1视频。')).toMatchObject({ grant: null,
    board: { mode: 'execute', terms: { priorRound: prior.messageId }, reviewPaths: files,
      objects: { points: [{ unit: 'episode', values: [8] }, { unit: 'pack', values: [1] }] } } })
})

it('keeps the count of a pair of reviewed packs', () => {
  const task = conversation()
  task.say('第8集先看预览。')
  const files = [preview(201), preview(202)]
  show(task, files)
  expect(task.say('这两包都生成视频。').board).toMatchObject({ mode: 'execute', reviewPaths: files,
    objects: { counts: [{ unit: 'selected', value: 2 }] } })
})

const progressAside = '顺便请你告诉我进展到哪个环节了？'
it.each(['先看预览。', '第8集P1先看预览。'])('does not promote a preview to an order on a status aside after %s', (text) => {
  const task = conversation()
  task.say(text)
  const next = task.say(progressAside)
  expect(next).toMatchObject({ grant: null, grantId: null })
  expect(next.previewRequest).toBeUndefined()
})

it('preserves selection only when asking for progress', () => {
  const task = conversation()
  const prior = task.say('选第8集。')
  expect(task.say(progressAside)).toMatchObject({ grant: null, prepared: prior.prepared, choiceStep: 'selected' })
})

it.each(['按选好的模型拍摄第8集全部分镜，竖屏。', '按选好的模型拍摄第8集全部分镜，第9集也做。', '按选好的模型拍摄第8集全部分镜，用HappyWan 480p。'])('does not infer an executable menu order with competing instructions %s', (text) => {
  const task = conversation()
  task.choose()
  const next = task.say(text)
  expect(next.grant).toBeNull()
  expect(next.board).toBeUndefined()
})

it('does not treat a presentation without a matching tool call as verified', () => {
  const task = conversation()
  task.say('第8集先看预览。')
  task.session.append('deliverables/presented', { turn: 1, callId: ToolCallId('unmatched'),
    files: [preview(201), preview(202)].map(path => ({ path })) })
  expect(task.current().verifiedReviewPaths).toBeUndefined()
  expect(task.say('直接生成视频。')).toMatchObject({ grant: null, board: { reviewPaths: [] } })
})

it('does not reuse the original single episode as a fresh subtraction authority after resumption', () => {
  const task = conversation()
  task.say('请生成第13集视频。')
  task.say(hold)
  const resumed = task.say('第13集按原计划生成视频吧。')
  expect(resumed.boundary?.slices).toMatchObject([{ episode: 13 }])
  expect(resumed.grantId).not.toBe(resumed.messageId)
  expect(task.say('跳过第13集P1。')).toMatchObject({ grant: null, grantId: null, interrupted: true })
})

it.each(['第41集保留，第41集生成视频。', '保留第41集，生成第41到42集视频。', '第41集保留，第42集视频同事生成。'])('does not restart with conflicting reservations %s', (text) => {
  const task = conversation()
  task.say(batch)
  task.say(hold)
  expect(task.say(text)).toMatchObject({ grant: null, grantId: null, interrupted: true })
})

it('keeps a budget hold while continuing voice work after preview preparation', () => {
  const task = conversation()
  task.say('请生成第8到9集视频，本批最多5元，不用第8集P2。')
  expect(task.say('第8集先看预览。').pausedBudget).toBe(true)
  expect(task.say('从生成的模型里自己提取首个对白后 继续任务 电话音暂时可以做首个对白')).toMatchObject({
    interrupted: true, grantId: null, grant: null, pausedBudget: true,
  })
})

it('keeps a quote inquiry read only during a progress aside', () => {
  const task = conversation()
  const prior = task.say('第8集先查一下价格。')
  const next = task.say(progressAside)
  expect(next.board).toEqual(prior.board)
  expect(next.board?.mode).toBe('select')
  expect(next.grant).toBeNull()
})

it('does not infer a pending episode from conversation alone', () => {
  const task = conversation()
  task.say('好的。')
  const next = task.say(progressAside)
  expect(next.grant).toBeNull()
  expect(next.board).toBeUndefined()
  expect(next.evidence?.pending_episode).toBeUndefined()
})

it('does not resume on an ambiguous video action without an operator boundary', () => {
  const task = conversation()
  task.say(batch)
  task.say(hold)
  const next = task.say('第13集按原计划出个片视频。')
  expect(next).toMatchObject({ interrupted: true, grantId: null, grant: null })
  expect(next.boundary).toBeUndefined()
})

it.each(['选第8集P1，第8集跳过P4', '选第8集P1，第8集排除P4', '选第8集P1，第8集去掉P4'])('does not promote an unverified mixed selection %s', (text) => {
  const next = conversation().say(text)
  expect(next).toMatchObject({ interrupted: true, grantId: null, grant: null })
  expect(next.board).toBeUndefined()
})
