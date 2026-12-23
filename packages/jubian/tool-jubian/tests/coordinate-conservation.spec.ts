import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { assertVideoConditions, retainVideoConditions } from '../src/video-conditions.ts'
import { paidVideoIntent } from '../src/video-intent.ts'

function project(text: string) {
  const session = Session.create(SessionId('coordinate-conservation'))
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  session.append('user/message', message, { surfaceOp: 'append' })
  const current = paidVideoIntent.stateSchema.parse(session.snapshotEvents().reduce<ReturnType<typeof paidVideoIntent.apply>>(
    (state, event) => paidVideoIntent.apply(state, event), paidVideoIntent.init(session.header, session.inheritedEventCount)))
  expect(current.messageId).toBe(message.id)
  return { current, source: message.id }
}

const packs = '麻烦把第11集的P1跟P3这2包1起发去生成视频'
const ends = '第11集的头尾2张做成视频'

it.each([
  [packs, '麻烦把第11集的P1跟P2这2包1起发去生成视频'],
  [packs, '麻烦把第11集的P1跟P3这3包1起发去生成视频'],
  [ends, '第12集的头尾2张做成视频'],
  [ends, '第11集的夜景和第12集做成视频'],
])('MED-493 refuses to reuse the operands of %s for %s', (instruction, changed) => {
  const { current, source } = project(instruction)
  expect(current.conditions).toBeUndefined()
  expect(retainVideoConditions(instruction, source, current)).toBeUndefined()
  const conditions = retainVideoConditions(changed, source, current)
  expect(conditions).toEqual({ include: { source, clause: 1 } })
  expect(() => {
    assertVideoConditions({ ...current, conditions }, {
      projectDir: process.cwd(), scriptId: 7, storyboardId: 81, episode: 11, providerEpisodeId: 410, pack: 1,
      orderedCards: [81, 82, 83],
    })
  }).toThrow(expect.objectContaining({ reason: 'object_filter_unverified' }))
})

it('MED-493 preserves the scene filter between a leading action and the selected pack', () => {
  const { current, source } = project('拍第8集的夜景P1做视频')
  expect(current.boundary?.slices).toEqual([{ episode: 8, unit: 'pack', include: [1], exclude: [] }])
  expect(current.conditions).toEqual({ include: { source, clause: 1 } })
})
