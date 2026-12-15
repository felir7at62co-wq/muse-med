/** Detect per-revision production mode from current, local human input only. */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { expect, it } from 'vitest'
import { continuesUnattendedProduction, requestsUnattendedProduction } from '../src/unattended-production.ts'

it.each([
  ['请从主会话派发一个无人值守制作任务，把《样例剧》第10集从定稿做到可交付。只做第10集，别重做前9集，不要开始第11集。', true],
  ['请启动一次无人值守制作。使用原预览，查原订单。', true],
  ['帮我做一项无人值守制作任务', true],
  ['无人值守生成第11集', true],
  ['无人值守生成《雪夜拾金》第11集', true],
  ['用 HappyWan 480p 无人值守生成第45至46集。', true],
  ['按默认交付标准，用 HappyWan 480p 无人值守做完这部剧第44～46集，每集预算30元，无需转高清。', true],
  ['按剧本从第44集做到第46集，用 HappyWan 480p 无人值守制作，单集预算30元，交付成片和草稿。', true],
  ['请手动制作第10集，遇到问题先问我。', false],
  ['请解释“派发一个无人值守制作任务”是什么意思。', false],
  ['“请派发无人值守制作任务”，这是同事的建议。', false],
  ['先不要派发无人值守制作任务。', false],
  ['请派发无人值守制作任务，但不要真的开始。', false],
  ['请派发无人值守制作任务，先只做预览。', false],
  ['请派发无人值守制作任务？', false],
  ['生成第11集', false],
  ['无人值守生成第11集，但只做预览。', false],
  ['无人值守生成第11集，先只给我报价。', false],
  ['请启动一次无人值守制作，能先看看效果吗？', false],
  ['无人值守生成第11集，不过先不要提交订单。', false],
  ['无人值守生成第11集，但不要扣费', false],
  ['无人值守生成第11集，暂时只要预览', false],
  ['无人值守生成第11集，先仅提供免费预览。', false],
  ['请启动一次无人值守制作，先只看预算。', false],
  ['请启动一次无人值守制作。只做第11集，预算30元。', true],
  ['无人值守生成第11集但先别扣钱', false],
  ['无人值守生成第11集：未确认前不允许付费', false],
  ['无人值守生成第11集，禁止收费。', false],
  ['无人值守生成第11集，先不要产生任何费用', false],
  ['无人值守生成第11集，等我确认后再下单', false],
  ['无人值守生成第11集，免费的部分先做', false],
  ['启动无人值守制作任务，先不要生成视频', false],
  ['启动无人值守制作任务，暂时只需要一个预览', false],
  ['请启动无人值守制作任务：禁止动用余额', false],
  ['启动无人值守制作任务，先给我看看预览就行', false],
  ['无人值守生成第11集，不要重复扣费', true],
  ['无人值守生成第11集，其他集先别做', true],
  ['用 HappyWan 480p 无人值守生成第11集？', false],
  ['“无人值守生成第11集”，请解释这个例子。', false],
] as const)('checks the exact human scope: %s', (text, expected) => {
  expect(requestsUnattendedProduction(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })))
    .toBe(expected)
})

it('ignores schedule and cross-owner messages even when the text is an explicit command', () => {
  const content = [{ type: 'text', text: '请派发无人值守制作任务。' }] as const
  const principal = { kind: 'owner' } as const
  const rpcId = brandString<SessionRequestId>('rpc-guest')
  expect(requestsUnattendedProduction(createUserMessage({ source: { kind: 'schedule' }, content }))).toBe(false)
  expect(requestsUnattendedProduction(createUserMessage({ source: { kind: 'user', rpcId, principal }, content }))).toBe(false)
  expect(requestsUnattendedProduction(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'reasoning', text: content[0].text }] })))
    .toBe(false)
})

it('does not carry unattended mode into scheduled, cross-owner or multi-block continuations', () => {
  const content = [{ type: 'text', text: '继续制作' }] as const
  const principal = { kind: 'owner' } as const
  const rpcId = brandString<SessionRequestId>('rpc-guest')
  expect(continuesUnattendedProduction(createUserMessage({ source: { kind: 'user' }, content }))).toBe(true)
  expect(continuesUnattendedProduction(createUserMessage({ source: { kind: 'schedule' }, content }))).toBe(false)
  expect(continuesUnattendedProduction(createUserMessage({ source: { kind: 'user', rpcId, principal }, content }))).toBe(false)
  expect(continuesUnattendedProduction(createUserMessage({ source: { kind: 'user' }, content: [...content, { type: 'text', text: '先只做预览' }] })))
    .toBe(false)
})
