/** Compare the last decoded frames and visible caption timing, independently of how the video was exported. */
import { parseSrtDocument } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import type { ProductionMediaCheck } from './production-media.ts'

/** Decoded samples per second. One frame is the tolerance for cue boundaries and effect timing. */
export const FRAME_RATE = 8
/** Width and height of the grayscale projection. */
export const FRAME_SIZE = 144
/** One byte per grayscale pixel. */
export const FRAME_BYTES = FRAME_SIZE ** 2

function frame(picture: Buffer, i: number) {
  if (i < 0) return picture.subarray(0, 0)
  return picture.subarray(i * FRAME_BYTES, (i + 1) * FRAME_BYTES)
}

// Screen blending brightens a held frame in proportion to the available headroom. Assess the hold only where
// the reference leaves the image exposed. A full-screen flash cannot establish what was behind it.
function endingStats(base: Buffer, tail: Buffer, effect: Buffer | undefined, shift: number) {
  let aa = 0, bb = 0, ab = 0, ax = 0, bx = 0, count = 0
  let visible = 0, stable = 0, worst = 0, largestChange = 0
  for (let i = 0; i < tail.length / FRAME_BYTES; i++) {
    const current = frame(tail, i)
    const light = effect && frame(effect, i + shift)
    let exposed = 0, delta = 0, change = 0
    for (let j = 0; j < FRAME_BYTES; j++) {
      const gray = base[j] ?? 0, ref = light?.[j] ?? 0
      const x = (current[j] ?? 0) - gray
      const y = (255 - gray) * Math.max(0, ref - 20) / 235
      aa += x * x
      bb += y * y
      ab += x * y
      ax += x
      bx += y
      count++
      change += Math.abs(x)
      if (ref <= 35) {
        exposed++
        delta += Math.abs(x)
      }
    }
    largestChange = Math.max(largestChange, change / FRAME_BYTES)
    if (exposed > FRAME_BYTES * 0.4) {
      visible++
      worst = Math.max(worst, delta / exposed)
      if (delta / exposed < 9) stable++
    }
  }
  const varianceX = aa - ax * ax / count
  const varianceY = bb - bx * bx / count
  const correlation = varianceX > 0 && varianceY > 0 ? (ab - ax * bx / count) / Math.sqrt(varianceX * varianceY) : 0
  return { correlation, visible, stable, worst, largestChange, response: bb ? ab / bb : 0,
    contrast: Math.sqrt(varianceY / count), signal: Math.sqrt(varianceX / count) }
}

function endingChecks(picture: Buffer, effects: readonly Buffer[], body: number, ending: number): ProductionMediaCheck[] {
  const start = Math.round(body * FRAME_RATE)
  const base = frame(picture, start - 1)
  const tail = picture.subarray(Math.max(0, start) * FRAME_BYTES, (start + Math.round(ending * FRAME_RATE)) * FRAME_BYTES)
  const total = tail.length / FRAME_BYTES
  const window = `${body.toFixed(3)}–${(body + ending).toFixed(3)} 秒`
  if (base.length !== FRAME_BYTES || total < ending * FRAME_RATE - 1) {
    const short = { status: 'fail', evidence: '画面不足，无法取得正片末帧及完整片尾。', advice: '补齐有效正片和片尾。' } as const
    return [{ id: 'ending-freeze', ...short }, { id: 'ending-effect', ...short }]
  }
  const unmasked = endingStats(base, tail, undefined, 0)
  const matches = effects.flatMap((effect, index) => [-1, 0, 1].map(shift => ({
    ...endingStats(base, tail, effect, shift), timing: index === 0 ? '原速' : '整段拉伸', shift,
  })))
  const best = matches.sort((a, b) => b.correlation - a.correlation)[0]
  const usable = best && best.contrast > 5
  const matched = usable && best.signal > 4 && best.correlation >= 0.72 && best.response >= 0.2
  const missing = usable && (unmasked.largestChange < 2 || best.correlation < 0.12 || (best.contrast > 30 && best.response < 0.06))
  const hold = matched ? best : unmasked
  const enough = hold.visible >= Math.ceil(total / 3)
  const stable = enough && hold.stable === hold.visible && base.some(pixel => pixel > 15 && pixel < 240)
  const moving = enough && hold.stable < hold.visible / 2 && hold.worst > 18
  const freeze = stable ? 'pass' : moving && (matched || missing) ? 'fail' : 'review'
  return [
    {
      id: 'ending-freeze', status: freeze,
      evidence: `${window}，与正片末帧比较，${hold.stable}/${hold.visible} 帧稳定，共采样 ${total} 帧。可见区最大平均亮度差 ${hold.worst.toFixed(1)}/255。`,
      advice: '核对定格取自最后有效画面，逐帧复查特效遮挡和定格起点。',
    },
    {
      id: 'ending-effect', status: matched ? 'pass' : missing ? 'fail' : 'review',
      evidence: `${window}，` + (best ? `${best.timing}参考偏移 ${best.shift} 帧时最接近，画面变化相关系数 ${best.correlation.toFixed(2)}，参考对比度 ${best.contrast.toFixed(1)}，增亮响应 ${best.response.toFixed(2)}。` : '未提供授权画面参考。'),
      advice: '请对照参考核实特效实际可见、入点正确。复杂混合方式或低对比画面须逐帧复核。',
    },
  ]
}

interface Cue {
  startSeconds: number
  endSeconds: number
  text: string
}

function clean(text: string) {
  return text.replace(/\{\\[^}]*\}|<[^>]*>|\\[Nn]|\s+/gu, '')
}

function time(text: string | undefined) {
  if (!text || !/^\d+:[0-5]\d:[0-5]\d[.]\d{1,3}$/u.test(text)) return NaN
  return text.split(':').reduce((n, part) => n * 60 + Number(part), 0)
}

function parseCues(text: string): Cue[] {
  let cues: Cue[]
  const rows = text.split(/\r?\n/u).filter(line => /^Dialogue:/iu.test(line))
  if (rows.length) {
    cues = rows.map((row) => {
      const parts = row.split(',')
      return { startSeconds: time(parts[1]), endSeconds: time(parts[2]), text: parts.slice(9).join(',') }
    })
  } else {
    try {
      cues = parseSrtDocument(text, 'subtitle')
    } catch {
      return []
    }
    if (cues.length !== (text.match(/-->/gu)?.length ?? 0)) return []
  }
  if (cues.length > 3000 || cues.some(c => !(c.startSeconds >= 0 && c.endSeconds > c.startSeconds) || !clean(c.text))) return []
  return cues
}

// Detect repeated fine strokes on adjacent rows. Compare them to the neighbouring picture outside the cue
// so permanent scenery and watermarks cannot independently satisfy a timed subtitle requirement.
function strokes(pixels: Buffer, first: Buffer, last: Buffer, before: Buffer, after: Buffer) {
  const w = FRAME_SIZE
  const contrast = (data: Buffer, at: number) => {
    const x = data[at] ?? 0
    return Math.min(x - (data[at - 1] ?? 0), x - (data[at + 1] ?? 0)) >= 28
      || Math.min(x - (data[at - w] ?? 0), x - (data[at + w] ?? 0)) >= 28
  }
  let previous = 0, pairs = 0, activity = 0, centerPairs = 0, previousCenter = 0
  for (let y = w / 2; y < w - 4; y++) {
    let count = 0, center = 0
    for (let x = 4; x < w - 4; x++) {
      const i = y * w + x
      if (!contrast(pixels, i)) continue
      activity++
      if (contrast(before, i) || contrast(after, i)) continue
      center++
      if (contrast(first, i) && contrast(last, i)) count++
    }
    pairs = Math.max(pairs, Math.min(previous, count))
    previous = count
    centerPairs = Math.max(centerPairs, Math.min(previousCenter, center))
    previousCenter = center
  }
  return { pairs, centerPairs, activity }
}

function burnedCaptions(picture: Buffer, cues: Cue[]): ProductionMediaCheck {
  let matches = 0, blank = 0, middleCount = 0
  const uncertain: string[] = []
  for (const [i, cue] of cues.entries()) {
    const start = Math.round(cue.startSeconds * FRAME_RATE)
    const end = Math.round(cue.endSeconds * FRAME_RATE)
    const middle = Math.floor((cue.startSeconds + cue.endSeconds) * FRAME_RATE / 2)
    // Leave one sample either side of each boundary for the 8 Hz quantization and subtitle rasterization.
    const margin = end - start >= 5 ? 1 : 0
    const seen = strokes(frame(picture, middle), frame(picture, start + margin), frame(picture, end - margin - 1),
      frame(picture, start - 1 - margin), frame(picture, end + margin))
    if (seen.centerPairs >= 4 && seen.activity < 380) middleCount++
    if (seen.pairs >= 4 && seen.activity < 380 && end - start >= 3) matches++
    else {
      if (seen.activity === 0) blank++
      if (uncertain.length < 5) uncertain.push(`第 ${i + 1} 条 ${cue.startSeconds.toFixed(3)} 秒`)
    }
  }
  const detail = uncertain.length ? `待复核位置包括${uncertain.join('、')}。` : ''
  return {
    id: 'subtitles', status: blank === cues.length ? 'fail' : 'review',
    evidence: `无内嵌字幕轨。下半画面 ${middleCount}/${cues.length} 处中点有疑似烧录字形，${matches} 处在起、中、末均检出，${blank} 处未见细笔画。${detail}`,
    advice: '按参考逐句核对烧录文字、样式和对白同步。字形采样无法识别文字或证明口型同步。',
  }
}

function subtitlesCheck(picture: Buffer, subtitles: string | undefined, track: string, embedded: string | undefined): ProductionMediaCheck {
  const cues = subtitles ? parseCues(subtitles) : []
  const received = embedded ? parseCues(embedded) : []
  const detail = track ? `检测到内嵌字幕轨，可读 ${received.length} 条。` : '无内嵌字幕轨。'
  if (!cues.length || (track && !received.length)) {
    return {
      id: 'subtitles', status: 'review', evidence: detail + (cues.length ? '无法逐条解析内嵌字幕。' : '缺少可用时间参考。'),
      advice: '请提供有效 SRT 或标准 ASS 时间参考，再核对播放时实际显示的文字。',
    }
  }
  const duration = picture.length / FRAME_BYTES / FRAME_RATE
  if (cues.some(c => c.endSeconds > duration + 1 / FRAME_RATE)) {
    return { id: 'subtitles', status: 'fail', evidence: '参考字幕超出有效画面时长。', advice: '请核对导出时长和字幕时间轴版本。' }
  }
  if (!track) return burnedCaptions(picture, cues)
  const first = cues.findIndex((cue, index) => {
    const actual = received[index]
    return !actual || clean(actual.text) !== clean(cue.text) || Math.abs(actual.startSeconds - cue.startSeconds) > 1 / FRAME_RATE
      || Math.abs(actual.endSeconds - cue.endSeconds) > 1 / FRAME_RATE
  })
  const ok = first < 0 && received.length === cues.length
  return {
    id: 'subtitles', status: ok ? 'pass' : 'fail',
    evidence: detail + `参考 ${cues.length} 条。` + (ok ? '文字与起止时间相符，容差 125 毫秒。' : `从第 ${first < 0 ? cues.length + 1 : first + 1} 条起不符。`),
    advice: '确认播放器开启字幕轨并检查遮挡、对白同步。内嵌轨不能证明字幕已烧录。',
  }
}

/**
 * Evaluate the final hold, screen effect and captions from decoded frames and timed text.
 * @param picture - Grayscale samples covering the entire delivered file.
 * @param effects - Authorized effect at native timing and, when applicable, stretched to the hold.
 * @param body - Seconds preceding the hold.
 * @param ending - Intended hold in seconds.
 * @param subtitles - Optional authorized SRT or ASS target.
 * @param track - Codec name of the first subtitle stream, empty if absent.
 * @param embedded - Actual stream decoded as SRT when supported.
 * @returns Caption evidence and, for a positive duration, the two ending picture checks.
 */
export function pictureChecks(picture: Buffer, effects: readonly Buffer[], body: number, ending: number,
  subtitles: string | undefined, track: string, embedded: string | undefined): ProductionMediaCheck[] {
  return [...ending > 0 ? endingChecks(picture, effects, body, ending) : [], subtitlesCheck(picture, subtitles, track, embedded)]
}
