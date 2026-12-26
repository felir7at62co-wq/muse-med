/** Compare decoded mono PCM to complete local cues. Matching a waveform cannot establish listening quality. */
import { setImmediate } from 'node:timers/promises'
import type { ProductionMediaCheck } from './production-media.ts'

/** Shared capture rate for the mix and references. Matching uses only this low-frequency projection. */
export const SAMPLE_RATE = 4_000
const samples = (seconds: number) => Math.round(seconds * SAMPLE_RATE)
const secondsAt = (sample: number) => (sample / SAMPLE_RATE).toFixed(3)
const WINDOW = samples(0.25)
const MIN_RMS = 12

function rms(samples: Int16Array): number {
  let sum = 0, squares = 0
  for (const sample of samples) {
    sum += sample
    squares += sample * sample
  }
  const count = samples.length || 1
  return Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2))
}

// Mean removal rejects DC offsets and a fixed gain cancels in the denominator.
function similarity(a: Int16Array, b: Int16Array) {
  let aa = 0, bb = 0, ab = 0, ax = 0, bx = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0
    aa += x * x
    bb += y * y
    ab += x * y
    ax += x
    bx += y
  }
  const norm = Math.sqrt((n * aa - ax * ax) * (n * bb - bx * bx))
  return norm > 0 ? (n * ab - ax * bx) / norm : 0
}

// Use sparse samples only to locate possible starts. A candidate must then match the entire audible cue, window by window.
async function locate(mix: Int16Array, cue: Int16Array, expected: number, last: number, signal: AbortSignal) {
  const count = 256
  const positions = new Int32Array(count)
  for (let i = 0; i < count; i++) positions[i] = Math.floor((i + (i * 137 % count) / count) * cue.length / count)
  let best = 0, score = 0
  for (let offset = 0; offset <= last; offset++) {
    if (offset % 16_384 === 0) await setImmediate(undefined, { signal })
    let dot = 0, energy = 0
    for (let i = 0; i < count; i++) {
      const t = positions[i] ?? 0
      const value = mix[offset + t] ?? 0
      dot += value * (cue[t] ?? 0)
      energy += value * value
    }
    const rank = energy ? dot / Math.sqrt(energy) : 0
    if (rank > score) {
      best = offset
      score = rank
    }
  }
  let start = 0, correlation = -1
  for (const offset of new Set([best, 0, expected, mix.length - cue.length])) {
    if (offset < 0 || offset > last) continue
    const r = similarity(cue, mix.subarray(offset, offset + cue.length))
    if (r > correlation) {
      start = offset
      correlation = r
    }
  }
  return { start, correlation }
}

interface Match {
  status: ProductionMediaCheck['status']
  start: number
  evidence: string
}

async function compare(mix: Int16Array, cue: Int16Array, expected: number, signal: AbortSignal, effect = false): Promise<Match> {
  if (cue.length < samples(0.18) || rms(cue) < MIN_RMS) {
    return { status: 'review', start: 0, evidence: '参考音偏短或近静音，无法可靠识别。' }
  }
  if (mix.length + samples(0.12) < cue.length) {
    return { status: 'review', start: 0, evidence: '参考音长于可比区间，请提供实际使用的完整选段。' }
  }
  const last = effect ? samples(0.1) : Math.max(0, mix.length - cue.length + samples(0.05))
  const { start, correlation } = await locate(mix, cue, expected, last, signal)
  let audible = 0, matches = 0, missing = 0, firstMiss = -1
  for (let offset = 0; offset < cue.length; offset += WINDOW) {
    const window = cue.subarray(offset, offset + WINDOW)
    if (window.length < samples(0.06) || rms(window) < MIN_RMS) continue
    audible++
    const segment = mix.subarray(start + offset, start + offset + window.length)
    if (segment.length >= window.length * 0.8 && similarity(window, segment) >= 0.18) {
      matches++
    } else {
      if (firstMiss < 0) firstMiss = offset
      if (rms(segment) < MIN_RMS || segment.length < window.length * 0.8) missing++
    }
  }
  const strong = audible > 0 && matches === audible && correlation >= 0.35
  const absent = audible >= 3 && matches === 0 && correlation < 0.08 && rms(mix) > 10 * MIN_RMS
  const status = strong ? 'pass' : missing || absent ? 'fail' : 'review'
  const where = effect ? '片尾起点后' : '成片起点后'
  const detail = firstMiss < 0 ? '' : `，首个未匹配窗位于参考音 ${secondsAt(firstMiss)} 秒`
  return { status, start, evidence: `${where} ${secondsAt(start)} 秒处最接近，相关系数 ${correlation.toFixed(2)}，匹配 ${matches}/${audible} 个有效窗${detail}。` }
}

async function checkScore(body: Int16Array, score: readonly Int16Array[], signal: AbortSignal,
  expected: number | undefined): Promise<ProductionMediaCheck> {
  if (!score.length) return { id: 'music', status: 'review', evidence: '未提供配乐参考，混合声不能证明配乐存在。', advice: '按入片次序提供授权的完整配乐选段。' }
  const evidence = [expected === undefined ? '未确认预期配乐段数，只能核对所给选段。'
    : `预期 ${expected} 段，收到 ${score.length} 段参考。`]
  let previousEnd = 0, status: ProductionMediaCheck['status'] = expected === score.length ? 'pass' : 'review'
  for (const [i, cue] of score.entries()) {
    const match = await compare(body, cue, previousEnd, signal)
    evidence.push(`第 ${i + 1} 段${match.evidence}`)
    if (match.status === 'fail') status = 'fail'
    if (match.status === 'review' && status !== 'fail') status = 'review'
    if (match.status !== 'pass') continue
    const repeated = score.slice(0, i).some(first => first.length === cue.length && similarity(first, cue) > 0.995)
    if (repeated) {
      if (status !== 'fail') status = 'review'
      evidence.push('重复参考音不能证明不同段分别入片。')
    } else if (match.start < previousEnd - samples(0.1)) {
      status = 'fail'
      evidence.push('与指定顺序不符或明显重叠。')
    }
    previousEnd = match.start + cue.length
  }
  return {
    id: 'music', status, evidence: evidence.join(''),
    advice: status === 'pass' ? '实听配乐与对白的平衡、进出点和衔接。'
      : (expected === score.length ? '' : '先确认剪辑方案的段数并补齐相应参考。') + '检查顺序、缺段和音量。如有变速或裁切，请用对应选段复核。',
  }
}

/**
 * Measure signal, coverage, ending sound and ordered music in the decoded mix.
 * @param soundtrack - First decoded audio stream, or an empty buffer when absent.
 * @param score - Authorized cues in their intended order, decoded at the same rate.
 * @param sound - Authorized ending sound, if supplied.
 * @param body - Seconds before the hold.
 * @param ending - Expected hold in seconds.
 * @param signal - Stops the offset search between bounded blocks.
 * @param expectedMusicCount - Independently specified edit-plan count. Omission keeps the score provisional.
 * @returns Audio stream and score evidence plus the ending sound check for a positive duration.
 */
export async function audioChecks(soundtrack: Int16Array, score: readonly Int16Array[], sound: Int16Array | undefined,
  body: number, ending: number, signal: AbortSignal, expectedMusicCount?: number): Promise<ProductionMediaCheck[]> {
  const boundary = samples(Math.max(0, body)), duration = samples(body + ending)
  const tail = soundtrack.subarray(boundary, duration)
  const level = rms(soundtrack), silent = rms(tail) < MIN_RMS
  const valid = level >= MIN_RMS && Math.abs(duration - soundtrack.length) <= samples(0.15)
  const match = !silent && sound ? await compare(tail, sound.subarray(0, samples(ending)), 0, signal, true) : undefined
  return [
    {
      id: 'audio', status: valid ? 'pass' : 'fail',
      evidence: `解码音频 ${secondsAt(soundtrack.length)} 秒，去直流 RMS ${level.toFixed(1)}/32768。`,
      advice: valid ? '实听确认对白、环境声和响度。' : '请检查缺失音轨、静音和音画时长差。',
    },
    ...ending > 0 ? [{
      id: 'ending-audio', status: silent ? 'fail' : match?.status ?? 'review',
      evidence: `从 ${secondsAt(boundary)} 秒起，` + (silent ? '片尾无有效声音。' : match?.evidence ?? '片尾有声，缺少音效参考。'),
      advice: '核对授权片尾音效、入点和混音电平。背景声本身不能证明音效存在。',
    } as const] : [],
    await checkScore(soundtrack.subarray(0, boundary), score, signal, expectedMusicCount),
  ]
}
