import { tmpdir } from 'node:os'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { actionState, paidVideoIntent } from '../src/video-intent.ts'

const header = Session.create(SessionId('plan-owner')).header
const batch = '请生成第12到14集视频。'
const hold = '暂时都别做视频，等我说。'
const order = '第13集按原计划生成视频吧。'
const preview = '只准备这批卡的预览，暂时不提交。'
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

it.each([
  [batch, order],
  ['第12到第14集的视频都交给你生成。', '按原计划生成第13集视频。'],
  ['请生成第13集视频。', '第13集照原计划生成视频吧。'],
])('binds one fresh action to the parked episode and original cards: %s', (assignment, command) => {
  const task = apply(empty(), assignment, 0)
  const stopped = apply(task, hold, 1)
  inactive(stopped)
  const status = apply(stopped, '进度如何？', 2)
  inactive(status)
  const next = apply(status, command, 3)
  const others = assignment === '请生成第13集视频。' ? [] : [12, 14]
  expect(next.grant).toBeNull()
  expect(next.grantId).toBe(task.messageId)
  expect(next.messageId).not.toBe(task.messageId)
  expect(next.excluded).toEqual(others)
  expect(next.boundary).toMatchObject({ source: next.messageId, choiceRound: task.messageId,
    priorRound: task.messageId, heldEpisodes: others })
  expect(actionState(next).grant).toMatchObject({ kind: 'episodes', only: [13], actionOnly: true,
    packOrderId: next.messageId, priorRound: task.messageId })
  inactive(apply(next, hold, 4))
})

it('uses the preparation round for receipts, never as its own assignment', () => {
  const prepared = apply(empty(), preview, 0)
  inactive(apply(apply(prepared, hold, 1), order, 2))
  const task = apply(prepared, batch, 1)
  const next = apply(apply(task, hold, 2), order, 3)
  expect(next.boundary).toMatchObject({ priorRound: prepared.messageId, choiceRound: task.messageId })
  expect(actionState(next).grant).toMatchObject({ only: [13], priorRound: prepared.messageId })
})

it.each([
  '同事说：“第13集按原计划生成视频吧。”', '第13集按原计划让同事生成视频吧。',
  '第13集按原计划生成视频吗？', '如果通过审核，' + order, '按原计划继续吧。', '第13集按原计划。',
  order + '顺手做第12集。', order + '先给我看预览。', order + '还是全剧暂停。', order + '预算未定。',
  '第15集按原计划生成视频吧。', '13集按原计划生成视频吧。', '第12到13集按原计划生成视频吧。',
])('does not turn a reference into an expanded or uncertain order: %s', (text) => {
  inactive(apply(apply(apply(empty(), batch, 0), hold, 1), text, 2))
})

it.each([
  [batch, '全部取消。'], [batch, '全部撤销。'], [batch, '全剧暂停，等我审批。'], [batch, '第13集先暂停。'],
  ['只生成第13集P1视频。', hold], ['生成第12集视频。', hold], [batch + '整个项目最多6元。', hold],
  ['生成第12到14集视频，先别发，我还没选好模型。', hold],
])('requires an unambiguous whole-episode plan and temporary hold: %s / %s', (prior, stop) => {
  inactive(apply(apply(apply(empty(), prior, 0), stop, 1), order, 2))
})

it('does not rebuild a plan across a new owner, missing history or unresolved approval', () => {
  const stopped = apply(apply(empty(), batch, 0), hold, 1)
  inactive(apply(stopped, order, 2, true))
  inactive(apply(paidVideoIntent.onHistoryLoss(stopped, empty()), order, 2))
  inactive(apply(apply(stopped, '换个项目。', 2), order, 3))
  inactive(apply(apply(stopped, '先报价，等我确认后再发。', 2), order, 3))
  inactive(apply(apply(empty(), hold, 0), order, 1))
})

it('ignores an unrelated earlier message when locating the preparation round', () => {
  const memo = apply(empty(), '第12集的备注已经写好了。', 0)
  const task = apply(memo, batch, 1)
  const next = apply(apply(task, hold, 2), order, 3)
  expect(next.boundary).toMatchObject({ priorRound: task.messageId, choiceRound: task.messageId })
})
