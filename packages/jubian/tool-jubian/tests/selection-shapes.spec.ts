import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { boardRequest, countedVideoHandoff, protectedEpisodeOrder, qualifiedPackOrder, reconciledOrder } from '../src/board-intent.ts'
import { paidVideoIntent } from '../src/video-intent.ts'

function assignment(text: string) {
  return protectedEpisodeOrder(text, 'operator', 'initial', true, true)
}

it.each([
  ['第8集的2包都交给你来拍成视频', '第8集的2包都你来拍成视频'],
  ['第8集的2包先委托MuSe负责制作视频', '先第8集的2包你来制作视频'],
  ['第8集的2包交由你按原分镜拍摄视频', '第8集的2包你来按原分镜拍摄视频'],
])('MED-453 keeps the original subject, timing and production words around one recipient: %s', (clause, request) => {
  expect(countedVideoHandoff(clause)).toBe(request)
})

it.each([
  '第8集的2包交给你再交给你拍成视频',
  '第8集的2包由你交给MuSe制作视频',
  '第8集的2包不要交给你拍摄视频',
  '第8集的2包交给你不要拍摄视频',
  '第8集的2包交给同事拍成视频',
])('MED-453 does not bind a repeated, negated or different recipient to a paid order: %s', (clause) => {
  expect(countedVideoHandoff(clause)).toBeUndefined()
  expect(boardRequest(clause, 'operator', { round: null })).toBeUndefined()
})

it.each(['P1和P2', 'P2至P4', '第2张'])('MED-440 cannot use %s as a single pack alias for one position', (alias) => {
  const text = '第8集第1张,具体是' + alias + ',请生成视频'
  expect(reconciledOrder(text, text, 'operator', null)).toBeUndefined()
})

it('MED-440 keeps the project and pack ceiling together without accepting a malformed price or project', () => {
  const order = (project: string, price: string) => qualifiedPackOrder(
    '项目' + project + ',第8集(EP08-P1)生成视频,这个包,预算' + price + '元', 'operator')
  expect(order('7', '1.25')).toEqual({
    source: 'operator', mode: 'execute', terms: { project: 7, batchCeiling: 125, missing: false },
    objects: { counts: [], points: [
      { unit: 'episode', values: [8], negative: false },
      { unit: 'pack', values: [1], negative: false },
    ] },
  })
  expect(order('9007199254740992', '1.25')).toBeUndefined()
  expect(order('7', '1.251')).toBeUndefined()
})

it.each(['第8集交给你生成视频', '第8集交给你,生成视频', '第8集交给MuSe,生成视频'])(
  'MED-440 preserves the next price and exclusion after the same handoff: %s', (handoff) => {
    const decision = assignment(handoff + ',本集最多2元,第9集不要动')
    expect(decision?.excluded).toEqual([9])
    expect(decision?.order).toMatchObject({
      source: 'operator', mode: 'execute', terms: { episodeCeiling: 200, missing: false },
      objects: { counts: [], points: [
        { unit: 'episode', values: [8], whole: true, negative: false },
        { unit: 'episode', values: [9], negative: true },
      ] },
    })
  })

it.each(['第8集交给你,第9集生成视频', '第8集交给同事,生成视频', '第8集交给你,生成视频,暂停'])(
  'MED-440 cannot combine distinct owners, episodes or a stop into a current assignment: %s', (text) => {
    expect(assignment(text)?.order).toBeUndefined()
  })

it.each([
  { text: '第8集交给你,生成视频,第9集已有成片,处理清晰度', active: 8, held: 9, index: 2 },
  { text: '不要生成第8集,只要高清,请生成第9集视频', active: 9, held: 8, index: 0 },
  { text: '请生成第9集视频,不要生成第8集,只要高清', active: 9, held: 8, index: 1 },
])('MED-440 keeps the original clause numbers for existing output: $text', ({ text, active, held, index }) => {
  const decision = assignment(text)
  expect(decision?.existingOutput?.episodes).toEqual(new Map([[index, held], [index + 1, held]]))
  expect(decision?.excluded).toEqual([held])
  expect(decision?.order?.objects.points).toEqual([
    { unit: 'episode', values: [active], whole: true, negative: false },
    { unit: 'episode', values: [held], negative: true },
  ])
})

it('MED-440 cannot generate the very episode reserved for HD work', () => {
  expect(assignment('不要生成第8集,只要高清,请生成第8集视频')).toEqual({})
})

it.each([
  { held: '前', original: '第7至8集', next: '第9至10集', selected: [9, 10], excluded: [7, 8] },
  { held: '后', original: '第9至10集', next: '第7至8集', selected: [7, 8], excluded: [9, 10] },
])('MED-440 verifies both sides of a four-episode partition: $held', ({ held, original, next, selected, excluded }) => {
  const decision = assignment(`这4集${held}1半交了,${original}的视频不要改,请生成${next}视频`)
  expect(decision?.excluded).toEqual(excluded)
  expect(decision?.order?.objects.points).toEqual([
    { unit: 'episode', values: selected, whole: true, negative: false },
    { unit: 'episode', values: excluded, negative: true },
  ])
})

it.each([
  ['第6集和第8集', '第9至10集'],
  ['第7至8集', '第10至11集'],
  ['第7至8集', '第9和第11集'],
])('MED-440 equal counts do not hide a gap inside or between %s and %s', (original, next) => {
  expect(assignment(`这4集前1半交了,${original}的视频不要改,请生成${next}视频`)).toEqual({})
})

it.each(['给第8集把夜景生成视频', '给第8集将夜景做成视频'])(
  'MED-440 keeps the fronted scene filter on the original user event: %s', (text) => {
    const header = { ...Session.create(SessionId('selection-shapes')).header, cwd: process.cwd() }
    const initial = paidVideoIntent.init(header, SessionLogOffset(0))
    const data = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const state = paidVideoIntent.apply(initial, { seq: SessionSeq(0), time: 0, type: 'user/message', surfaceOp: 'append', data })
    expect(state.boundary?.slices).toEqual([{ episode: 8, unit: 'episode', include: [], exclude: [] }])
    expect(state.conditions?.include).toEqual({ source: data.id, clause: 1 })
  })
