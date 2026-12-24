import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { paidVideoIntent } from '../src/video-intent.ts'
import { resolveBoard } from '../src/board-intent.ts'

const header = Session.create(SessionId('topic-object')).header
const project = 728
const request = '现有分镜全部跑视频吧'
const live = (episode: number, pack = 1) => ({
  id: episode * 100 + pack, scriptId: project, episodeId: episode + 800, episodeCount: episode,
  sortOrder: pack - 1, storyboardName: `EP${String(episode)}-P${String(pack)}`,
})
const board = [live(19, 2), live(18), live(19), live(20)]
function state(...messages: string[]) {
  let current: ReturnType<typeof paidVideoIntent.stateSchema.parse> = paidVideoIntent.init(header, SessionLogOffset(0))
  for (const [index, text] of messages.entries()) {
    current = paidVideoIntent.apply(current, { type: 'user/message', surfaceOp: 'append', seq: SessionSeq(index), time: index,
      data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }) })
  }
  return current
}

it.each([
  '十九集，' + request, request + '，十九集', '第十九集，已有分镜卡全都生成视频',
  '请把所有现有分镜做成视频，EP19', '本集最多1.50元，第19集，' + request,
])('binds only a complete existing inventory to its own episode: %s', (text) => {
  const current = state(text + '。')
  expect(current.grant).toBeNull()
  expect(current.board).toMatchObject({ mode: 'execute', source: current.messageId, inventoryInput: true,
    completeInput: true, terms: { missing: true } })
  const match = resolveBoard(current.board!, 'owner', project, board)
  expect(match?.inventory).toEqual([[1901, 1902]])
  expect(match?.completeInput).toBe(true)
  expect(match?.boundary.slices).toMatchObject([{ episode: 19, include: [1, 2] }])
})

it('retains the cost ceiling without merging across a pause or an earlier message', () => {
  const words = '十九集，' + request + '，本集最多1.50元。'
  expect(state(words).board?.terms.episodeCeiling).toBe(150)
  expect(state(words, '先暂停。', '现在进度呢？').board?.mode).not.toBe('execute')
  expect(state('十九集。', request + '。').board?.mode).not.toBe('execute')
})

it('distinguishes an episode index from a plausible count against the whole canvas', () => {
  const many = [...board, ...Array.from({ length: 17 }, (_, index) => live(index + 1))]
  for (const text of ['十九集，' + request, request + '，十九集']) {
    const order = state(text).board!
    expect(order?.checkQuantity).toBe(true)
    for (const rows of [many, [live(18)], [live(19), live(19, 3)],
      [live(19), { ...live(19, 2), storyboardName: 'EP18-P2' }], [{ ...live(19), storyboardName: 'P1' }]]) {
      expect(resolveBoard(order, 'owner', project, rows)).toBeUndefined()
    }
  }
  const explicit = state('第十九集，' + request).board!
  expect(resolveBoard(explicit, 'owner', project, many)?.inventory).toEqual([[1901, 1902]])
})

it.each([
  '十九集今天要看样片，' + request, '第十九集，先看样片，' + request, '第十九集，' + request + '，先停下',
  '十九集由其他组承制，' + request, '前十九集，' + request, '第十九集，现有分镜全部跑视频前先问我',
  '十九集左右，' + request, '十九集中的某一集，' + request, request + '，十九集左右',
  '第十九集，如果报价合适，' + request, '第十八集今天要看样片，第十九集，' + request,
  '第十九集，先做好分镜全部跑视频', '第十九集，现有分镜全部做成成片视频', '第十九集，现有分镜仅供预览',
  '第十九集，现有分镜全部我来跑视频', request + '，第十九集先暂停', '十九集', request,
])('does not use a topic as an independent grant: %s', (text) => {
  const current = state(text + '。')
  expect(current.board?.mode).not.toBe('execute')
  expect(current.grant).toBeNull()
  expect(current.boundary).toBeFalsy()
})
