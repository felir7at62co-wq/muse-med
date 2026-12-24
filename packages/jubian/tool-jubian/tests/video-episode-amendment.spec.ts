import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished } from 'vitest'
import { actionState, captureEpisodeContext, paidVideoIntent, recordActionTurn } from '../src/video-intent.ts'

const header = Session.create(SessionId('range-owner')).header
const start = '请生成第8到10集视频。'
const reduce = '改一下范围，现在只生成第9集的视频，第8和10集剩下的都不要做。'
type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>

function initial(cwd = tmpdir()) {
  return paidVideoIntent.init({ ...header, cwd }, SessionLogOffset(0))
}

function turn(state: State, text: string, seq: number) {
  const data = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const next = paidVideoIntent.apply(state, { type: 'user/message', surfaceOp: 'append', data, seq: SessionSeq(seq), time: seq })
  return paidVideoIntent.stateSchema.parse(next)
}

it.each([
  { text: reduce, keep: [9], hold: [8, 10] },
  { text: '第8和10集剩下的都不要做，只生成第9集视频。', keep: [9], hold: [8, 10] },
  { text: '调整范围，第8集剩下的都不要做，生成第9到10集视频。', keep: [9, 10], hold: [8] },
  { text: '第9集剩下的都不要做，第8和10集只生成视频。', keep: [8, 10], hold: [9] },
])('binds exactly the active subset to the original assignment: $text', ({ text, keep, hold }) => {
  const task = turn(initial(), start, 0)
  const next = turn(task, text, 1)
  expect(next.grantId).toBe(task.grantId)
  expect(next.messageId).not.toBe(task.messageId)
  expect(next.grant).toBeNull()
  expect(next.boundary).toMatchObject({ source: next.messageId, choiceRound: task.grantId, heldEpisodes: hold })
  expect(next.excluded).toEqual(hold)
  const status = turn(next, '进度如何？', 2)
  expect(actionState(status).grant).toMatchObject({ kind: 'episodes', only: keep, actionOnly: true, packOrderId: next.messageId })
  const paused = turn(status, '全部暂停。', 3)
  expect(actionState(turn(paused, '现在花了多少？', 4)).grant).toBeNull()
})

it.each([
  '第8和10集剩下的都不要做。', '改一下范围，生成第9集视频，第8集剩下的都不要做。',
  '改一下范围，生成第9集视频，第9和10集剩下的都不要做。', '第8和10集剩下的都不要做，生成第11集视频。',
  '生成9集视频，第8和10集剩下的都不要做。', '改一下范围，生成第9集视频，第8和10包剩下的都不要做。',
  '改一下范围，第9集交给别人生成视频，第8和10集剩下的都不要做。', '先报个价。' + reduce,
  '第8和10集剩下的都不要做，等我批了再生成第9集视频。', reduce + '全剧先停。', reduce + '换个项目。',
])('does not infer permission from an incomplete or conflicting change: %s', (text) => {
  const before = turn(initial(), start, 0)
  const next = turn(before, text, 1)
  expect(actionState(next).grant).toBeNull()
  expect(next.board?.mode).not.toBe('execute')
})

it.each([
  'live', 'first', 'stopped', 'foreign', 'unrecorded', 'other-project',
])('verifies the live assignment at revision time: %s', async (mode) => {
  const directory = await mkdtemp(join(tmpdir(), 'range-'))
  if (dirname(directory) !== tmpdir()) throw new Error('Unexpected test directory')
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const config = join(directory, 'project_config.json')
  await writeFile(config, JSON.stringify({ jubian_script_id: 37 }))
  let task: State = initial(directory)
  if (mode !== 'first') {
    task = turn(task, start, 0)
    captureEpisodeContext(directory, header.id, task)
    if (mode !== 'unrecorded') recordActionTurn(directory, header.id, task)
    if (mode === 'stopped') task = turn(task, '全部暂停。', 1)
  }
  if (mode === 'other-project') await writeFile(config, JSON.stringify({ jubian_script_id: 38 }))
  if (mode === 'foreign') task = { ...task, menuOwner: SessionId('other') }
  const active = actionState(turn(task, reduce, 2))
  if (mode === 'first' || mode === 'stopped') {
    expect(active.grant).toBeNull()
    return
  }
  recordActionTurn(directory, header.id, active)
  const folder = join(directory, 'video-episode-contexts')
  const file = (await readdir(folder)).find(entry => entry.endsWith('.active'))
  expect(file).toBeDefined()
  const record = await readFile(join(folder, file!), 'utf8')
  if (mode === 'live') {
    expect(JSON.parse(record)).toMatchObject({ source: task.grantId, revision: active.messageId, excluded: [8, 10] })
  } else expect(record).toBe('')
})
