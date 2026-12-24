import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { paidVideoIntent } from '../src/video-intent.ts'

function project(text: string) {
  const session = Session.create(SessionId('object-consumption'))
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  session.append('user/message', message, { surfaceOp: 'append' })
  return paidVideoIntent.stateSchema.parse(session.snapshotEvents().reduce<ReturnType<typeof paidVideoIntent.apply>>(
    (state, event) => paidVideoIntent.apply(state, event), paidVideoIntent.init(session.header, session.inheritedEventCount)))
}

it.each([
  ['给第8集（P1、P2）做视频。', 8, [1, 2]],
  ['麻烦把第11集的P1跟P3这两包一起发去生成视频。', 11, [1, 3]],
] as const)('MED-486 preserves only the selected packs in %s', (text, episode, include) => {
  const current = project(text)
  expect(current.conditions).toBeUndefined()
  expect(current.boundary?.slices).toEqual([{ episode, unit: 'pack', include, exclude: [] }])
})

it.each([
  '给第8集（P1、P2）靠窗的做视频。',
  '把第8集夜景交给剧变出片。',
  '第11集的头尾两张有小王的做成视频。',
  '麻烦把第11集的P1跟P3这三包一起发去生成视频。',
])('MED-486 keeps an unresolved selection in %s', (text) => {
  const current = project(text)
  expect(current.conditions?.include).toEqual({ source: current.messageId, clause: 1 })
})

it('MED-486 retains a separate order constraint on exact packs', () => {
  const current = project('给第8集（P1、P2）倒序做视频。')
  expect(current.conditions?.order).toEqual({ source: current.messageId, clause: 1, kind: 'unresolved' })
  expect(current.boundary?.slices).toEqual([{ episode: 8, unit: 'pack', include: [1, 2], exclude: [] }])
})
