import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { actionState, contextPath, paidVideoIntent } from '../src/video-intent.ts'
import { recordUpscaleProject, upscaleIntent } from '../src/upscale-intent.ts'

const header = Session.create(SessionId('upscale-selection')).header
const pair = '请把第11集和第13集的原片转高清。'
const initial = () => upscaleIntent.init({ ...header, cwd: process.cwd() }, SessionLogOffset(0))

function turn(text: string, state = initial(), delegated = false) {
  const source = delegated ? { kind: 'user', principal: { kind: 'test-peer' } } as const : { kind: 'user' } as const
  const event: SessionEvent = { seq: SessionSeq(1), time: 0, type: 'user/message', surfaceOp: 'append',
    data: createUserMessage({ source, content: [{ type: 'text', text }] }) }
  return upscaleIntent.apply(state, event)
}

it('keeps an explicit HD selection distinct from the production list', () => {
  const current = turn('帮我生成第10集的视频，把第11集现有的视频转高清。')
  expect(current.choice?.slots).toMatchObject([{ episodes: [11], packs: [] }])
  expect(turn('现在进度怎么样？', current)).toBe(current)
  expect(turn(pair, current, true)).toBe(current)
})

it('retains the source turn when only one episode is withdrawn', () => {
  const current = turn(pair)
  const next = turn('第11集我自己转高清。', current)
  expect(next.choice?.slots).toMatchObject([{ episodes: [13] }])
  expect(next.choice?.source).toBe(current.choice?.source)
})

it('never restarts a stopped selection from a read or another principal', () => {
  const stopped = turn('全部暂停，不再提交。', turn(pair))
  expect(stopped.choice).toBeFalsy()
  expect(turn('目前进度怎么样？', stopped).choice).toBeFalsy()
  expect(turn(pair, stopped, true).choice).toBeFalsy()
})

it('joins a collective output operation only to the same native production turn', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'jubian-output-'))
  try {
    writeFileSync(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: 53 }))
    const event: SessionEvent = { seq: SessionSeq(1), time: 0, type: 'user/message', surfaceOp: 'append',
      data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第9到11集的视频，全部转高清。' }] }) }
    const selection = upscaleIntent.apply(upscaleIntent.init({ ...header, cwd }, SessionLogOffset(0)), event)
    const production = actionState(paidVideoIntent.apply(paidVideoIntent.init({ ...header, cwd }, SessionLogOffset(0)), event))
    expect(selection.choice?.slots).toMatchObject([{ episodes: [9, 10, 11] }])
    const receipt = contextPath(cwd, 'main', event.data.id) + '.upscale'
    recordUpscaleProject(cwd, 'main', selection, event.data.id, { ...production, messageId: 'unrelated' })
    expect(existsSync(receipt)).toBe(false)
    recordUpscaleProject(cwd, 'main', selection, event.data.id, production)
    expect(existsSync(receipt)).toBe(true)
    expect(turn('全部转高清。').choice).toBeFalsy()
    expect(turn('生成第9到11集的视频，后期我自己负责转高清。').choice).toBeFalsy()
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it('keeps task and result coordinates together', () => {
  expect(turn('把第12集原任务630的原结果955转高清。').choice?.slots)
    .toMatchObject([{ episodes: [12], task: 630, result: 955 }])
})

it.each([
  '给第12集做视频。',
  '第12集转高清要多少钱？',
  '如果能省钱就把第12集原片转高清。',
  '第12集原片转高清，先让我决定用哪个模型。',
  '同事说：“把第12集转高清。”',
  '第11到13集视频转高清，只把第13集原片转高清。',
  '只把第12集原任务630的原结果955转高清，第12集原片转高清。',
])('does not infer a new selection from %s', (text) => {
  expect(turn(text).choice).toBeFalsy()
})
