import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { paidVideoIntent } from '../src/video-intent.ts'

const header = Session.create(SessionId('menu-owner')).header
const start = (inherited = 0) => paidVideoIntent.init(header, SessionLogOffset(inherited))
const selected = (menuSession?: string, revision = 1, resolution = '480p'): SessionEvent => ({
  type: 'jubian/video-selection', seq: SessionSeq(revision === 1 ? 0 : revision), time: revision,
  data: { ...(menuSession ? { menuSession } : {}), selection: {
    key: '135:' + resolution, standardId: 135, modelId: 'happywan', modelName: 'HappyWan', platformId: 'channel',
    resolution, revision, genTypes: [3], ratios: ['9:16'], maxDurationSeconds: 15,
  } },
})
const operator = (text: string, delegated = false): SessionEvent => {
  const source = delegated ? { kind: 'user', principal: { kind: 'test-peer' } } as const : { kind: 'user' } as const
  return { seq: SessionSeq(1), time: 2, type: 'user/message', surfaceOp: 'append',
    data: createUserMessage({ source, content: [{ type: 'text', text }] }) }
}
const apply: typeof paidVideoIntent.apply = (state, event) => paidVideoIntent.apply(state, event)
const order = '模型沿用 HappyWan 480p，第8集出视频。'

it.each([order, '这次只做第8集视频，模型就用选好的 HappyWan 480p。', '第8集模型沿用 HappyWan 480p 生成视频。',
  '模型就用选好的 HappyWan 480p；第8集；请生成视频。'])('binds a setting independently of the action: %s', (text) => {
  const before = apply(start(), selected(header.id))
  expect(before.boundary).toBeUndefined()
  const message = operator(text)
  const result = apply(paidVideoIntent.stateSchema.parse(before), message)
  expect(result.boundary).toMatchObject({ source: result.messageId, modelId: 'happywan', resolution: '480p',
    selectedModel: true, slices: [{ episode: 8, unit: 'episode', include: [], exclude: [] }] })
  expect(result.grant).toBeNull()
  expect(apply(before, operator(text, true)).boundary).toBeUndefined()
  for (const prior of [start(), apply(start(), selected()), apply(start(), selected('other-session')),
    apply(start(1), selected(header.id)), apply(start(), selected(header.id, 1, '720p'))]) {
    expect(apply(prior, message).boundary).toBeUndefined()
  }
  const changed = apply(result, selected(header.id, 2, '720p'))
  const restored = apply(changed, selected(header.id, 3))
  expect(restored.boundary).toBeUndefined()
  expect(restored.interrupted).toBe(true)
})

it('leaves ordinary explicit specifications independent of a menu receipt', () => {
  const message = operator('请做第八集视频。模型仍用 HappyWan 480p。')
  const previous = apply(apply(start(), selected()), message)
  const current = apply(apply(start(), selected(header.id)), message)
  expect(current.boundary).toEqual(previous.boundary)
  expect(current.board).toEqual(previous.board)
  expect(current.boundary ?? current.board).toBeDefined()
  expect(current.menuBound).toBeUndefined()
})

it.each(['模型沿用 HappyWan 480p。', '模型沿用 HappyWan 480p，第8集出视频前先问我。',
  '模型沿用 HappyWan 480p，第8集不出视频。', '第8集出视频，模型就用选好的 HappyWan 720p。',
  '模型沿用 HappyWan 480p 或 Other 480p，第8集出视频。', '模型可能沿用 HappyWan 480p，第8集出视频。',
  '“模型沿用 HappyWan 480p，第8集出视频。”只是示例。', '客户的要求是第8集出视频，模型沿用 HappyWan 480p。',
  '模型沿用 HappyWan 480p 仅供参考，第8集出视频。', '这次只做第8集视频，模型就用选好的 HappyWan 480p 另定。',
  '模型沿用 HappyWan 480p，第8集出视频，等我点头。', '第8集出视频，模型沿用 HappyWan 480p，横屏。'])('keeps non-orders and conflicts outside a menu binding: %s', (text) => {
  const current = apply(apply(start(), selected(header.id)), operator(text))
  expect(current.boundary).toBeUndefined()
  expect(current.menuBound).toBeUndefined()
})

it('does not reinterpret an already consumed model label next to the product name', () => {
  const message = operator('第8集做视频模型按 HappyWan 480p。')
  const ordinary = apply(start(), message)
  const marked = apply(apply(start(), selected(header.id)), message)
  expect(ordinary.boundary).toBeDefined()
  expect(marked.boundary).toEqual(ordinary.boundary)
  expect(marked.menuBound).toBeUndefined()
})

it('preserves the previous price limit and the narrower pack operand', () => {
  const original = apply(apply(start(), selected(header.id)), operator('第8集生成视频，模型用 HappyWan 480p，最多0.40元。'))
  expect(original.boundary?.ceiling).toBe(40)
  const narrowed = apply(original, operator('第8集只做第2包视频。模型就用选好的 HappyWan 480p。最多1元。'))
  expect(narrowed.boundary).toMatchObject({ ceiling: 40, selectedModel: true, modelId: 'happywan', resolution: '480p',
    slices: [{ episode: 8, unit: 'pack', include: [2], exclude: [] }] })
  expect(apply(narrowed, selected(header.id, 2, '720p')).boundary).toBeUndefined()
})

it('does not treat a previous paid task as a ban on subsequent settings', () => {
  const before = apply(start(), selected(header.id))
  const prior = apply(before, operator('第9集生成视频，模型用 HappyWan 480p。'))
  const next = apply(prior, operator('预算上限1元，模型沿用 HappyWan 480p，第8集出视频。'))
  expect(next.boundary).toMatchObject({ ceiling: 100, selectedModel: true, slices: [{ episode: 8 }] })
  expect(next.boundary?.source).not.toBe(prior.boundary?.source)
})

it('does not supply a new setting from a lost history or a changed directory', () => {
  const prior = apply(start(), selected(header.id))
  const moved = apply(prior, { type: 'working-directory/change', data: { cwd: '/elsewhere' }, seq: SessionSeq(1), time: 2 })
  expect(moved.menuSetting).toBeUndefined()
  expect(apply(moved, operator(order)).boundary).toBeUndefined()
  expect(paidVideoIntent.onHistoryLoss(prior, start()).menuSetting).toBeUndefined()
})
