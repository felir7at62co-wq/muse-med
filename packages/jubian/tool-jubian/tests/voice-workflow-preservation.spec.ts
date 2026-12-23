import '../src/index.ts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { paidVideoIntent, actionState, productionInstruction } from '../src/video-intent.ts'
import { upscaleIntent } from '../src/upscale-intent.ts'

const work = '第1到34集按剧本做成视频，全部转高清。'
const sample = '从生成的模型里自己提取首个对白后 继续任务 电话音暂时可以做首个对白'
const header = { ...Session.create(SessionId('voice-workflow')).header, cwd: join(tmpdir(), 'voice-workflow-fixture') }

function conversation() {
  let video: ReturnType<typeof paidVideoIntent.apply> = paidVideoIntent.init(header, SessionLogOffset(0))
  let hd = upscaleIntent.init(header, SessionLogOffset(0))
  let seq = 0
  return (text: string, principal = false) => {
    const event: SessionEvent = { seq: SessionSeq(seq++), time: seq, type: 'user/message', surfaceOp: 'append',
      data: createUserMessage({ source: principal ? { kind: 'user', principal: { kind: 'fixture-peer' } } : { kind: 'user' },
        content: [{ type: 'text', text }] }) }
    video = paidVideoIntent.apply(video, event)
    hd = upscaleIntent.apply(hd, event)
    return { video, hd }
  }
}

it.each([
  sample,
  '从已生成的视频中截取第一个对白，之后继续原任务。电话音可以作为首个对白。',
  '电话声暂时可作为首个对白；从生成的回片里提取首个对白后继续任务。',
])('MED-238 retains both native selections for a voice sampling workflow: %s', (note) => {
  const say = conversation()
  const initial = say(work)
  expect(actionState(initial.video).grant).toMatchObject({ first: 1, last: 34 })
  expect(initial.hd.choice).toMatchObject({ output: true, slots: [{ episodes: Array.from({ length: 34 }, (_, index) => index + 1) }] })
  const after = say(note)
  expect(after.video, productionInstruction(note)).toBe(initial.video)
  expect(after.hd).toBe(initial.hd)
  const stopped = say('暂停制作，先不要提交。')
  expect(actionState(stopped.video).grant).toBeNull()
  expect(stopped.video).not.toMatchObject({ board: { mode: 'execute' } })
  expect(stopped.hd.choice).toBeFalsy()
  const later = say(note)
  expect(actionState(later.video).grant).toBeNull()
  expect(later.hd.choice).toBeFalsy()
})

it('MED-238 cannot establish a paid task through the sample note, a peer or an inactive preparation', () => {
  const say = conversation()
  const idle = say(sample)
  expect(actionState(idle.video).grant).toBeNull()
  expect(idle.video.clarify).toBe(false)
  expect(idle.hd.choice).toBeFalsy()
  const active = conversation()
  const initial = active(work)
  const peer = active(sample, true)
  expect(peer.video).toBe(initial.video)
  expect(peer.hd).toBe(initial.hd)
  const prepare = conversation()
  prepare('先准备第1到34集预览，不提交。')
  const after = prepare(sample)
  expect(actionState(after.video).grant).toBeNull()
  expect(after.hd.choice).toBeFalsy()
})

it.each([
  sample + '，全部暂停。',
  sample + '，这次只做声线。',
  sample + '，第8集不用生成。',
  sample + '，其他集先不做，只生成第9集。',
  sample + '，模型换成Seedance。',
  sample + '，项目改到另一个项目。',
  sample + '，总预算改成10元。',
  sample + '，交给同事做。',
  sample + '，首样听核以后才可以继续生成。',
  '同事说：' + sample,
  '只提取首个对白。',
  '等我确认声线后再继续任务。',
])('MED-238 does not retain the unchanged paid state for another operation: %s', (note) => {
  const say = conversation()
  const initial = say(work)
  const after = say(note)
  expect(after.video).not.toBe(initial.video)
  expect(after.hd).not.toBe(initial.hd)
})
