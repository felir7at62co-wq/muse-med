/** Detect per-revision production mode from current, local human input only. */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { expect, it } from 'vitest'
import { requestsUnattendedProduction } from '../src/unattended-production.ts'

it.each([
  ['请从主会话派发一个无人值守制作任务，把《样例剧》第10集从定稿做到可交付。只做第10集，别重做前9集，不要开始第11集。', true],
  ['请启动一次无人值守制作。使用原预览，查原订单。', true],
  ['帮我做一项无人值守制作任务', true],
  ['请手动制作第10集，遇到问题先问我。', false],
  ['请解释“派发一个无人值守制作任务”是什么意思。', false],
  ['“请派发无人值守制作任务”，这是同事的建议。', false],
  ['先不要派发无人值守制作任务。', false],
  ['请派发无人值守制作任务，但不要真的开始。', false],
  ['请派发无人值守制作任务，先只做预览。', false],
  ['请派发无人值守制作任务？', false],
] as const)('checks the exact human scope: %s', (text, expected) => {
  expect(requestsUnattendedProduction(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })))
    .toBe(expected)
})

it('ignores schedule and cross-owner provenance even when the text is an explicit command', () => {
  const content = [{ type: 'text', text: '请派发无人值守制作任务。' }] as const
  const principal = { kind: 'owner' } as const
  const rpcId = brandString<SessionRequestId>('rpc-guest')
  expect(requestsUnattendedProduction(createUserMessage({ source: { kind: 'schedule' }, content }))).toBe(false)
  expect(requestsUnattendedProduction(createUserMessage({ source: { kind: 'user', rpcId, principal }, content }))).toBe(false)
  expect(requestsUnattendedProduction(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'reasoning', text: content[0].text }] })))
    .toBe(false)
})
