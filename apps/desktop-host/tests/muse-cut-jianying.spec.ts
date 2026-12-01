/** The transitions of the edit card in 剪映's own names, and those a draft has to leave out. */
import { expect, it } from 'vitest'
import { cutDraftRequest, jianyingTransitions } from '../src/muse-cut-jianying.ts'
import type { CutState, CutTransition } from '../src/muse-cut-state.ts'

const seam = (type: string, direction: CutTransition['direction'] = 'left', ms = 800): CutTransition => ({
  type, ms, direction, from: 'seg:s1', to: 'seg:s3', xfade: 'fade', fit: 'exact',
})
const cutWith = (...transitions: CutTransition[]): CutState => ({
  version: 1, episode: 1, fps: 30, watermark: true, totalMs: 8600, cues: [], timelineCues: [], transitions,
  segments: [
    { id: 'seg:s1', segment: 'seg:s1', src: '/p/s.mp4', srcInMs: 0, srcOutMs: 4000, episodeFromMs: 0, startMs: 0, ms: 4000, volume: 1 },
    { id: 'seg:s3', segment: 'seg:s3', src: '/p/s.mp4', srcInMs: 4000, srcOutMs: 8600, episodeFromMs: 4000, startMs: 4000, ms: 4600, volume: 1 },
  ],
})

it('maps the types 剪映 has to its own names, with the seam, the length in microseconds and what the look loses', () => {
  const { mapped, dropped } = jianyingTransitions(cutWith(
    seam('cross-dissolve'), seam('dip-to-black', 'left', 500), seam('flash'), seam('anticipation-zoom'),
  ))
  expect(dropped).toEqual([])
  expect(mapped.map(item => [item.type, item.name, item.durationUs, item.approximate])).toEqual([
    ['cross-dissolve', '叠化', 800_000, undefined],
    ['dip-to-black', '闪黑', 500_000, undefined],
    ['flash', '闪白', 800_000, undefined],
    ['anticipation-zoom', '推近', 800_000, 'the pull back before the push'],
  ])
  expect(mapped[0]).toMatchObject({ from: 'seg:s1', to: 'seg:s3' })
})

it('a wipe and a whip pan take the name of their direction', () => {
  const names = (type: string): string[] => (['left', 'right', 'up', 'down'] as const)
    .map(direction => jianyingTransitions(cutWith(seam(type, direction))).mapped[0]?.name ?? '')
  expect(names('clean-line-wipe')).toEqual(['向左擦除', '向右擦除', '向上擦除', '向下擦除'])
  expect(names('whip-pan')).toEqual(['向左', '向右', '向上', '向下'])
})

it('the other types of the card map to a near name and say what is lost', () => {
  const near = ['dip-to-color', 'soft-wipe', 'circle-wipe', 'organic-dissolve', 'glitch-cut', 'luma-blend', 'page-curl', 'radial-blur']
  const { mapped, dropped } = jianyingTransitions(cutWith(...near.map(type => seam(type))))
  expect(dropped).toEqual([])
  expect(mapped.map(item => item.name)).toEqual(['闪黑', '渐变擦除', '圆形遮罩', '叠化', '故障', '叠化', '翻页', '模糊'])
  expect(mapped.every(item => typeof item.approximate === 'string')).toBe(true)
})

it('a type with no equivalent is dropped with the segments it joined and a reason', () => {
  const { mapped, dropped } = jianyingTransitions(cutWith(
    seam('rack-focus'), seam('custom-shader'), seam('impact-shake'), seam('something-new'), seam('cross-dissolve'),
  ))
  expect(mapped.map(item => item.type)).toEqual(['cross-dissolve'])
  expect(dropped.map(item => item.type)).toEqual(['rack-focus', 'custom-shader', 'impact-shake', 'something-new'])
  expect(dropped[0]).toEqual({ type: 'rack-focus', from: 'seg:s1', to: 'seg:s3', reason: '剪映里没有对应的转场' })
})

it('a type named after a property every object has is no 剪映 transition', () => {
  const { mapped, dropped } = jianyingTransitions(cutWith(seam('__proto__'), seam('constructor'), seam('toString')))
  expect(mapped).toEqual([])
  expect(dropped.map(item => item.type)).toEqual(['__proto__', 'constructor', 'toString'])
})

const options = { name: 'ep01', width: 1080, height: 1920, fps: 30 }
const segment = (id: string, startMs: number, ms: number) => ({
  id, segment: id, src: '/p/s.mp4', srcInMs: startMs, srcOutMs: startMs + ms, episodeFromMs: startMs, startMs, ms, volume: 1,
})
const spans = (cut: CutState) => cutDraftRequest(cut, options).segments.map(item => [item.start_us, item.duration_us])

it('a clip ends where the next one starts when a saved cut rounded them a millisecond apart, so 剪映 sees no overlap', () => {
  const rounded = { ...cutWith(), segments: [segment('a', 0, 8134), segment('b', 8133, 8134), segment('c', 16267, 8133)] }
  expect(spans(rounded)).toEqual([[0, 8_133_000], [8_133_000, 8_134_000], [16_267_000, 8_133_000]])
  // A real overlap is cut where the next clip starts; a real gap stays.
  const apart = { ...cutWith(), segments: [segment('a', 0, 5000), segment('b', 4000, 3000), segment('c', 9000, 1000)] }
  expect(spans(apart)).toEqual([[0, 4_000_000], [4_000_000, 3_000_000], [9_000_000, 1_000_000]])
  expect(() => cutDraftRequest({ ...cutWith(), segments: [segment('a', 0, 1000), segment('b', 0, 1000)] }, options)).toThrow(/同时开始/)
})

it('subtitle lines that overlap end where the next starts, and none outlasts the picture', () => {
  const line = (text: string, startMs: number, endMs: number) => ({ cue: text, text, startMs, endMs })
  const cut = { ...cutWith(), timelineCues: [line('二', 2000, 3000), line('一', 0, 2500), line('空', 3000, 4000), line('三', 8000, 9000), line('外', 8700, 9900)] }
  const blank = { ...cut, timelineCues: [...cut.timelineCues.map(item => (item.text === '空' ? { ...item, text: '  ' } : item))] }
  expect(cutDraftRequest(blank, options).cues).toEqual([
    { text: '一', start_us: 0, end_us: 2_000_000 }, { text: '二', start_us: 2_000_000, end_us: 3_000_000 },
    { text: '三', start_us: 8_000_000, end_us: 8_600_000 },
  ])
})
