import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { episodeOrder } from '../src/episode-order.ts'
import { actionState, paidVideoIntent } from '../src/video-intent.ts'

type Intent = ReturnType<typeof paidVideoIntent.apply>
const original = '请生成第8到10集视频。'
const assigned = '第8到第10集的视频都交给你生成。'

function conversation() {
  const session = Session.create(SessionId('boundary-intersection'))
  let state: Intent = paidVideoIntent.init({ ...session.header, cwd: process.cwd() }, session.inheritedEventCount)
  return (text: string) => {
    const data = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const event = session.append('user/message', data, { surfaceOp: 'append' })
    state = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(paidVideoIntent.apply(state, event))))
    return state
  }
}

function expectNoOrder(state: Intent) {
  expect(state.boundary).toBeUndefined()
  expect(state.board).toBeUndefined()
  expect(actionState(state).grant).toBeNull()
}

it('MED-463 final review does not authorize a readable interval beyond the board limit', () => {
  const review = '，每集预算2元，成片我自己审。'
  const accepted = conversation()('请生成第8至第507集视频' + review)
  expect(accepted.board).toEqual({
    source: accepted.messageId, mode: 'execute', terms: { missing: false, episodeCeiling: 200 },
    objects: { counts: [], points: [
      { unit: 'episode', values: Array.from({ length: 500 }, (_, offset) => 8 + offset), whole: true, negative: false },
    ] },
  })
  const oversized = '请生成第8至第508集视频'
  expect(episodeOrder(oversized)).toEqual({ kind: 'episodes', first: 8, last: 508, pack: null })
  expectNoOrder(conversation()(oversized + review))
})

it('MED-463 expands a continuous run once and refuses a conflicting endpoint', () => {
  const order = conversation()('这次从第8集开始，连续两集都生成视频，剪辑另有人做。')
  expect(order.board?.objects).toEqual({
    points: [{ unit: 'episode', values: [8, 9], negative: false, whole: true }], counts: [],
  })
  expectNoOrder(conversation()('这次从第8集开始，连续两集到第10集生成视频，剪辑另有人做。'))
})

it.each(['每集预算降至0.25元，超过不要下单。', '第8到10集改由同事生成，我负责审核。'])(
  'MED-463 does not restore the reviewed order after %s', (change) => {
    const say = conversation()
    const request = say('请生成第8至第10集视频，每集预算2元，成片我自己审。')
    expect(request.board).toMatchObject({ mode: 'execute', terms: { episodeCeiling: 200 } })
    expectNoOrder(say(change))
    const status = say('现在做到哪了？')
    expect(status.interrupted).toBe(true)
    expectNoOrder(status)
  })

it.each(['跳过第8和10集，现在只生成第9集的视频', '现在只生成第9集的视频，第8和10集不要做视频'])(
  'MED-463 keeps the same assigned episode regardless of exclusion position: %s', (revision) => {
    const say = conversation()
    const prior = say(assigned)
    const next = say('改一下范围，' + revision + '。')
    expect(next.scopeSourceId).toBe(prior.messageId)
    expect(next.requireOriginalProject).toBe(true)
    expect(next.excluded).toEqual([8, 10])
    expect(next.boundary).toEqual({
      source: next.messageId, heldEpisodes: [8, 10], missing: false,
      slices: [{ episode: 9, unit: 'episode', include: [], exclude: [] }],
    })
    expect(actionState(next).grant).toMatchObject({ only: [9], actionOnly: true, packOrderId: next.messageId })
  })

it.each(['跳过第9集，生成第8和10集视频', '生成第8和10集视频，跳过第9集'])(
  'MED-463 keeps a hole in a live range across a status question: %s', (revision) => {
    const say = conversation()
    const prior = say(original)
    const next = say('改一下范围，' + revision + '。')
    expect(next.boundary?.choiceRound).toBe(prior.messageId)
    expect(next.boundary?.slices.map(slice => slice.episode)).toEqual([8, 10])
    expect(next.excluded).toEqual([9])
    expect(actionState(say('进度如何？')).grant).toMatchObject({ first: 8, last: 10, only: [8, 10], packOrderId: next.messageId })
    expectNoOrder(say('全部暂停。'))
    expectNoOrder(say('进度如何？'))
  })

it.each([
  '请生成第9集视频，请生成第10集视频，第8集剩下的都不要做',
  '请生成第9集，第8和10集剩下的都不要做',
  '第9集的参考视频，第8和10集剩下的都不要做',
  '现在只生成第9集的视频，第8和10集不要做字幕',
  '跳过第9集，生成第8到10集视频',
])('MED-463 rejects incomplete, competing or mismatched partitions: %s', (revision) => {
  const say = conversation()
  say(original)
  const next = say('改一下范围，' + revision + '。')
  expect(next.evidence?.missing).toEqual(['immediate_action'])
  expectNoOrder(next)
})

it('MED-463 distinguishes a video description from an order with the same episode and action roles', () => {
  const revise = (part: string) => {
    const say = conversation()
    say(original)
    return say('改一下范围，' + part + '，第8和10集剩下的都不要做。')
  }
  const description = revise('第9集生成的视频')
  const request = revise('生成第9集的视频')
  expect(description.evidence?.clauses[1]).toEqual({
    index: 2, roles: ['object', 'action'], objects: [{ unit: 'episode', values: [9], negative: false }],
  })
  expect(request.evidence?.clauses[1]).toEqual(description.evidence?.clauses[1])
  expectNoOrder(description)
  expect(request.excluded).toEqual([8, 10])
  expect(actionState(request).grant).toMatchObject({ only: [9], packOrderId: request.messageId })
})
