import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-working-directory'
import { expect, it, onTestFinished } from 'vitest'
import { actionState, paidVideoIntent } from '../src/video-intent.ts'

async function conversation() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  const projection = await ctx.sessionProjections.register(paidVideoIntent)
  const session = ctx.sessions.create(undefined, { meta: { cwd: tmpdir() } })
  return (text: string) => {
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
      { surfaceOp: 'append' })
    return projection.stateOf(session)
  }
}

const request = '请生成第8到9集视频，本批最多5元，不用第8集P2。'
const report = '进度怎么样，麻烦你汇报一下。'

it.each([report, '已经做完多少集了？告诉我一下。', '还剩几集？给我汇报下。'])(
  'binds a separate report to the same capped assignment without requesting it again: %s', async (text) => {
    const say = await conversation()
    expect(say(text)).toMatchObject({ messageId: null, grantId: null, grant: null })
    const assigned = say(request)
    expect(assigned.board).toMatchObject({ mode: 'execute', terms: { batchCeiling: 500 } })
    expect(assigned.grantId).toBe(assigned.messageId)
    const pinned = say(text)
    expect(pinned).toStrictEqual({ ...assigned, requireOriginalProject: true })
    expect(say(text)).toBe(pinned)
    expect(say('现在还剩多少集？')).toBe(pinned)
  })

it.each([
  '方便告诉我一下，现在还有多少没做完吗？', '我刚回到电脑前，麻烦汇报下这批视频的进展。',
  '进度如何？还剩几集？', '进度如何，我刚刚回到电脑前。', '进度如何，原计划不用改。', '进度如何？我就随口问一下。',
])('keeps an ordinary question or aside unchanged: %s', async (text) => {
  const say = await conversation()
  const assigned = say('请按剧本生成第5到6集视频。')
  expect(assigned.boundary?.slices.map(row => row.episode)).toEqual([5, 6])
  expect(say(text)).toBe(assigned)
})

it.each(['进度如何，只跟我汇报。', '还剩几集？给我汇报下。先暂停。', '换到项目91。'])(
  'does not renew the original instruction after %s', async (change) => {
    const say = await conversation()
    const assigned = say('请按剧本生成第5到6集视频。')
    expect(actionState(assigned).grant).toMatchObject({ only: [5, 6] })
    const changed = say(change)
    expect(changed.messageId).not.toBe(assigned.messageId)
    expect(changed.grantId).not.toBe(assigned.grantId)
    expect(changed.boundary).toBeUndefined()
    expect(changed.board?.mode).not.toBe('execute')
    expect(actionState(changed).grant).toBeNull()
    expect(changed.requireOriginalProject).toBeUndefined()
    expect(say(report)).toBe(changed)
  })
