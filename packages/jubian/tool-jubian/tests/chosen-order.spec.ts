import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { boardRequest, resolveBoard } from '../src/board-intent.ts'
import { assertVideoConditions, retainVideoConditions } from '../src/video-conditions.ts'
import { paidVideoIntent, type VideoPaymentTarget } from '../src/video-intent.ts'

const owner = SessionId('chosen-order')

function project(text: string) {
  const header = { ...Session.create(owner).header, cwd: process.cwd() }
  const initial = paidVideoIntent.init(header, SessionLogOffset(0))
  const data = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const current = paidVideoIntent.apply(initial, { seq: SessionSeq(0), time: 0, type: 'user/message', surfaceOp: 'append', data })
  expect(current.messageId).toBe(data.id)
  return { ...paidVideoIntent.stateSchema.parse(current), messageId: data.id }
}

const target: VideoPaymentTarget = { projectDir: process.cwd(), scriptId: 7, storyboardId: 84, episode: 8,
  providerEpisodeId: 410, pack: 2, orderedCards: [84, 37] }
const first = { id: 84, episode: 8 }
const next = { id: 37, episode: 8 }
const last = { id: 105, episode: 9 }
const reservation = { status: 'authorized' as const, reason: '', settledCents: 0, reservedCents: 0,
  chargedUnit: 'CNY', chargedAmount: '1.50' }
const sequenceError: unknown = expect.objectContaining({ reason: 'sequence_unverified' })

it.each(['只提交EP08-P1做视频就行', '只提交EP08-P1拍成视频'])('MED-418 binds the delivery predicate to the matching single pack only: %s', (text) => {
  const state = project(text)
  const { board, messageId } = state
  expect(board?.objects).toEqual({ points: [
    { unit: 'episode', values: [8], negative: false }, { unit: 'pack', values: [1], negative: false },
  ], counts: [] })
  expect(state.conditions).toBeUndefined()
  const spoken = project(text.replace('EP08-P1', '第8集P1'))
  expect(spoken.boundary?.slices).toEqual([{ episode: 8, unit: 'pack', include: [1], exclude: [] }])
  expect(spoken.conditions).toBeUndefined()
  const wrong = boardRequest('只提交第8集P2拍成视频', messageId, { round: null })
  expect(wrong?.objects.points[1]?.values).toEqual([2])
  const conflict = retainVideoConditions(text, messageId, { ...state, board: wrong })
  expect(conflict).toEqual({ include: { source: messageId, clause: 1 } })
  expect(() => { assertVideoConditions({ ...state, conditions: conflict }, target) })
    .toThrow(expect.objectContaining({ reason: 'object_filter_unverified' }))
  const grant = project('生成第8至9集。')
  expect(retainVideoConditions(text, grant.messageId, grant)).toEqual({ include: { source: grant.messageId, clause: 1 } })
})

it('MED-418 separates missing-only work from a content filter and a quote from a different subject', () => {
  const state = project('第8集按顺序生成视频')
  const fill = project('第8集只生成未生成的分镜卡视频')
  const { messageId } = fill
  expect(fill.boundary?.missing).toBe(true)
  const text = '第8集只制作没生成的'
  expect(retainVideoConditions(text, messageId, fill)).toBeUndefined()
  expect(retainVideoConditions(text, state.messageId, state)?.include).toEqual({ source: state.messageId, clause: 1 })
  expect(retainVideoConditions(text + '夜景镜头', messageId, fill)?.include).toEqual({ source: messageId, clause: 1 })
  const quote = project('第8集先只做报价')
  expect(quote.board).toMatchObject({ mode: 'select', inquiry: 'quote' })
  expect(quote.conditions).toBeUndefined()
  expect(retainVideoConditions('先只报价第9集的视频', quote.messageId, quote))
    .toEqual({ include: { source: quote.messageId, clause: 1 } })
})

it.each(['第9集', '第8集', '第10集', '第9集P1', '其余'])('MED-418 only de-duplicates the independently held episode: %s', (subject) => {
  const state = project('第8集按顺序生成视频,第9集别做')
  expect(state.boundary?.heldEpisodes).toEqual([9])
  const text = '请生成第8集视频,第9集交给同事,' + subject + ',跳过不生成'
  const exclude = { exclude: { source: state.messageId, clause: 4 } }
  expect(retainVideoConditions(text, state.messageId, state)).toEqual(subject === '第9集' ? undefined : exclude)
  const active = project('第8集按顺序生成视频')
  expect(retainVideoConditions(text, active.messageId, active)).toEqual({ exclude: { source: active.messageId, clause: 4 } })
})

it('MED-418 retains the unresolved part of a mismatched middle annotation or a filtered trailing total', () => {
  const span = project('给第8集只生成中间2包(P2、P1)的视频')
  expect(span.board?.objects.points[1]).toMatchObject({ unit: 'position', labels: [2, 1] })
  expect(span.conditions).toBeUndefined()
  for (const text of ['给第8集只生成中间3包(P2、P1、P4)的视频', '给第8集只生成中间2包(P2、P1)里有男主的视频']) {
    expect(retainVideoConditions(text, span.messageId, span)).toEqual({ include: { source: span.messageId, clause: 1 } })
  }
  const subject = '第8集P1和第9集P1,'
  const total = project(subject + '合计2张分镜卡都做成视频')
  expect(total.boundary?.slices.map(slice => [slice.episode, ...slice.include])).toEqual([[8, 1], [9, 1]])
  expect(total.conditions).toBeUndefined()
  for (const remainder of ['合计2张分镜卡只生成男主出镜的', '共3张分镜卡都做成视频', '其余2张分镜卡都做成视频']) {
    expect(retainVideoConditions(subject + remainder, total.messageId, total))
      .toEqual({ include: { source: total.messageId, clause: 2 } })
  }
})

it('MED-418 keeps the first order instruction until a stricter board or custom order appears', () => {
  const grant = project('生成第8至9集。')
  expect(grant.grant).toMatchObject({ kind: 'episodes', first: 8, last: 9, pack: null })
  const source = grant.messageId
  const series = retainVideoConditions('依次生成第8到9集视频,请按顺序', source, grant)
  expect(series).toEqual({ order: { kind: 'series', clause: 1, source } })
  const board = retainVideoConditions('依次生成第8到9集视频,按分镜顺序', source, grant)
  expect(board).toEqual({ order: { kind: 'board', clause: 2, source } })
  expect(retainVideoConditions('请按顺序', source, grant, board)).toEqual(board)
  expect(retainVideoConditions('请倒序', source, grant, board)).toEqual({ order: { kind: 'unresolved', clause: 1, source } })
})

it('MED-418 verifies the series receipt, every episode transition and the exact reservation in order', () => {
  const grant = project('生成第8至9集。')
  const source = grant.messageId
  const conditions = retainVideoConditions('依次生成第8到9集视频', source, grant)
  expect(conditions?.order?.kind).toBe('series')
  const check = (proposal: VideoPaymentTarget) => { assertVideoConditions({ ...grant, conditions }, proposal) }
  const checked = { source, operation: 'generate' as const, sequence: [first, next, last] }
  const batch = { ...target, checkedAction: checked, reservation, reservedCards: [84, 37, 105] }
  expect(() => { check(batch) }).not.toThrow()
  expect(() => { check({ ...target, reservedCards: [84] }) }).not.toThrow()
  expect(() => { check({ ...target, checkedAction: { ...checked, sequence: [first] }, reservation }) }).not.toThrow()
  for (const proposal of [
    { ...target, episode: null }, { ...target, storyboardId: 0 }, { ...target, reservedCards: [84, 37] },
    { ...batch, checkedAction: { ...checked, source: 'previous' } },
    { ...batch, checkedAction: { ...checked, sequence: [] } },
    { ...batch, checkedAction: { ...checked, sequence: [next, last] } },
    { ...batch, checkedAction: { ...checked, sequence: [{ ...first, episode: 9 }] } },
    { ...batch, checkedAction: { ...checked, sequence: [first, { ...next, episode: null }, last] } },
    { ...batch, checkedAction: { ...checked, sequence: [last, first, next] }, reservedCards: [105, 84, 37] },
    { ...batch, reservedCards: [37, 84, 105] },
  ]) expect(() => { check(proposal) }).toThrow(sequenceError)
})

it('MED-418 rejects a partial, reordered or unassigned board without confusing an expressly held episode', () => {
  const state = project('第8集按顺序生成视频,第9集别做')
  const board = boardRequest('请生成第8至9集的视频,第9集不做', state.messageId, { round: null })
  if (!board) throw new Error('Expected the bounded episode range')
  const rows = [first, next].map((card, index) => ({ id: card.id, scriptId: 7, episodeCount: card.episode, episodeId: 410,
    sortOrder: index + 1, storyboardName: index ? 'EP08-P1' : 'EP08-P2' }))
  const match = resolveBoard(board, owner, 7, rows)
  if (!match) throw new Error('Expected a complete inventory')
  expect(match.inventory).toEqual([[84, 37]])
  expect(board.objects.points.some(point => point.negative && point.values.includes(9))).toBe(true)
  const checkedAction = { match, source: state.messageId, operation: 'generate' as const, sequence: [first, next] }
  const action = { ...target, checkedAction }
  const active = { ...state, board }
  expect(() => { assertVideoConditions(active, action) }).not.toThrow()
  const unheld = boardRequest('请生成第8至9集的视频', state.messageId, { round: null })
  expect(unheld?.objects.points[0]?.values).toEqual([8, 9])
  expect(() => { assertVideoConditions({ ...active, board: unheld }, action) }).toThrow(sequenceError)
  const prior = { ...board, choice: { source: 'prior', objects: board.objects } }
  expect(() => { assertVideoConditions({ ...active, board: prior }, action) }).toThrow(sequenceError)
  for (const inventory of [[], [[]], [[37, 84]], [[84, 37], [105]]]) {
    expect(() => {
      assertVideoConditions(active, { ...action, checkedAction: { ...checkedAction, match: { ...match, inventory } } })
    }).toThrow(sequenceError)
  }
})
