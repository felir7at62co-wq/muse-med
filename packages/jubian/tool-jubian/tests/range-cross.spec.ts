import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { protectedEpisodeOrder, reconciledOrder } from '../src/board-intent.ts'
import { separateHdWork } from '../src/operator-boundary.ts'
import { paidVideoIntent, productionInstruction } from '../src/video-intent.ts'

function episodes(text: string, previous?: string) {
  return protectedEpisodeOrder(productionInstruction(text), 'work', 'initial', true, true, previous)?.order
}

it('keeps the named episodes disjoint from completed and unassigned work', () => {
  const work = { unit: 'episode', values: [13, 14], negative: false, whole: true }
  expect(episodes('第13至14集的视频麻烦你来做，前面与后面都先不要动。')?.objects.points).toEqual([work])
  expect(episodes('请生成第13和14集视频，第12集是正片，别重复生成。')?.objects.points)
    .toEqual([work, { unit: 'episode', values: [12], negative: true }])
  expect(episodes('请生成第13和14集视频，第13集是正片，别重复生成。')).toBeUndefined()
  expect(episodes('第13至14集的视频请同事来生成，前面和后面都不动。')).toBeUndefined()
})

it('requires the entire original group for an assignment referring to those cards', () => {
  const request = '第13到14集的卡已写好了，请用这些卡制作视频，不新建卡。'
  expect(episodes(request)).toBeUndefined()
  expect(episodes(request, 'prepared')).toMatchObject({
    mode: 'execute', terms: { priorRound: 'prepared' }, completeRange: true, originalPreviewGroup: true,
  })
  expect(episodes('第13到14集的卡已写好了，同事用这些卡制作视频，不新建卡。', 'prepared')).toBeUndefined()
})

it('matches a singular limit only to a unique requested pack', () => {
  const resolve = (text: string) => reconciledOrder(productionInstruction(text), text, 'work', 'previous')
  expect(resolve('请生成第13集第2包视频，仅做这一包。')).toMatchObject({ mode: 'execute', objects: {
    points: [{ unit: 'episode', values: [13], negative: false }, { unit: 'pack', values: [2], negative: false }], counts: [],
  } })
  expect(resolve('第13集的第1和2包请生成视频，只出这一个。')).toBeFalsy()
  expect(resolve('第13集的第2包请先给我看预览，等我同意后生成视频，只出这一个。')).toBeFalsy()
})

it('separates downstream HD work without discarding a hold or reversing the sequence', () => {
  const split = (text: string) => separateHdWork(productionInstruction(text), true)?.remaining
  expect(split('请制作第13集视频，出片后把视频转高清。')).toBe('请制作第13集视频')
  expect(split('请制作第13集视频，出片后把视频转高清，先暂停。')).toBe('请制作第13集视频,先暂停')
  expect(split('先把画面转高清，再生成第13集视频。')).toBeUndefined()
})

it('keeps a status aside on the same task and leaves other episodes paused after reassignment', () => {
  const id = SessionId('range-cross')
  const session = Session.create(id, undefined, {
    id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false, cwd: join(tmpdir(), 'range-cross'),
  })
  let state: ReturnType<typeof paidVideoIntent.apply> = paidVideoIntent.init(session.header, session.inheritedEventCount)
  const say = (text: string) => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    state = paidVideoIntent.apply(state, session.append('user/message', message, { surfaceOp: 'append' }))
    return state
  }
  const aside = '按先前的计划来，别停。还差几张？'
  const initial = say('请把第13到14集做成视频。')
  expect(say(aside)).toBe(initial)
  expect(say('暂停。').interrupted).toBe(true)
  expect(say('进度如何？').boundary).toBeUndefined()
  const resumed = say('现在请生成第14集视频，只做这一集。')
  expect(resumed.boundary).toMatchObject({
    heldEpisodes: [13], slices: [{ episode: 14, unit: 'episode' }], choiceRound: initial.grantId,
  })
  expect(say('进度如何？不用停，余下交给同事。').boundary).toBeUndefined()
})
