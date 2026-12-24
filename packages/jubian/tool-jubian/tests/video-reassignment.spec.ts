import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished } from 'vitest'
import { actionState, captureEpisodeContext, paidVideoIntent, recordActionTurn } from '../src/video-intent.ts'

const header = Session.create(SessionId('reassignment-owner')).header
const start = '第8到第10集的视频都交给你生成。'
const cancel = '前面那批还没发的就取消吧。'
const change = cancel + '现在改为只做第11集，直接帮我把这集做成视频。'
const pause = '先搁一下，接下来一单也别再发了。'
const restart = '刚跟同事分好了工，现在请你只生成第10集视频，其他集继续停着。'
type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>

function empty() {
  return paidVideoIntent.init({ ...header, cwd: tmpdir() }, SessionLogOffset(0))
}

function apply(state: State, text: string, seq: number, delegated = false) {
  const source = delegated ? { kind: 'user', principal: { kind: 'peer' } } as const : { kind: 'user' } as const
  const data = createUserMessage({ source, content: [{ type: 'text', text }] })
  return paidVideoIntent.stateSchema.parse(paidVideoIntent.apply(state, {
    type: 'user/message', surfaceOp: 'append', data, seq: SessionSeq(seq), time: seq,
  }))
}

function inactive(state: State) {
  expect(actionState(state).grant).toBeNull()
  expect(state.board?.mode).not.toBe('execute')
}

it.each([start, '请生成第8到10集视频。'])('replaces only unsent work in a bound batch: %s', (text) => {
  const task = apply(empty(), text, 0)
  const next = apply(task, change, 1)
  expect(next.board).toMatchObject({ mode: 'execute', source: next.messageId,
    objects: { points: [{ unit: 'episode', whole: true, values: [11] }], counts: [{ unit: 'episode', value: 1 }] } })
  expect(next.scopeSourceId).toBe(task.grantId)
  expect(next.grantId).not.toBe(task.grantId)
  expect(next.excluded).toEqual([8, 9, 10])
  inactive(apply(next, pause, 2))
})

it.each([
  [pause, restart],
  ['全部暂停。', '其他集继续停着，请你只生成第9集视频。'],
])('reopens just one episode under its original slots: %s', (stop, order) => {
  const task = apply(empty(), start, 0)
  const held = apply(task, stop, 1)
  inactive(held)
  const status = apply(held, '进度如何？', 2)
  inactive(status)
  const next = apply(status, order, 3)
  const episode = order === restart ? 10 : 9
  const excluded = [8, 9, 10].filter(value => value !== episode)
  expect(next.grantId).toBe(task.grantId)
  expect(next.messageId).not.toBe(task.messageId)
  expect(next.excluded).toEqual(excluded)
  expect(next.boundary).toMatchObject({ choiceRound: task.grantId, heldEpisodes: excluded, source: next.messageId })
  expect(actionState(next).grant).toMatchObject({ kind: 'episodes', actionOnly: true, only: [episode], packOrderId: next.messageId })
  inactive(apply(next, '一切暂停。', 4))
})

it.each([
  cancel, change + '全剧暂停。', change + '先报个价。', '先等我批准。' + change, change + '换个项目。',
  cancel + '现在改为只做第11集，同事来把这集做成视频。', cancel + '现在改为只做第11集，帮我把第12集做成视频。',
  cancel + '现在改为只做第11集，等我确认后再把这集做成视频。', cancel + '同事说现在只生成第11集视频。',
  cancel + '只生成第11集视频吗？', cancel + '现在改为只做第11集，直接帮我把这集做成视频，先别下单。',
])('does not turn a cancellation or mixed instruction into a new order: %s', (text) => {
  inactive(apply(apply(empty(), start, 0), text, 1))
})

it.each([
  '这次只提到第10集视频，其他集继续停着。', '第10集视频我自己生成，其他集继续停着。',
  '请他只生成第10集视频，其他集继续停着。', '请你只生成第10集视频，其他集继续停着，先审再发。',
  '先报个价，' + restart, restart + '还是全剧暂停。', '刚跟同事分好了工，现在请你只生成第10集视频，全剧继续停着。',
  '请你只生成第11集视频，其他集继续停着。', '请你只生成第10集视频，其他集继续停着，预算待定。',
  '同事说请你只生成第10集视频，其他集继续停着。', '请你只生成第10集视频，其他集继续停着？',
  '现在请你只生成第10集视频，其他集暂停直接提交。', '现在请你只生成第10集视频，其他集生成视频暂停。',
])('keeps the original hold without an unambiguous independent assignment: %s', (text) => {
  inactive(apply(apply(apply(empty(), start, 0), pause, 1), text, 2))
})

it('cannot recover the batch from delegated instructions, a partial hold or lost history', () => {
  const task = apply(empty(), start, 0)
  const held = apply(task, pause, 1)
  inactive(apply(held, restart, 2, true))
  inactive(apply(paidVideoIntent.onHistoryLoss(held, empty()), restart, 2))
  inactive(apply(apply(task, '先暂停第8集，其他集暂停。', 1), restart, 2))
  inactive(apply(apply(task, '全剧暂停，等我审批。', 1), restart, 2))
  inactive(apply(apply(empty(), pause, 0), restart, 1))
})

it('does not discard an additional object in the clause that refers to the new episode', () => {
  const order = cancel + '现在改为只做第11集，其他集请你照旧做直接帮我把这集做成视频。'
  inactive(apply(apply(empty(), start, 0), order, 1))
})

it.each(['live', 'project-switched', 'no-original', 'unretired', 'other-owner'])('requires the same project and retired task at restart: %s', async (mode) => {
  const folder = await mkdtemp(join(tmpdir(), 'batch-restart-'))
  if (dirname(folder) !== tmpdir()) throw new Error('Unexpected test directory')
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const config = join(folder, 'project_config.json')
  const project = (value: number) => writeFile(config, JSON.stringify({ jubian_script_id: value }))
  await project(37)
  const task = apply({ ...empty(), cwd: folder }, start, 0)
  recordActionTurn(folder, header.id, actionState(task))
  if (mode !== 'no-original') captureEpisodeContext(folder, header.id, actionState(task))
  const held = apply(task, pause, 1)
  if (mode !== 'unretired') recordActionTurn(folder, header.id, held)
  if (mode === 'project-switched') await project(38)
  const changed = actionState(apply(held, restart, 2))
  if (mode === 'other-owner') changed.menuOwner = 'foreign'
  recordActionTurn(folder, header.id, changed)
  await project(37)
  const directory = join(folder, 'video-episode-contexts')
  const active = (await readdir(directory)).find(name => name.endsWith('.active'))
  expect(active).toBeDefined()
  const record = await readFile(join(directory, active!), 'utf8')
  if (mode === 'live') {
    expect(JSON.parse(record)).toMatchObject({ source: task.grantId, revision: changed.messageId, excluded: [8, 9] })
  } else expect(record).toBe('')
})
