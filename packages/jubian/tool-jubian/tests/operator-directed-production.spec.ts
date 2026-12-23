import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { paidVideoIntent } from '../src/video-intent.ts'
import { resolveBoard } from '../src/board-intent.ts'
import { videoProposalHasOtherPurpose } from '../src/operator-boundary.ts'

const header = Session.create(SessionId('directed-production')).header

function instruction(text: string, delegated = false) {
  const source = delegated ? { kind: 'user', principal: { kind: 'test-peer' } } as const : { kind: 'user' } as const
  const event: SessionEvent = { seq: SessionSeq(0), time: 0, type: 'user/message', surfaceOp: 'append',
    data: createUserMessage({ source, content: [{ type: 'text', text }] }) }
  const initial = paidVideoIntent.init({ ...header, cwd: process.cwd() }, SessionLogOffset(0))
  return paidVideoIntent.apply(initial, event)
}

function expectReadOnly(state: ReturnType<typeof instruction>) {
  expect(state.grant).toBeNull()
  expect(state.boundary).toBeUndefined()
  expect(state.evidence?.relations).toBeUndefined()
  expect(state.board?.mode).not.toBe('execute')
}

const episode = (value: number) => ({ episode: value, unit: 'episode', include: [], exclude: [] })

it.each([
  ['第26和28集的视频都交给你做。', [26, 28]],
  ['第26至28集的视频交给你来做。', [26, 27, 28]],
  ['第26至28集的全部视频交给你做。', [26, 27, 28]],
  ['第26至28集的视频全都交给你来制作。', [26, 27, 28]],
  ['第26和第28集视频都由你来生成。', [26, 28]],
  ['第26到28集视频交给你都做。', [26, 27, 28]],
  ['第26到28集做成视频交给你来。', [26, 27, 28]],
  ['第26和28集的视频都交给你做，字幕留给我。', [26, 28]],
  ['第26集视频交给你做。', [26]],
  ['第26集做成视频交给你来。', [26]],
] as const)('keeps the exact operands of a directed production: %s', (text, selected) => {
  const state = instruction(text)
  expect(state.grant).toBeNull()
  expect(state.boundary?.source).toBe(state.messageId)
  expect(state.boundary?.slices).toEqual(selected.map(episode))
})

it('retains an excluded episode and the ceiling together', () => {
  const state = instruction('第26到28集的视频都交给你生成，第27集除外，预算不超过2元。')
  expect(state.boundary).toMatchObject({ heldEpisodes: [27], ceiling: 200 })
  expect(state.boundary?.slices).toEqual([episode(26), episode(28)])
})

it('distinguishes the production predicate from the recipient of a finished asset', () => {
  const subject = '第26至28集的视频都交给'
  expect(videoProposalHasOtherPurpose([subject + '你来制作'])).toBe(false)
  expect(videoProposalHasOtherPurpose([subject + '你同事制作'])).toBe(true)
  expect(videoProposalHasOtherPurpose([subject + '你转发'])).toBe(true)
})

it('does not remove model and resolution settings when resolving the actor', () => {
  const state = instruction('第26至28集视频都交给你制作，用demo9/720p。')
  expect(state.boundary).toMatchObject({ modelId: 'demo9', resolution: '720p' })
  expect(state.boundary?.slices).toEqual([episode(26), episode(27), episode(28)])
})

it('preserves explicit pack labels on every assigned episode', () => {
  const state = instruction('第26至28集第2包视频都交给你做。')
  expect(state.boundary?.slices).toEqual([26, 27, 28].map(value => ({
    episode: value, unit: 'pack', include: [2], exclude: [],
  })))
})

it('keeps cardinality in the board resolver instead of selecting a label or the whole episode', () => {
  const state = instruction('第26集的两包视频交给你生成。')
  expect(state.grant).toBeNull()
  expect(state.boundary).toBeUndefined()
  expect(state.evidence?.relations).toBeUndefined()
  const board = state.board
  expect(board?.objects.counts).toEqual([{ unit: 'selected', value: 2 }])
  if (!board) throw new Error('Missing count evidence')
  const cards = [1, 2, 3].map(pack => ({
    id: 2000 + pack, scriptId: 75, episodeId: 526, episodeCount: 26, sortOrder: pack, storyboardName: `EP26-P${pack}`,
  }))
  const resolve = (size: number) => resolveBoard(board, 'owner', 75, cards.slice(0, size))
  expect(resolve(1)).toBeUndefined()
  expect(resolve(2)?.boundary.slices).toEqual([{ ...episode(26), include: [1, 2] }])
  expect(resolve(3)).toBeUndefined()
})

it.each([
  '第26到28集的视频都交给你同事制作。',
  '第26到28集的视频都交给你生成，制作交给小张。',
  '第26到28集的视频都交给你生成，视频由同事做。',
  '“第26到28集的视频都交给你生成。”是他说的。',
  '例如，第26到28集的视频都交给你生成。',
  '第26到28集的视频都交给你做吧？',
  '第26到28集的视频都交给你。',
  '第26到28集做成视频交给你。',
  '第26到28集的成片转交给你。',
  '把第26到28集的旧视频都交给你生成。',
  '第26到28集的视频都交给你转发。',
  '第26到28集的视频都交给你转高清。',
  '第26到28集的视频都交给你做剪辑。',
  '第26到28集的视频都交给你生成，你只做音乐。',
  '第26到28集的视频都交给你生成，先不要生成。',
  '第26到28集的视频都交给你生成，如果审核通过。',
  '第26到28集的视频都交给你来做，先做字幕再下单。',
  '第26到28集的视频都交给你来做，保留前半段。',
  '第26到28集的视频都交给你生成，先暂停。',
  '第26到28集的视频都交给你生成，先别下单。',
  '第26到28集的视频都交给你生成，先报个价。',
  '第26到28集的视频都交给你生成，估个价。',
  '第26到28集的视频都交给你生成，我只要已有素材。',
  '第26集的两包都交给你做。',
  '两集视频都交给你生成。',
  '3集视频都交给你做。',
  '第26到28集这两集视频都交给你生成。',
])('does not turn an unverified handoff into an order: %s', (text) => {
  expectReadOnly(instruction(text))
})

it('requires the native operator even for an otherwise complete assignment', () => {
  expectReadOnly(instruction('第26至28集的视频全都交给你来制作。', true))
})

it.each([
  ['第34集的视频你来做，辛苦你了。', [34]],
  ['多谢啦，第34和36集的视频都交给你生成。', [34, 36]],
  ['同事已经准备好素材了。第34和第36集的视频全都交给你生成。', [34, 36]],
  ['场景素材已经准备好了，第34到36集的视频交给你做，第35集除外。', [34, 36]],
  ['第34到36集的视频都交给你生成，第35集暂缓，素材准备好了。', [34, 36]],
] as const)('resolves the addressed work without adopting an adjacent episode: %s', (text, selected) => {
  const state = instruction(text)
  expect(state.grant).toBeNull()
  const cards = [33, 34, 35, 36, 37].map(value => ({
    id: 900 + value, scriptId: 50, episodeId: 100 + value, episodeCount: value, sortOrder: 1, storyboardName: `EP${value}-P1`,
  }))
  const match = state.board?.mode === 'execute' ? resolveBoard(state.board, 'owner', 50, cards) : undefined
  const scope = state.boundary ?? match?.boundary
  expect(scope?.source).toBe(state.messageId)
  expect(scope?.slices.map(row => row.episode)).toEqual(selected)
  if (state.board) expect(resolveBoard(state.board, 'owner', 51, cards)).toBeUndefined()
})

it('preserves the explicit ceiling when a completed asset report accompanies production', () => {
  const state = instruction('角色参考图已经准备好了，第34到36集的视频都交给你生成，预算不超过3元。')
  expect(state.grant).toBeNull()
  expect(state.boundary?.ceiling ?? state.board?.terms.ceiling).toBe(300)
})

it.each([
  '第34到36集的视频都交给你来制作，生成交给小赵。原卡不用重建。',
  '第35集同事已出片，第34到36集的视频交给你生成，制作另交给小赵。',
  '第34到36集的视频都由你生成，素材准备好了，制作由同事负责。',
  '制作交给同事，第34集的视频你来做，多谢了。',
  '第34到36集的视频都由你生成，请转发成片。',
  '第34到36集的视频都由你生成，素材准备好再做。',
  '第34到36集的视频交给你生成，辛苦了，先不要生成。',
  '第34集的视频你来做，素材还没准备好。',
  '第34集的视频你来做，先给我报价。',
  '第34集的视频你来做，辛苦了，只做后半段。',
])('does not drop another maker, delivery or a restriction: %s', (text) => {
  expectReadOnly(instruction(text))
})

it('keeps a paused handoff read-only through asides and scopes a new episode separately', () => {
  const active = instruction('第34到36集的视频都交给你生成。')
  expect(active.boundary?.slices).toEqual([34, 35, 36].map(episode))
  const follow = (previous: typeof active, seq: number, text: string) => paidVideoIntent.apply(previous, {
    seq: SessionSeq(seq), time: seq, type: 'user/message', surfaceOp: 'append',
    data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
  })
  const stopped = follow(active, 1, '暂停。')
  expect(stopped.interrupted).toBe(true)
  expectReadOnly(stopped)
  for (const text of ['辛苦了。', '素材准备好了。', '进度怎样？']) {
    expectReadOnly(follow(stopped, 2, text))
  }
  const fresh = follow(stopped, 2, '第37集的视频交给你生成。')
  expect(fresh.grant).toBeNull()
  expect(fresh.boundary).toBeUndefined()
  expect(fresh.evidence?.relations).toBeUndefined()
  expect(fresh.board?.mode).toBe('execute')
  if (!fresh.board) throw new Error('Missing independent episode evidence')
  const cards = [34, 35, 36, 37, 38].map(value => ({
    id: 2000 + value, scriptId: 75, episodeId: 500 + value, episodeCount: value, sortOrder: 1, storyboardName: `EP${value}-P1`,
  }))
  const resolved = resolveBoard(fresh.board, 'owner', 75, cards)
  expect(resolved?.boundary.slices).toEqual([{ ...episode(37), include: [1] }])
  expect(resolved?.boundary.source).toBe(fresh.messageId)
  expect(resolved?.boundary.source).not.toBe(active.messageId)
})

function productionTurns(text: string) {
  const preview = instruction('只准备这批卡的预览，暂时不提交。')
  expectReadOnly(preview)
  const next = paidVideoIntent.apply(preview, {
    seq: SessionSeq(1), time: 1, type: 'user/message', surfaceOp: 'append',
    data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
  })
  return [instruction(text), next]
}

it.each([
  ['我来统一验收', [51, 52, 53], undefined],
  ['成片统一由我验收', [51, 52, 53], undefined],
  ['我来负责终审', [51, 52, 53], undefined],
  ['我统一剪辑', [51, 52, 53], undefined],
  ['剪辑我来负责', [51, 52, 53], undefined],
  ['我来统一验收，预算不超过2元，第52集除外', [51, 53], 200],
] as const)('separates finishing from production with or without a prior preview: %s', (role, selected, ceiling) => {
  const cards = [50, 51, 52, 53, 54].map(value => ({
    id: 900 + value, scriptId: 50, episodeId: 100 + value, episodeCount: value, sortOrder: 1, storyboardName: `EP${value}-P1`,
  }))
  for (const state of productionTurns('第51到53集的视频都交给你生成，' + role + '。')) {
    expect(state.grant).toBeNull()
    const match = state.board?.mode === 'execute' ? resolveBoard(state.board, 'owner', 50, cards) : undefined
    const scope = state.boundary ?? match?.boundary
    expect(scope?.source).toBe(state.messageId)
    expect(scope?.slices.map(row => row.episode)).toEqual(selected)
    expect(scope?.ceiling).toBe(ceiling)
  }
})

it.each([
  '制作交给小周',
  '我来统一生成',
  '先给我验收',
  '我来验收后再下单',
  '我来统一验收，制作交给同事',
  '我来统一验收，先停下',
  '我来统一转发成片',
  '第52集我来生成',
  '我只让你剪辑',
  '我来统一验收，先给我报价',
])('preserves a maker conflict or prerequisite across preview history: %s', (role) => {
  for (const state of productionTurns('第51到53集的视频都交给你生成，' + role + '。')) expectReadOnly(state)
})
