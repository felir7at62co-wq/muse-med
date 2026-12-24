import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { resolveBoard } from '../src/board-intent.ts'
import { assertVideoConditions, shotReference } from '../src/video-conditions.ts'
import { paidVideoIntent, productionInstruction } from '../src/video-intent.ts'

const owner = SessionId('conditions-source-530')
const cards = [
  { id: 24, scriptId: 17, episodeId: 308, episodeCount: 8, sortOrder: 1, storyboardName: 'EP08-P2' },
  { id: 192, scriptId: 17, episodeId: 309, episodeCount: 9, sortOrder: 0, storyboardName: 'EP09-P1' },
  { id: 92, scriptId: 17, episodeId: 308, episodeCount: 8, sortOrder: 0, storyboardName: 'EP08-P1' },
]
const secondPack = { projectDir: process.cwd(), scriptId: 17, episode: 8, providerEpisodeId: 308, storyboardId: 24,
  pack: 2, orderedCards: [92, 24] }

function project(text: string) {
  const session = Session.create(owner, [], { ...Session.create(owner).header, cwd: process.cwd() })
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  session.append('user/message', message, { surfaceOp: 'append' })
  const current = session.snapshotEvents().reduce<ReturnType<typeof paidVideoIntent.apply>>(
    (state, event) => paidVideoIntent.apply(state, event), paidVideoIntent.init(session.header, session.inheritedEventCount))
  expect(current.messageId).toBe(message.id)
  return paidVideoIntent.stateSchema.parse(current)
}

function expectUnverified(state: ReturnType<typeof project>) {
  expect(state.conditions).toEqual({ include: { source: state.messageId, clause: 1 } })
  expect(() => {
    assertVideoConditions(state, secondPack)
  }).toThrow(expect.objectContaining({ reason: 'object_filter_unverified' }))
}

it.each([
  { clause: '第8集的第2包视频就交给你来制作' },
  { clause: '第8集的第2包视频交给你来全部制作' },
  { clause: '第8集的第2包视频都交给你来全部做' },
  { clause: '把第8集的月夜镜头做成视频', label: '月夜' },
])('MED-530 separates the video recipient from the scene reference: $clause', ({ clause, label }) => {
  expect(shotReference(productionInstruction(clause))).toBe(label)
})

it.each(['原卡', '定稿'])('MED-530 keeps a scene filter before the production basis %s', (basis) => {
  const plain = project(`第8集的第2包按${basis}拍成视频。`)
  const filtered = project(`第8集的第2包夜景按${basis}拍成视频。`)
  for (const state of [plain, filtered]) {
    expect(state.boundary?.slices).toEqual([{ episode: 8, unit: 'pack', include: [2], exclude: [] }])
  }
  expect(plain.conditions).toBeUndefined()
  expect(() => { assertVideoConditions(plain, secondPack) }).not.toThrow()
  expectUnverified(filtered)
})

it.each(['原卡', '定稿'])('MED-530 keeps the episode and action in a project title out of the order: %s', (basis) => {
  const title = `第9集按${basis}拍成视频，导演又改主意了`
  const state = project(`《${title}》，把第8集的两包按原卡生成视频，成片我自己审，整批不超过1元。`)
  const board = state.board
  expect(board).toMatchObject({ mode: 'execute', source: state.messageId, completeInput: true,
    terms: { title: title.normalize('NFKC'), batchCeiling: 100, missing: false },
    objects: { points: [{ unit: 'episode', values: [8], whole: true, negative: false }], counts: [{ unit: 'selected', value: 2 }] },
  })
  expect(state.conditions).toBeUndefined()
  if (!board) throw new Error('Expected an episode order')
  expect(resolveBoard(board, owner, 17, cards)).toMatchObject({
    inventory: [[92, 24]], completeInput: true, boundary: { source: state.messageId, project: 17, batchCeiling: 100,
      slices: [{ episode: 8, unit: 'episode', include: [1, 2], exclude: [] }] },
  })
  expect(resolveBoard(board, owner, 17, cards.filter(card => card.id !== 24))).toBeUndefined()
})

it.each([
  { instruction: '把第8集的两包抓紧做成视频，整集三包。', counts: [2, 3] },
  { instruction: '把第8集的分镜一口气都生成视频，整集三包。', counts: [3] },
])('MED-530 never uses pace to settle a conflicting quantity: $instruction', ({ instruction, counts }) => {
  const state = project(instruction)
  const board = state.board
  if (!board) throw new Error('Expected a counted order')
  expect(board.objects.counts).toEqual(counts.map(value => ({ unit: 'selected', value })))
  expect(resolveBoard(board, owner, 17, cards)).toBeUndefined()
  expectUnverified(state)
})
