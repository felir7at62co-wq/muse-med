import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { actionState, paidVideoIntent } from '../src/video-intent.ts'

function conversation() {
  const id = SessionId('existing-intent')
  const session = Session.create(id, undefined, {
    id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false, cwd: join(tmpdir(), 'existing-intent'),
  })
  let state: ReturnType<typeof paidVideoIntent.apply> = paidVideoIntent.init(session.header, session.inheritedEventCount)
  return (text: string) => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    state = paidVideoIntent.apply(state, session.append('user/message', message, { surfaceOp: 'append' }))
    return state
  }
}

const bounded = '麻烦把第八集P2送去生成视频，这批上限6元'
const single = '请生成第3集的视频。'

it.each([
  '你继续做，我只想知道现在还差多少。', '你按原计划推进，我想了解已经完成了几成？',
  '这批钱一共花掉了多少？', '先前这批总共花出去多少元了？', '第1包的钱花了多少？',
  '截至目前合计多少钱了？', '之前的费用是多少？', '这一轮已经用掉多少钱？',
  '怎样了？', '还顺利吗？', '多久了？', '成片我来审核。', '我负责终审。', '后期交给我吧。',
  '字幕和配乐我自己来。', '剪辑这块我自己来处理。钱花了多少了？', '后期我自己做。', '我接手后期。',
])('keeps the owner and scope of an existing order only: %s', (question) => {
  for (const order of [single, '请生成第3到4集的视频。', '第3集第1到2包都生成视频。', bounded]) {
    const say = conversation()
    const active = say(order)
    expect(active.grantId).toBeTruthy()
    expect(active.grant || active.boundary).toBeTruthy()
    expect(say(question)).toBe(active)
  }
  const fresh = conversation()
  const first = fresh(question)
  expect(actionState(first).grant).toBeNull()
  expect(first.boundary).toBeUndefined()
  expect(first.board?.mode).not.toBe('execute')
  for (const [order, stop] of [[single, '先暂停，余下等我决定。'], [single, '暂停'], [bounded, '暂停']] as const) {
    const held = conversation()
    held(order)
    const paused = held(stop)
    expect(paused.interrupted).toBe(true)
    expect(held(question)).toBe(paused)
    expect(held('现在进度怎样？')).toBe(paused)
    expect(actionState(paused).grant).toBeNull()
    expect(paused.boundary).toBeUndefined()
    expect(paused.board?.mode).not.toBe('execute')
  }
})

it.each([
  '先看看情况', '先看看情况？', '我只看看情况。', '进度如何？先看看情况。', '你继续做，我先看看情况。',
  '问问进度，先只看看预览。', '你继续做，我只想知道现在还差多少。先暂停。',
  '你继续做，我想知道费用，预算加到8元。', '还顺利吗？没有我的确认不要提交。',
  '现在费用能不能少点？', '先等我看成片再做。', '我负责终审，视频剩下的交给我。',
  '视频和字幕我弄。', '我自己做视频和配乐。', '之前花了多少？换个项目。', '先停，等我验收。',
  '我没同意出片，进展如何？', '这批钱花了多少？超过5元就停。', '我来接手。',
  '我看看视频。', '进度怎么样？给我看看成片。', '我看成片。', '片和字幕我来。', '后期和片我来。',
  '我后期。', '后期我。', '我负责终审后再交付。', '我来处理字幕，别继续了。',
])('invalidates the previous executable action instead of assuming consent: %s', (message) => {
  const say = conversation()
  const prior = say(bounded)
  expect(prior.boundary).toMatchObject({ batchCeiling: 600, slices: [{ episode: 8, include: [2] }] })
  const after = say(message)
  expect(prior.boundary).toMatchObject({ batchCeiling: 600, slices: [{ episode: 8, include: [2] }] })
  expect(after.boundary).toBeUndefined()
  expect(actionState(after).grant).toBeNull()
  expect(after.board?.mode).not.toBe('execute')
  expect(say('进度如何？').boundary).toBeUndefined()
})

it.each([
  '前面制作的这条视频已经有结果了吗？',
  '按当前的进度还要等多长时间？',
  '从开工到目前总共支付了多少元？',
  '做到第几步了，给我报一下进展就好。',
  '现在还差几张？不用停，照先前的计划来。',
  '我只是想问问进度，余下的照旧推进。',
  '辛苦了，按已经定好的范围。',
  '我自己负责最后验收，你做着。',
  '字幕和配乐我自己来，无需等待我验收。',
])('keeps only the current task through a complete readback or independent finishing duty: %s', (message) => {
  for (const order of [single, bounded, '请把第3至4集做成视频。']) {
    const say = conversation()
    const active = say(order)
    expect(active.grantId).toBeTruthy()
    expect(say(message)).toBe(active)
    const stopped = say('暂停制作。')
    expect(stopped).not.toBe(active)
    for (const state of [stopped, say(message), say('现在进展如何？'), conversation()(message)]) {
      expect(actionState(state).grant).toBeNull()
      expect(state.boundary).toBeUndefined()
      expect(state.evidence?.relations).toBeUndefined()
      expect(state.board?.mode).not.toBe('execute')
    }
  }
})

it.each([
  '前面提交的这条视频重做要多少钱？',
  '按现在的进度还需要多少钱？',
  '从开工到目前花了多少？先暂停。',
  '到哪一步了，先看看情况。',
  '收到，沿用另一部剧的范围。',
  '其余的交给同事生成，进度如何？',
  '已经完成几个包了？接下来只处理字幕。',
  '剩下的照常做，预算改为2元。',
  '你做着，我来负责剩下的视频。',
  '我自己负责最后验收，再决定要不要做。',
  '配乐我来，等我审片再下单。',
  '我来做字幕，不用等我审片，先别提交。',
  '我只是转述：照之前的安排来。',
  '我负责的那部分。',
])('does not read a changed or unresolved assignment as an aside: %s', (message) => {
  const say = conversation()
  const active = say(bounded)
  expect(active.boundary?.batchCeiling).toBe(600)
  for (const state of [say(message), say('目前进度怎么样？')]) {
    expect(state).not.toBe(active)
    expect(actionState(state).grant).toBeNull()
    expect(state.boundary).toBeUndefined()
    expect(state.evidence?.relations).toBeUndefined()
    expect(state.board?.mode).not.toBe('execute')
  }
})
