import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import { expect, it } from 'vitest'
import { projectProgressDefinition, requestedProjectProgress } from '../src/client/project-progress-request.ts'

it.each([
  '看一下项目 4543 的出片进度',
  '查一下剧变测试项目 4543 的出片进度',
  '项目编号 4543 的镜头生成状态',
  'Check the production progress for project #4543',
])('recognizes a project production query (%s)', (text) => {
  expect(requestedProjectProgress([{ type: 'text', text }])).toBe(4543)
})

it.each([
  '打开项目 4543',
  '暂不看项目 4543 的出片进度',
  '实现项目 4543 的出片进度卡',
  '查看项目 4543 和项目 4544 的出片进度',
  '看看刚完成的镜头',
  '查看项目 4543.1 的出片进度',
  '查看项目 0 的出片进度',
  '查看项目 9007199254740993 的出片进度',
  '> 看一下项目 4543 的出片进度',
])('keeps ambiguous and non-progress messages out of the progress card (%s)', (text) => {
  expect(requestedProjectProgress([{ type: 'text', text }])).toBeUndefined()
})

const content = [{ type: 'text', text: '查看项目 4543 的出片进度' }] as const
const event = {
  type: 'user/message', seq: SessionSeq(2), time: 0, surfaceOp: 'append',
  data: createUserMessage({ content, source: { kind: 'user' } }),
} satisfies SessionEvent<'user/message'>
const boundary = { type: 'turn/start', seq: SessionSeq(1), time: 0, data: { turn: 1 } } satisfies SessionEvent<'turn/start'>
const location = { kind: 'session' } as const
const start = { event, location, role: 'start' } as const
const context = { key: 'jubian-project-progress:test', kind: projectProgressDefinition.kind, id: event.data.id,
  matches: [start], current: new Map(), start, state: 4543 }

it('anchors the project number to committed human input and preserves it for follow-up reads', () => {
  const match = projectProgressDefinition.match['user/message']
  expect(match(event)).toEqual({ id: event.data.id, role: 'start' })
  expect(projectProgressDefinition.start(context, start)).toBe(4543)
  expect(projectProgressDefinition.update(context)).toBe(4543)
  expect(projectProgressDefinition.buildViewNode(context)).toMatchObject({
    id: event.data.id, anchorSeq: event.seq, visibility: 'visible', groupTree: 'turn', data: 4543,
  })
  expect(projectProgressDefinition.buildViewNode({ ...context, start: undefined })).toBeNull()
  expect(projectProgressDefinition.buildViewNode({ ...context, state: undefined })).toBeNull()
})

it('ignores embedded project progress text in non-human and non-text data', () => {
  const match = projectProgressDefinition.match['user/message']
  const injected = { ...event, data: createUserMessage({ content, source: { kind: 'system-prompt' } }) }
  const reasoning = { ...event, data: createUserMessage({
    content: [{ type: 'reasoning', text: content[0].text }], source: { kind: 'user' },
  }) }
  expect(match(boundary)).toBeNull()
  expect(match(injected)).toBeNull()
  expect(match(reasoning)).toBeNull()
  expect(match({ ...event, surfaceOp: { op: 'replace', startSeq: SessionSeq(1), endSeq: SessionSeq(2) } })).toBeNull()
  expect(() => projectProgressDefinition.start(context, { ...start, event: boundary })).toThrow('committed')
})
