import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { paidVideoIntent } from '../src/video-intent.ts'

const directory = join(tmpdir(), 'review-project')
const file = join(directory, 'video_tasks', 'storyboard-203-0123456789ab.storyboard-native.prepared.json')

function replay() {
  const id = SessionId('continuation-invariants')
  const session = Session.create(id, [], { ...Session.create(id).header, cwd: directory })
  const current = () => paidVideoIntent.stateSchema.parse(session.snapshotEvents().reduce<ReturnType<typeof paidVideoIntent.apply>>(
    (state, event) => paidVideoIntent.apply(state, event), paidVideoIntent.init(session.header, session.inheritedEventCount)))
  const say = (text: string) => {
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }), { surfaceOp: 'append' })
    return current()
  }
  return { session, current, say }
}

it.each(['原轮', '旧轮', '缺调用'])('binds only a presentation with matching review evidence in %s', (variant) => {
  const { session, say, current } = replay()
  const prior = say('第8集先看预览。')
  const files = [{ path: file }]
  const callId = ToolCallId('review-card')
  session.append('turn/start', { turn: 1 })
  if (variant !== '缺调用') {
    session.append('tool/call', { name: 'present', arguments: JSON.stringify({ files }), callId, turn: 1, step: 1 })
  }
  if (variant === '旧轮') {
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 2 })
  }
  session.append('deliverables/presented', { turn: 1, callId, files })
  expect(current().verifiedReviewPaths).toEqual(variant === '原轮' ? [file] : undefined)
  const next = say('直接生成视频。')
  expect(next.grant).toBeNull()
  expect(next.board?.choice?.source).toBe(prior.messageId)
  expect(next.board?.reviewPaths).toEqual(variant === '原轮' ? [file] : [])
})

it.each(['只告诉我进度。', '仅汇报进度。'])('removes the active order for an explicit report restriction %s', (text) => {
  const { say } = replay()
  const task = say('请生成第12到14集视频。')
  expect(task.grantId).toBe(task.messageId)
  const stopped = say(text)
  expect(stopped).toMatchObject({ interrupted: true, grantId: null, grant: null })
  expect(stopped.board).toBeUndefined()
  expect(stopped.boundary).toBeUndefined()
})

it('keeps a capped assignment paused when a report replaces generation', () => {
  const { say } = replay()
  const task = say('请生成第8到9集视频，本批最多5元，不用第8集P2。')
  expect(task.board?.terms.batchCeiling).toBe(500)
  const stopped = say('只告诉我进度。')
  expect(stopped).toMatchObject({ interrupted: true, grantId: null, grant: null, pausedBudget: true })
  expect(say('跳过第8集P1。')).toMatchObject({ interrupted: true, grant: null, grantId: null })
})

it('keeps a stopped whole episode closed without explicit resumption', () => {
  const { say } = replay()
  say('请生成第12到14集视频。')
  const held = say('暂时都别做视频，等我说。')
  expect(held.stoppedOrder?.episodes).toContain(13)
  const next = say('请生成第13集视频。')
  expect(next).toMatchObject({ grant: null, interrupted: true, grantId: null })
  expect(next.board).toBeUndefined()
})

it.each(['请把第8集两个包都做成视频。', '生成第8集P1视频。'])('binds a new target after an initial hold to its own source %s', (text) => {
  const { say } = replay()
  say('暂时都别做视频，等我说。')
  const next = say(text)
  expect(next.grantId).toBe(next.messageId)
  expect(next.board?.source).toBe(next.messageId)
  expect(next.board?.objects.points[0]).toMatchObject({ unit: 'episode', values: [8], negative: false })
  expect(next.stoppedOrder).toBeUndefined()
})

it('keeps an independent order outside the previously paused missing-only episode', () => {
  const { say } = replay()
  expect(say('第8集只补没生成的包').boundary?.missing).toBe(true)
  expect(say('暂时都别做视频，等我说。').stoppedOrder).toMatchObject({ episodes: [8], fillOnly: true })
  const next = say('生成第9集P1视频。')
  expect(next.board?.objects.points).toMatchObject([{ unit: 'episode', values: [9] }, { unit: 'pack', values: [1] }])
  expect(next.board?.source).toBe(next.messageId)
  expect(next.grant).toBeNull()
})
