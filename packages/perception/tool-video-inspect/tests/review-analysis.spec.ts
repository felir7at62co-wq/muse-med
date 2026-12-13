/** Original analysis-frame identity is explicit; unavailable or ambiguous metadata cannot complete a scan. */
import { describe, expect, it } from 'vitest'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { bindAnalysisFrames, scanSourceFrames, type ScanSourceFrame } from '../src/review-analysis.ts'

const source: ScanSourceFrame[] = [{ index: 0, time: 0.1, score: 0 }, { index: 1, time: 0.366667, score: 0 }]
const metadata = 'frame:0 pts:0 pts_time:0\nlavfi.scd.time=0.1\n'
  + 'frame:1 pts:1 pts_time:0.25\nlavfi.scd.time=0.366667\n'

/** Assert the machine-readable scan failure on untrusted process output. */
function refuses(operation: () => unknown): void {
  try { operation() } catch (error) {
    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toMatchObject({ code: 'VIDEO_SCAN_INCOMPLETE' })
    return
  }
  throw Error('Untrusted source timing was accepted')
}

it('binds images by carried original time, not the FPS output clock or a nearby frame', () => {
  expect(bindAnalysisFrames(metadata, 2, source, 30, 30.5, 4)).toEqual([
    { time: 30.1, decode: { start_seconds: 30, frame_index: 0 } },
    { time: 30.366667, decode: { start_seconds: 30, frame_index: 1 } },
  ])
})

it('retains repeated images of one original frame and a real gap in original presentation times', () => {
  const text = Array.from({ length: 8 }, (_, index) => `frame:${index} pts:${index} pts_time:${index / 4}\n`
    + `lavfi.scd.time=${index < 4 ? 0.1 : 1.1}\n`).join('')
  const frames = [{ index: 0, time: 0.1, score: 0 }, { index: 1, time: 1.1, score: 0 }]
  expect(bindAnalysisFrames(text, 8, frames, 0, 2, 4).map(frame => frame.time))
    .toEqual([0.1, 0.1, 0.1, 0.1, 1.1, 1.1, 1.1, 1.1])
})

describe('analysis metadata failures', () => {
  const cases: [string, string, number, readonly ScanSourceFrame[]][] = [
    ['missing metadata', '', 2, source],
    ['truncated metadata', metadata.split('\n').slice(0, -2).join('\n'), 2, source],
    ['missing carried source time', metadata.replace('lavfi.scd.time=0.1', 'other=0.1'), 2, source],
    ['nonfinite carried time', metadata.replace('time=0.1', 'time=nan'), 2, source],
    ['unknown original time', metadata.replace('time=0.1', 'time=0.100001'), 2, source],
    ['ambiguous original time', metadata, 2, [...source, { ...source[0]!, index: 2 }]],
    ['missing image', metadata, 1, source],
    ['partial RGB image', metadata, 1.5, source],
    ['missing ordinal', metadata.replace('frame:0', 'frame:1'), 2, source],
    ['repeated FPS point', metadata.replace('pts:1', 'pts:0'), 2, source],
    ['nonfinite FPS point', metadata.replace('pts_time:0.25', 'pts_time:nan'), 2, source],
    ['unexpected decoder diagnostic', metadata + 'decoder reported an error\n', 2, source],
  ]
  it.each(cases)('refuses %s', (_name, text, count, frames) => {
    refuses(() => bindAnalysisFrames(text, count, frames, 0, 0.5, 4))
  })
  it('refuses incomplete nominal output instead of claiming the range was analysed', () => {
    refuses(() => bindAnalysisFrames(metadata, 2, source, 0, 2, 4))
  })
})

it('reads every original ordinal and time, including fractional times and boundary frames', () => {
  const text = 'frame:0 pts:0 pts_time:0\nlavfi.scene_score=0\n'
    + 'frame:1 pts:1543 pts_time:0.100456\nlavfi.scene_score=0.2\n'
    + 'frame:2 pts:30720 pts_time:2\nlavfi.scene_score=0.8\n'
  expect(scanSourceFrames(text, 2.001)).toEqual([
    { index: 0, time: 0, score: 0 }, { index: 1, time: 0.100456, score: 0.2 }, { index: 2, time: 2, score: 0.8 },
  ])
})

it.each([
  ['missing source time', 'frame:0 pts:0\nlavfi.scene_score=0\n'],
  ['nonfinite source time', 'frame:0 pts:0 pts_time:nan\nlavfi.scene_score=0\n'],
  ['invalid scene score', 'frame:0 pts:0 pts_time:0\nlavfi.scene_score=nan\n'],
  ['missing source ordinal', 'frame:1 pts:0 pts_time:0\nlavfi.scene_score=0\n'],
  ['outside the source interval', 'frame:0 pts:0 pts_time:2.1\nlavfi.scene_score=0\n'],
  ['backward source clock', 'frame:0 pts:0 pts_time:0.5\nlavfi.scene_score=0\n'
    + 'frame:1 pts:1 pts_time:0.1\nlavfi.scene_score=0\n'],
])('refuses %s in the original frame inventory', (_name, text) => {
  refuses(() => scanSourceFrames(text, 2.001))
})
