/** Local OCR over bounded, timestamped video frame batches. */
import { createHash, randomUUID } from 'node:crypto'
import { platform } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { FsVersion } from '@deepseek-ai/dsh-fs'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type { Config } from './index.ts'
import * as Media from './media.ts'
import { PREP_WAITING_PRIORITY } from './prep-scheduler.ts'
import type { VideoPrep } from './prep.ts'
import type { DramaReadAhead } from './drama-prep.ts'

/**
 * Call ownership shared by every video tool. `track` owns a whole call for cancellation and plugin removal; `capacity`
 * holds one shared media slot only around work that decodes or recognizes in this call.
 */
export interface OcrRuntime {
  track<T>(exec: ToolExecution, operation: (signal: AbortSignal) => Promise<T>): Promise<T>
  capacity<T>(exec: ToolExecution, signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T>
}

type OcrLanguage = 'auto' | 'zh-Hans-CN' | 'zh-Hant-TW' | 'en-US'
type ScanStatus = 'complete' | 'partial' | 'failed'
type TextStatus = 'candidate_text_detected' | 'no_text_detected' | 'indeterminate'
type TextClassification = 'content_candidate' | 'persistent_text_candidate'

const FRAME_EXTRACTION_NEXT_ACTION = 'Check that the source video plays in the requested range. If it plays, try a shorter range. '
  + 'Keep the original. Use a verified playable copy for diagnosis if the original cannot be decoded.'

interface Box {
  x: number
  y: number
  width: number
  height: number
}

interface OcrWord {
  text: string
  bounding_box: Box
}

/** One unmodified OCR line from the selected local bridge. */
export interface RawOcrLine {
  text: string
  bounding_box: Box
  words: OcrWord[]
  classification?: TextClassification
}

/** OCR evidence for one decoded source frame. */
export interface RawOcrFrame {
  id: string
  requested_seconds: number
  timestamp_seconds: number
  image_width: number
  image_height: number
  lines: RawOcrLine[]
}

/** A conservative merge of identical OCR lines across adjacent sampled frames. */
export interface OcrSegment {
  start_seconds: number
  end_seconds: number
  text: string
  classification: TextClassification
  evidence_frame_ids: string[]
}

/** One frame the recognizer answered. */
export interface BridgeFrame {
  /** Identity of the frame it was sent as. */
  id: string
  /** Source time it was sent with and echoes back. */
  timestamp_seconds: number
  /** Recognized image width. */
  image_width: number
  /** Recognized image height. */
  image_height: number
  /** Recognized lines. */
  lines: RawOcrLine[]
}

interface BridgeSuccess {
  ok: true
  language_used: string
  frames: BridgeFrame[]
}

interface BridgeFailure {
  ok: false
  code: 'language_unavailable' | 'ocr_engine_unavailable' | 'invalid_input' | 'frame_decode_failed'
}

type BridgeResult = BridgeSuccess | BridgeFailure

/** One decoded source frame waiting for recognition. */
export interface ExtractedFrame {
  /** Identity used to match the recognizer's answer to this frame. */
  id: string
  /** Source presentation timestamp of the decoded frame. */
  pts: number
  /** Caller-visible sample time. */
  requested_seconds: number
  /** Actual decoded source time, used to verify the recognizer's answer. */
  timestamp_seconds: number
  /** Encoded JPEG bytes of the decoded frame. */
  bytes: Uint8Array
}

interface OcrEvidence {
  schema_version: 1
  evidence_algorithm: 'decoded-pts-spatial-v2'
  path: string
  source_version: FsVersion
  duration_seconds: number
  text_source: 'ocr'
  language_requested: OcrLanguage
  language_used?: string
  interval: { start_seconds: number; end_seconds: number }
  scan_status: ScanStatus
  text_status: TextStatus
  coverage: {
    planned_frame_count: number
    processed_frame_count: number
    failed_frame_count: number
    frame_interval_seconds: number
    scanned_ranges: { start_seconds: number; end_seconds: number }[]
    unscanned_ranges: { start_seconds: number; end_seconds: number; reason: 'deployment_limit' }[]
    failed_timestamps_seconds: number[]
  }
  frames: RawOcrFrame[]
  segments: OcrSegment[]
  failure_code?: 'windows_only' | 'ocr_runtime_unavailable' | 'language_unavailable' | 'ocr_engine_unavailable' | 'frame_extraction_failed'
}

/** Compact model-facing OCR result; complete evidence remains in raw_json_path. */
export interface VideoOcrResult {
  path: string
  source_version: FsVersion
  duration_seconds: number
  text_source: 'ocr'
  interval: { start_seconds: number; end_seconds: number }
  scan_status: ScanStatus
  text_status: TextStatus
  coverage: OcrEvidence['coverage']
  segment_count: number
  persistent_text_count: number
  preview_segments: (Omit<OcrSegment, 'evidence_frame_ids'> & { evidence_frame_count: number })[]
  raw_json_path: string
  /** SHA-256 of the exact complete evidence bytes written and read back by this tool. */
  raw_json_sha256: string
  merged_text_path: string
  language_requested: OcrLanguage
  language_used?: string
  failure_code?: NonNullable<OcrEvidence['failure_code']>
  /** Recovery guidance when no planned frame could be extracted. */
  next_action?: string
  next_start_seconds?: number
}

/**
 * Answer for a source whose OCR is still being prepared in the background. No OCR ran for this call and no evidence
 * file was written; the ready intervals can be requested at once.
 */
export interface VideoOcrPreparing {
  path: string
  source_version: FsVersion
  duration_seconds: number
  text_source: 'ocr'
  /** Interval this call would have scanned. */
  interval: { start_seconds: number; end_seconds: number }
  scan_status: 'preparing'
  language_requested: OcrLanguage
  preparation: {
    /** Whether the source waits for a background run or is being prepared now. */
    state: 'queued' | 'running'
    /** Source intervals at the default spacing that a call can read now. */
    ready_ranges: { start_seconds: number; end_seconds: number }[]
    /** Whole seconds until the whole source is expected to be ready. */
    estimated_wait_seconds: number
  }
  /** One sentence telling the model what is ready, how long the rest takes and what to do meanwhile. */
  notice: string
}

const rangeSchema = { type: 'object', additionalProperties: false, properties: {
  start_seconds: { type: 'number', required: true }, end_seconds: { type: 'number', required: true },
} } as const

const segmentSchema = { type: 'object', additionalProperties: false, properties: {
  start_seconds: { type: 'number', required: true }, end_seconds: { type: 'number', required: true },
  text: { type: 'string', required: true },
  classification: { type: 'string', enum: ['content_candidate', 'persistent_text_candidate'], required: true },
  evidence_frame_count: { type: 'integer', required: true },
} } as const

const evidenceSchema = { type: 'object', additionalProperties: false, properties: {
  path: { type: 'string', required: true }, source_version: { type: 'string', required: true },
  duration_seconds: { type: 'number', required: true }, text_source: { type: 'string', const: 'ocr', required: true },
  interval: { ...rangeSchema, required: true },
  scan_status: { type: 'string', enum: ['complete', 'partial', 'failed'], required: true },
  text_status: { type: 'string', enum: ['candidate_text_detected', 'no_text_detected', 'indeterminate'], required: true },
  coverage: { type: 'object', additionalProperties: false, required: true, properties: {
    planned_frame_count: { type: 'integer', required: true }, processed_frame_count: { type: 'integer', required: true },
    failed_frame_count: { type: 'integer', required: true }, frame_interval_seconds: { type: 'number', required: true },
    scanned_ranges: { type: 'array', items: rangeSchema, required: true },
    unscanned_ranges: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
      start_seconds: { type: 'number', required: true }, end_seconds: { type: 'number', required: true },
      reason: { type: 'string', const: 'deployment_limit', required: true },
    } }, required: true },
    failed_timestamps_seconds: { type: 'array', items: { type: 'number' }, required: true },
  } },
  segment_count: { type: 'integer', required: true }, persistent_text_count: { type: 'integer', required: true },
  preview_segments: { type: 'array', items: segmentSchema, required: true },
  raw_json_path: { type: 'string', required: true }, raw_json_sha256: { type: 'string', required: true },
  merged_text_path: { type: 'string', required: true },
  language_requested: { type: 'string', enum: ['auto', 'zh-Hans-CN', 'zh-Hant-TW', 'en-US'], required: true },
  language_used: { type: 'string' },
  failure_code: { type: 'string', enum: ['windows_only', 'ocr_runtime_unavailable', 'language_unavailable', 'ocr_engine_unavailable', 'frame_extraction_failed'] },
  next_action: { type: 'string' },
  next_start_seconds: { type: 'number' },
} } as const

const preparingSchema = { type: 'object', additionalProperties: false, properties: {
  path: { type: 'string', required: true }, source_version: { type: 'string', required: true },
  duration_seconds: { type: 'number', required: true }, text_source: { type: 'string', const: 'ocr', required: true },
  interval: { ...rangeSchema, required: true },
  scan_status: { type: 'string', const: 'preparing', required: true },
  language_requested: { type: 'string', enum: ['auto', 'zh-Hans-CN', 'zh-Hant-TW', 'en-US'], required: true },
  preparation: { type: 'object', additionalProperties: false, required: true, properties: {
    state: { type: 'string', enum: ['queued', 'running'], required: true },
    ready_ranges: { type: 'array', items: rangeSchema, required: true },
    estimated_wait_seconds: { type: 'integer', required: true },
  } },
  notice: { type: 'string', required: true },
} } as const

const outputSchema = { oneOf: [evidenceSchema, preparingSchema] } as const

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function box(value: unknown): Box | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>
  if (![source.x, source.y, source.width, source.height].every(finite)) return undefined
  if (Number(source.width) < 0 || Number(source.height) < 0) return undefined
  return { x: Number(source.x), y: Number(source.y), width: Number(source.width), height: Number(source.height) }
}

function line(value: unknown): RawOcrLine | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>, bounding = box(source.bounding_box)
  if (typeof source.text !== 'string' || !bounding || !Array.isArray(source.words)) return undefined
  const words: OcrWord[] = []
  for (const candidate of source.words) {
    if (!candidate || typeof candidate !== 'object') return undefined
    const word = candidate as Record<string, unknown>, wordBox = box(word.bounding_box)
    if (typeof word.text !== 'string' || !wordBox) return undefined
    words.push({ text: word.text, bounding_box: wordBox })
  }
  return { text: source.text, bounding_box: bounding, words }
}

/** Parse and validate the bounded JSON returned by the selected local OCR bridge.
 * @param bytes - UTF-8 JSON emitted by the bounded bridge process.
 * @returns Validated OCR bridge success or failure data.
 */
export function parseOcrBridgeResult(bytes: Uint8Array): BridgeResult {
  const value: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'))
  if (!value || typeof value !== 'object' || !('ok' in value)) throw Error('OCR bridge returned an invalid result')
  const source = value as Record<string, unknown>
  if (source.ok === false) {
    if (!['language_unavailable', 'ocr_engine_unavailable', 'invalid_input', 'frame_decode_failed'].includes(String(source.code))) {
      throw Error('OCR bridge returned an invalid failure code')
    }
    return { ok: false, code: String(source.code) as BridgeFailure['code'] }
  }
  if (source.ok !== true || typeof source.language_used !== 'string' || !Array.isArray(source.frames)) {
    throw Error('OCR bridge returned an invalid result')
  }
  const frames: BridgeFrame[] = []
  for (const candidate of source.frames) {
    if (!candidate || typeof candidate !== 'object') throw Error('OCR bridge returned an invalid frame')
    const frame = candidate as Record<string, unknown>
    const width = Number(frame.image_width), height = Number(frame.image_height)
    if (typeof frame.id !== 'string' || !finite(frame.timestamp_seconds) || !Number.isSafeInteger(width)
      || width <= 0 || !Number.isSafeInteger(height) || height <= 0
      || !Array.isArray(frame.lines)) throw Error('OCR bridge returned an invalid frame')
    const lines: RawOcrLine[] = []
    for (const candidateLine of frame.lines) {
      const parsed = line(candidateLine)
      if (parsed === undefined) throw Error('OCR bridge returned an invalid line')
      lines.push(parsed)
    }
    frames.push({ id: frame.id, timestamp_seconds: frame.timestamp_seconds, image_width: width,
      image_height: height, lines })
  }
  return { ok: true, language_used: source.language_used, frames }
}

/** Split a complete bounded MJPEG stream without accepting partial images.
 * @param bytes - Complete bounded MJPEG process output.
 * @returns Complete JPEG frames in source order.
 */
export function splitMjpeg(bytes: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = []
  let start = -1
  for (let index = 0; index < bytes.length - 1; index += 1) {
    if (bytes[index] === 0xff && bytes[index + 1] === 0xd8) {
      if (start !== -1) throw Error('OCR frame batch contains nested JPEG data')
      start = index
    } else if (bytes[index] === 0xff && bytes[index + 1] === 0xd9 && start !== -1) {
      frames.push(bytes.slice(start, index + 2))
      start = -1
      index += 1
    }
  }
  if (start !== -1) throw Error('OCR frame batch ended with a partial JPEG image')
  return frames
}

/** Extract all FFmpeg showinfo presentation timestamps in output order.
 * @param diagnostic - Bounded FFmpeg diagnostic text.
 * @returns Finite non-negative presentation timestamps in output order.
 */
export function showinfoTimestamps(diagnostic: string): number[] {
  return Array.from(diagnostic.matchAll(/\bpts_time:([\d.e+-]+)/g), match => Number(match[1]))
    .filter(value => Number.isFinite(value) && value >= 0)
}

/** Normalize OCR grouping text without removing punctuation or changing letter case.
 * @param text - Exact recognized text or the corresponding raw-line text.
 * @returns NFKC text with whitespace removed, shared by grouping and source verification.
 */
export function normalizeOcrText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/gu, '').trim()
}

function normalizedBox(line: RawOcrLine, frame: RawOcrFrame): Box {
  return { x: line.bounding_box.x / frame.image_width, y: line.bounding_box.y / frame.image_height,
    width: line.bounding_box.width / frame.image_width, height: line.bounding_box.height / frame.image_height }
}

function overlap(left: Box, right: Box): number {
  const width = Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x))
  const height = Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y))
  const intersection = width * height, union = left.width * left.height + right.width * right.height - intersection
  return union <= 0 ? 0 : intersection / union
}

/** Label visually persistent text without inferring whether it is narrative, and merge adjacent identical lines.
 * @param frames - Validated timestamped OCR frame evidence.
 * @param options - Sampling interval and visual persistence thresholds.
 * @returns Time-ordered merged OCR segments retaining evidence identifiers.
 */
export function classifyAndMerge(frames: RawOcrFrame[], options: {
  frameIntervalSeconds: number
  persistentTextMinFrames: number
  persistentTextMinSeconds: number
  overlayMinIou: number
}): OcrSegment[] {
  type Occurrence = { frame: RawOcrFrame; line: RawOcrLine }
  const occurrences = new Map<string, [Occurrence, ...Occurrence[]]>()
  for (const frame of frames) for (const candidate of frame.lines) {
    const key = normalizeOcrText(candidate.text)
    if (!key) continue
    const matching = occurrences.get(key)
    if (matching) matching.push({ frame, line: candidate })
    else occurrences.set(key, [{ frame, line: candidate }])
  }
  for (const group of occurrences.values()) {
    const first = group[0]
    const stable = group.filter(item =>
      overlap(normalizedBox(first.line, first.frame), normalizedBox(item.line, item.frame)) >= options.overlayMinIou)
    const span = (stable.at(-1)?.frame.timestamp_seconds ?? 0) - (stable[0]?.frame.timestamp_seconds ?? 0)
    if (stable.length >= options.persistentTextMinFrames && span >= options.persistentTextMinSeconds) {
      for (const item of stable) item.line.classification = 'persistent_text_candidate'
    }
  }
  const segments: OcrSegment[] = [], open = new Map<string, OcrSegment[]>()
  const positions = new Map<OcrSegment, Box>(), lastRequested = new Map<OcrSegment, number>()
  for (const frame of frames) for (const candidate of frame.lines) {
    const text = candidate.text.trim()
    if (!normalizeOcrText(text)) continue
    const classification = candidate.classification ?? 'content_candidate'
    const key = `${classification}:${normalizeOcrText(text)}`
    const matching = open.get(key) ?? []
    const prior = matching.find((item) => {
      const last = lastRequested.get(item), position = positions.get(item)
      return last !== undefined && position !== undefined && !item.evidence_frame_ids.includes(frame.id)
        && frame.requested_seconds - last <= options.frameIntervalSeconds * 1.5
        && overlap(position, normalizedBox(candidate, frame)) >= options.overlayMinIou
    })
    if (prior) {
      prior.end_seconds = frame.requested_seconds + options.frameIntervalSeconds
      prior.evidence_frame_ids.push(frame.id)
      positions.set(prior, normalizedBox(candidate, frame))
      lastRequested.set(prior, frame.requested_seconds)
    } else {
      const segment = { start_seconds: frame.timestamp_seconds,
        end_seconds: frame.requested_seconds + options.frameIntervalSeconds, text, classification,
        evidence_frame_ids: [frame.id] }
      segments.push(segment)
      positions.set(segment, normalizedBox(candidate, frame))
      lastRequested.set(segment, frame.requested_seconds)
      matching.push(segment)
      open.set(key, matching)
    }
  }
  return segments.sort((left, right) => left.start_seconds - right.start_seconds)
}

function scannedRanges(frames: RawOcrFrame[], interval: number, end: number): { start_seconds: number; end_seconds: number }[] {
  const ordered = [...frames].sort((left, right) => left.requested_seconds - right.requested_seconds)
  const ranges: { start_seconds: number; end_seconds: number }[] = []
  for (const frame of ordered) {
    const start = frame.requested_seconds, frameEnd = Math.min(end, start + interval), prior = ranges.at(-1)
    if (prior && start <= prior.end_seconds + interval * 0.25) prior.end_seconds = Math.max(prior.end_seconds, frameEnd)
    else ranges.push({ start_seconds: start, end_seconds: frameEnd })
  }
  return ranges
}

function timecode(seconds: number): string {
  const milliseconds = Math.max(0, Math.round(seconds * 1000))
  const ms = milliseconds % 1000, totalSeconds = Math.floor(milliseconds / 1000)
  const sec = totalSeconds % 60, totalMinutes = Math.floor(totalSeconds / 60)
  const min = totalMinutes % 60, hours = Math.floor(totalMinutes / 60)
  return `${String(hours).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
}

function mergedText(evidence: OcrEvidence): string {
  const header = [`OCR source: ${evidence.path}`, `Text source: ${evidence.text_source}`,
    `Scan status: ${evidence.scan_status}`, `Text status: ${evidence.text_status}`,
    `Scanned interval: ${timecode(evidence.interval.start_seconds)} - ${timecode(evidence.interval.end_seconds)}`,
    `Language: ${evidence.language_used ?? evidence.language_requested}`, '']
  const lines = evidence.failure_code === 'frame_extraction_failed'
    ? [`No frames were extracted. ${FRAME_EXTRACTION_NEXT_ACTION}`]
    : evidence.segments.map(segment => `[${timecode(segment.start_seconds)} - ${timecode(segment.end_seconds)}] [${segment.classification}] ${segment.text}`)
  return [...header, ...lines, ''].join('\n')
}

/** Resolve an executable package asset outside Electron ASAR while retaining source-tree paths in development.
 * @param moduleUrl - URL of the source or packaged OCR module.
 * @param engine - Selected bridge, defaulting to the existing Windows engine.
 * @returns Host path to the directly executable local bridge.
 */
export function ocrBridgeHostPath(moduleUrl = import.meta.url, engine: Config['ocrEngine'] = 'windows-native'): string {
  return fileURLToPath(new URL(engine === 'rapidocr' ? '../scripts/ocr_bridge.py' : '../scripts/ocr_bridge.ps1', moduleUrl))
    .replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2')
}

/**
 * The executable that runs the configured OCR bridge: the RapidOCR interpreter or Windows PowerShell.
 * @param config - Validated OCR engine settings.
 * @returns Configured executable name or path, before resolution.
 */
export function ocrBridgeExecutable(config: Config): string {
  return config.ocrEngine === 'rapidocr' ? config.ocrPythonPath : config.powershellPath
}

/**
 * Pair the recognizer's answers with the decoded frames they name. An answer for a frame that was not sent, a second
 * answer for one frame, or one recognized at another source time is not evidence for that frame and is dropped.
 * @param sent - Decoded frames sent to the recognizer.
 * @param answers - The recognizer's answers.
 * @returns Each answered frame with its answer, in answer order, and the sent frames left unanswered.
 */
export function matchRecognitions(sent: readonly ExtractedFrame[], answers: readonly BridgeFrame[]): {
  matched: { frame: ExtractedFrame; answer: BridgeFrame }[]
  unanswered: ExtractedFrame[]
} {
  const byId = new Map(sent.map(frame => [frame.id, frame])), matched: { frame: ExtractedFrame; answer: BridgeFrame }[] = []
  for (const answer of answers) {
    const frame = byId.get(answer.id)
    if (frame === undefined || Math.abs(frame.timestamp_seconds - answer.timestamp_seconds) > 0.001) continue
    matched.push({ frame, answer })
    byId.delete(answer.id)
  }
  return { matched, unanswered: [...byId.values()] }
}

/** A source whose timeline does not start at zero; OCR evidence cannot share the review's time basis. */
export class OcrTimestampOriginError extends Error {}

function printedSeconds(text: unknown): number {
  const match = typeof text === 'string' ? /^[+-]?(?:\d+(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?$/iu.exec(text) : null
  // Reject malformed and unrepresentable print formats; this is not an error allowance.
  const scale = 10 ** (Number(match?.[3] ?? 0) - (match?.[1] ?? match?.[2] ?? '').length)
  return match && Number.isFinite(scale) && scale > 0 ? Number(text) : NaN
}

interface OcrTimeBase { numerator: number; denominator: number }

function ocrTimeBase(value: unknown): OcrTimeBase {
  const match = typeof value === 'string' ? /^([1-9]\d*)\/([1-9]\d*)$/.exec(value) : null
  const numerator = Number(match?.[1]), denominator = Number(match?.[2])
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) {
    throw Error('OCR frame evidence omitted a valid source time base')
  }
  return { numerator, denominator }
}

function sourcePtsSeconds(pts: number, timeBase: OcrTimeBase): number {
  const ticks = pts * timeBase.numerator
  if (!Number.isSafeInteger(ticks) || ticks < 0) throw Error('OCR frame evidence has an invalid source PTS')
  // FFmpeg multiplies PTS by av_q2d(time_base), preserving this operation order.
  return (timeBase.numerator / timeBase.denominator) * pts
}

/** C printf rounds exact decimal half points to even; Number.toFixed rounds them up. */
function fixedTimestamp(seconds: number, digits: number): number {
  // Source text uses six decimals; selected frames are bounded to 24 hours.
  // Positive safe-integer PTS/time bases therefore constrain precision to 1..21.
  // Scaling by a power of two is exact. An odd integer proves a decimal half
  // point; BigInt then retains its parity without a second floating-point round.
  const binaryUnits = seconds * 2 ** (digits + 1)
  if (!Number.isSafeInteger(binaryUnits) || binaryUnits % 2 === 0) return Number(seconds.toFixed(digits))
  const lower = (BigInt(binaryUnits) * 5n ** BigInt(digits)) / 2n
  return Number(lower + lower % 2n) / 10 ** digits
}

function verifyBatchTimestamps(diagnostic: string, sourceTimeBase: OcrTimeBase,
  frames: readonly { pts: number }[], images: readonly Uint8Array[]): Map<number, Uint8Array> {
  const timeBases = [...diagnostic.matchAll(/\bconfig in time_base:\s*([^,\s]+)/gu)]
  if (timeBases.length === 0) throw Error('OCR frame batch omitted its decoded time base')
  for (const match of timeBases) {
    const decoded = ocrTimeBase(match[1])
    if (BigInt(decoded.numerator) * BigInt(sourceTimeBase.denominator)
      !== BigInt(sourceTimeBase.numerator) * BigInt(decoded.denominator)) {
      throw Error('OCR frame batch changed the source time base')
    }
  }
  const timestamps = [...diagnostic.matchAll(/\bn:\s*\d+\s+pts:\s*([+-]?\d+)\s+pts_time:\s*(\S+)/gu)]
  const byPts = new Map<number, Uint8Array>()
  for (const [index, image] of images.entries()) {
    const source = frames[index], match = timestamps[index]
    if (source === undefined || match === undefined) throw Error('OCR frame batch did not return the selected source frames')
    const pts = Number(match[1]), time = printedSeconds(match[2])
    if (!Number.isSafeInteger(pts) || pts !== source.pts) {
      throw Error('OCR frame batch did not return the selected source PTS')
    }
    const seconds = sourcePtsSeconds(pts, sourceTimeBase)
    // Older FFmpeg prints %.6g; newer versions retain at least six decimals.
    // Integer PTS and the proven time base remain authoritative in both cases.
    const significantDigits = seconds === 0 ? 6 : 5 - Math.floor(Math.log10(seconds))
    if (time !== fixedTimestamp(seconds, significantDigits) && time !== fixedTimestamp(seconds, Math.max(6, significantDigits))) {
      throw Error('OCR frame batch returned inconsistent source timestamp text')
    }
    byPts.set(pts, image)
  }
  if (timestamps.length !== images.length) throw Error('OCR frame batch did not return the selected source frames')
  return byPts
}

/** One probed source frame and the time it is displayed from. */
interface SourceFrame {
  /** Source presentation timestamp in the stream's time base. */
  pts: number
  /** Display start in source seconds, at FFprobe's printed precision. */
  time: number
  /** Display duration from frame or packet metadata, when the source reports one. */
  duration?: number
}

/** One requested sample time and the source frame displayed there. */
interface SelectedSample {
  /** Source frame displayed at the requested time. */
  frame: SourceFrame
  /** Caller-visible sample time. */
  requested: number
}

/**
 * Probe every source frame in one interval with the validated zero-origin clock.
 * @param ctx - Same-world subprocess runtime.
 * @param config - Validated OCR limits.
 * @param source - Verified process-local video path.
 * @param policy - Initiating Session's filesystem policy.
 * @param signal - Cancels the probe.
 * @param fromSeconds - Interval start; FFprobe seeks to the containing keyframe.
 * @param toSeconds - Exclusive interval end.
 * @returns Ordered source frames and the stream time base both sides were checked against.
 */
async function readSourceFrames(ctx: Context, config: Config, source: string,
  policy: ReturnType<Context['sandboxPolicy']['resolve']>, signal: AbortSignal, fromSeconds: number, toSeconds: number,
): Promise<{ frames: SourceFrame[]; timeBase: OcrTimeBase }> {
  const ffprobe = await ctx.subprocess.resolveExecutable(config.ffprobePath, undefined, signal)
  const probe = await Media.runMedia(ctx, [ffprobe, '-v', 'error', '-protocol_whitelist', 'file,pipe',
    '-select_streams', 'v:0', '-read_intervals', `${fromSeconds}%${toSeconds}`,
    '-show_entries', 'format=start_time:stream=start_time,time_base:frame=best_effort_timestamp,best_effort_timestamp_time,duration_time,pkt_duration_time', '-of', 'json', source],
  policy, signal, { timeoutMs: config.ocrCommandTimeoutMs, graceMs: config.graceMs, maxBytes: config.maxOcrBatchImageBytes })
  const parsed: unknown = JSON.parse(Buffer.from(probe.bytes).toString('utf8'))
  if (!parsed || typeof parsed !== 'object' || !('frames' in parsed) || !Array.isArray(parsed.frames)
    || !('streams' in parsed) || !Array.isArray(parsed.streams) || parsed.streams.length !== 1) {
    throw Error('OCR frame probe did not return source timestamps')
  }
  const stream: unknown = parsed.streams[0]
  const format: unknown = 'format' in parsed ? parsed.format : undefined
  if (!stream || typeof stream !== 'object' || !('start_time' in stream) || Number(stream.start_time) !== 0
    || !format || typeof format !== 'object' || !('start_time' in format) || Number(format.start_time) !== 0) {
    throw new OcrTimestampOriginError('OCR暂不支持非零或未知起点的视频时间轴；请保留原片并使用零起点副本重新审看。')
  }
  const timeBase = ocrTimeBase('time_base' in stream ? stream.time_base : undefined)
  const frames: SourceFrame[] = []
  const seenPts = new Set<number>(), rawFrames: readonly unknown[] = parsed.frames
  for (const row of rawFrames) {
    if (!row || typeof row !== 'object' || !('best_effort_timestamp' in row) || !('best_effort_timestamp_time' in row)) {
      throw Error('OCR frame probe omitted a source timestamp')
    }
    const pts = Number(row.best_effort_timestamp), time = printedSeconds(row.best_effort_timestamp_time)
    const previous = frames.at(-1)
    if (!Number.isSafeInteger(pts) || seenPts.has(pts) || !Number.isFinite(time) || time < 0
      || (previous !== undefined && time <= previous.time)) {
      throw Error('OCR source timestamps are invalid or unordered')
    }
    if (time !== fixedTimestamp(sourcePtsSeconds(pts, timeBase), 6)) {
      throw Error('OCR source timestamp text does not match its PTS and time base')
    }
    const rawDuration = 'duration_time' in row ? row.duration_time : 'pkt_duration_time' in row ? row.pkt_duration_time : undefined
    const duration = Number(rawDuration)
    frames.push({ pts, time, ...(Number.isFinite(duration) && duration > 0 ? { duration } : {}) })
    seenPts.add(pts)
  }
  return { frames, timeBase }
}

/**
 * Map each sample time to the source frame displayed there.
 * @param frames - Ordered source frames covering the samples and the frame after them.
 * @param start - First sample time in source seconds.
 * @param count - Number of samples.
 * @param interval - Seconds between samples.
 * @returns One selection per sample, or undefined when a sample has no displayed source frame.
 */
function selectSampleFrames(frames: readonly SourceFrame[], start: number, count: number, interval: number): SelectedSample[] | undefined {
  const selected: SelectedSample[] = []
  // Sample times increase, so one forward walk finds every containing frame.
  let position = 0
  for (let index = 0; index < count; index += 1) {
    const requested = start + index * interval, requestedUs = Math.round(requested * 1_000_000)
    while (position + 1 < frames.length && Math.round((frames[position + 1] as SourceFrame).time * 1_000_000) <= requestedUs) position += 1
    const frame = frames[position], next = frames[position + 1]
    const displayEnd = next?.time ?? (frame?.duration === undefined ? undefined : frame.time + frame.duration)
    if (!frame || Math.round(frame.time * 1_000_000) > requestedUs || displayEnd === undefined
      || Math.round(displayEnd * 1_000_000) <= requestedUs) return undefined
    selected.push({ frame, requested })
  }
  return selected
}

/**
 * Probe the frames around one batch of samples, select the frame displayed at each sample and decode those frames.
 * @param ctx - Same-world subprocess runtime.
 * @param config - Validated OCR limits.
 * @param source - Verified process-local video path.
 * @param ffmpeg - Resolved media executable.
 * @param policy - Initiating Session's filesystem policy.
 * @param signal - Cancels probing and decoding.
 * @param start - First sample time in source seconds.
 * @param count - Number of samples.
 * @param interval - Seconds between samples.
 * @param sourceDuration - Probed source duration bounding every probe window.
 * @returns One encoded image per sample, in request order; a missing image ends the list.
 */
export async function extractOcrBatch(ctx: Context, config: Config, source: string, ffmpeg: string,
  policy: ReturnType<Context['sandboxPolicy']['resolve']>, signal: AbortSignal, start: number, count: number,
  interval: number, sourceDuration: number): Promise<ExtractedFrame[]> {
  // Probe the frames surrounding the sampling windows before selecting visible frames.
  const startUs = Math.round(start * 1_000_000), endUs = Math.round((start + count * interval) * 1_000_000)
  // One sampling window reaches past the last requested time at any frame rate above 1/interval; the loop below widens it otherwise.
  let probeEnd = Math.min(sourceDuration, start + count * interval)
  let probeStartUs = startUs
  let probed: { frames: SourceFrame[]; timeBase: OcrTimeBase }
  let selected: SelectedSample[]
  for (;;) {
    probed = await readSourceFrames(ctx, config, source, policy, signal, probeStartUs / 1_000_000, probeEnd)
    const lastRequest = start + (count - 1) * interval
    if ((probed.frames.at(-1)?.time ?? -1) > lastRequest || probeEnd >= sourceDuration || probeStartUs !== startUs) {
      const candidates = selectSampleFrames(probed.frames, start, count, interval)
      if (candidates !== undefined) { selected = candidates; break }
      if (probeStartUs === 0) throw Error('OCR source has no frame covering a requested sample')
      probeStartUs = 0
      continue
    }
    probeEnd = Math.min(sourceDuration, start + (probeEnd - start) * 2)
  }
  const unique = [...new Map(selected.map(item => [item.frame.pts, item.frame])).values()]
  const selection = unique.map(frame => `eq(pts\\,${frame.pts})`).join('+')
  const output = await Media.runMedia(ctx, [ffmpeg, '-nostdin', '-hide_banner', '-loglevel', 'info',
    '-protocol_whitelist', 'file,pipe', '-ss', String(startUs / 1_000_000), '-noaccurate_seek', '-copyts', '-i', source,
    '-to', String(endUs / 1_000_000), '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', `select=${selection},trim=end_frame=${unique.length},scale=w='min(${config.ocrFrameMaxDimension},iw)':h='min(${config.ocrFrameMaxDimension},ih)':force_original_aspect_ratio=decrease,showinfo`,
    '-fps_mode', 'passthrough', '-frames:v', String(unique.length), '-c:v', 'mjpeg', '-q:v', String(config.ocrFrameJpegQuality),
    '-f', 'image2pipe', 'pipe:1'], policy, signal, { timeoutMs: config.ocrCommandTimeoutMs,
    graceMs: config.graceMs, maxBytes: config.maxOcrBatchImageBytes, maxDiagnosticBytes: config.maxOcrDiagnosticBytes })
  const images = splitMjpeg(output.bytes)
  const byPts = verifyBatchTimestamps(output.diagnostic, probed.timeBase, unique, images)
  const extracted: ExtractedFrame[] = []
  for (const item of selected) {
    const bytes = byPts.get(item.frame.pts)
    if (bytes === undefined) break
    extracted.push({ id: `frame-${randomUUID()}`, pts: item.frame.pts, requested_seconds: item.requested,
      timestamp_seconds: item.frame.time, bytes })
  }
  return extracted
}

/** One encoded image sent to the recognizer. */
export interface BridgeInput {
  /** Identity the recognizer echoes back on its answer. */
  id: string
  /** Source time reported to the recognizer and echoed back. */
  timestamp_seconds: number
  /** Encoded image bytes. */
  bytes: Uint8Array
}

/** One OCR recognizer for a whole `video_ocr` call; RapidOCR stays loaded between batches. */
export interface BridgeRunner {
  /**
   * Recognize one encoded batch.
   * @param language - Requested recognition language.
   * @param frames - Encoded frames in source order.
   * @returns The bridge's validated result.
   */
  run(language: OcrLanguage, frames: BridgeInput[]): Promise<BridgeResult>
  /** Close the recognizer and await its process. */
  close(): Promise<void>
}

/**
 * Start the configured local recognizer for one operation.
 * @param ctx - Host context owning subprocess, filesystem and sandbox services.
 * @param config - Validated OCR engine and bridge limits.
 * @param policy - Calling Session's execution policy.
 * @param signal - Cancels the recognizer process.
 * @param executable - Resolved interpreter or PowerShell executable.
 * @param script - Resolved bridge script inside the execution world.
 * @returns The recognizer, which stays loaded until closed.
 */
export function openBridge(ctx: Context, config: Config, policy: ReturnType<Context['sandboxPolicy']['resolve']>, signal: AbortSignal,
  executable: string, script: string): BridgeRunner {
  const request = (language: OcrLanguage, frames: BridgeInput[]): string => {
    const stdin = JSON.stringify({ language, ...(config.ocrEngine === 'rapidocr' ? { cpu_threads: config.ocrCpuThreads } : {}),
      frames: frames.map(frame => ({ id: frame.id, timestamp_seconds: frame.timestamp_seconds,
        image_base64: Buffer.from(frame.bytes).toString('base64') })) })
    if (Buffer.byteLength(stdin, 'utf8') > config.maxOcrBridgeInputBytes) throw Error('OCR bridge input exceeds its byte limit')
    return stdin
  }
  if (config.ocrEngine !== 'rapidocr') {
    return { close: () => Promise.resolve(), run: async (language, frames) => {
      const command = [executable, '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
      const output = await Media.runMedia(ctx, command,
        policy, signal, { timeoutMs: config.ocrCommandTimeoutMs, graceMs: config.graceMs,
          maxBytes: config.maxOcrOutputBytes, maxDiagnosticBytes: config.maxOcrDiagnosticBytes, stdin: request(language, frames) })
      return parseOcrBridgeResult(output.bytes)
    } }
  }
  let worker: Promise<Media.MediaWorker> | undefined
  return {
    run: async (language, frames) => {
      const line = request(language, frames)
      worker ??= Media.openMediaWorker(ctx, [executable, '-I', '-B', '-X', 'utf8', script, '--serve'], policy, signal,
        { graceMs: config.graceMs, maxDiagnosticBytes: config.maxOcrDiagnosticBytes })
      const limits = { timeoutMs: config.ocrCommandTimeoutMs, maxBytes: config.maxOcrOutputBytes }
      return parseOcrBridgeResult(await (await worker).request(line, limits))
    },
    close: async () => { await worker?.then(async (opened) => { await opened.close() }, () => undefined) },
  }
}

function textStatus(scanStatus: ScanStatus, frames: RawOcrFrame[], segments: OcrSegment[]): TextStatus {
  if (segments.length) return 'candidate_text_detected'
  if (scanStatus !== 'complete') return 'indeterminate'
  return frames.every(frame => frame.lines.length === 0) ? 'no_text_detected' : 'indeterminate'
}

/** Text recognized in still images by the configured local engine. */
export type StillOcrResult =
  | { status: 'ok' | 'partial'; language_used: string; lines: Map<string, string[]> }
  | { status: 'unavailable'; failure_code: NonNullable<OcrEvidence['failure_code']> }

/**
 * Recognize text in complete still images with the same local bridge as `video_ocr`.
 * @param ctx - Host context owning subprocess, filesystem and sandbox services.
 * @param config - Validated OCR engine and bridge limits.
 * @param policy - Calling Session's execution policy.
 * @param signal - Cancels extraction and bridge processes.
 * @param images - Caller-keyed encoded images the bridge's decoder accepts.
 * @param language - OCR language requested for every image.
 * @returns Recognized line text per supplied key; `partial` when a batch failed, `unavailable` when the engine cannot run.
 */
export async function recognizeStillImages(ctx: Context, config: Config, policy: ReturnType<Context['sandboxPolicy']['resolve']>,
  signal: AbortSignal, images: readonly { id: string; bytes: Uint8Array }[], language: OcrLanguage): Promise<StillOcrResult> {
  if (config.ocrEngine === 'windows-native' && platform() !== 'win32') return { status: 'unavailable', failure_code: 'windows_only' }
  const script = ctx.fs.processPathFromHostPath(ocrBridgeHostPath(import.meta.url, config.ocrEngine))
  if (script === undefined) return { status: 'unavailable', failure_code: 'ocr_runtime_unavailable' }
  let executable: string
  try {
    executable = await ctx.subprocess.resolveExecutable(ocrBridgeExecutable(config), undefined, signal)
  } catch {
    signal.throwIfAborted()
    return { status: 'unavailable', failure_code: 'ocr_runtime_unavailable' }
  }
  const lines = new Map<string, string[]>()
  // A successful bridge answer always names the language it recognized, and only those answers record lines.
  let languageUsed = '', failed = false
  const bridge = openBridge(ctx, config, policy, signal, executable, script)
  try {
    for (let offset = 0; offset < images.length; offset += config.ocrBatchFrames) {
      const batch = images.slice(offset, offset + config.ocrBatchFrames)
      let result: BridgeResult
      try {
        result = await bridge.run(language,
          batch.map(image => ({ id: image.id, requested_seconds: 0, timestamp_seconds: 0, bytes: image.bytes })))
      } catch {
        signal.throwIfAborted()
        failed = true
        continue
      }
      if (!result.ok) {
        if (result.code === 'language_unavailable' || result.code === 'ocr_engine_unavailable') {
          return { status: 'unavailable', failure_code: result.code }
        }
        failed = true
        continue
      }
      languageUsed = result.language_used
      for (const frame of result.frames) lines.set(frame.id, frame.lines.map(item => item.text))
    }
  } finally {
    await bridge.close()
  }
  if (lines.size === 0) return { status: 'unavailable', failure_code: 'ocr_runtime_unavailable' }
  return { status: failed || lines.size < images.length ? 'partial' : 'ok', lines, language_used: languageUsed }
}

/** Recognized frames and failures of one call, from prepared recognitions or from live extraction. */
interface OcrOutcome {
  frames: RawOcrFrame[]
  failed: number[]
  languageUsed: string | undefined
  failureCode: OcrEvidence['failure_code']
}

/**
 * Model-facing sentence for a source whose OCR is not ready yet.
 * @param progress - Ready intervals and estimated wait of the preparation.
 * @returns Chinese guidance naming what is ready, the expected wait and what to do meanwhile.
 */
export function preparingNotice(progress: VideoOcrPreparing['preparation']): string {
  const ready = progress.ready_ranges.length === 0 ? '还没有已好的区间'
    : `已好的区间：${progress.ready_ranges.map(range => `${range.start_seconds}–${range.end_seconds} 秒`).join('、')}`
  const wait = progress.estimated_wait_seconds < 90 ? `约 ${progress.estimated_wait_seconds} 秒`
    : `约 ${Math.round(progress.estimated_wait_seconds / 60)} 分钟`
  return `这个视频的字幕识别正在后台准备，已排到最前；${ready}；全部完成预计还要${wait}。`
    + '已好的区间现在就能用 video_ocr 读取；其余部分先做别的集或别的步骤，过后再调用这一段。不要连续重试等待，也不要在 bash 里另跑 FFmpeg 或 OCR。'
}

/** Register local OCR without adding any cloud or ASR fallback path.
 * @param ctx - Host context owning tool, filesystem, subprocess and sandbox services.
 * @param config - Validated video inspection and OCR deployment limits.
 * @param runtime - Call ownership; only live extraction and recognition hold a media slot.
 * @param prep - Preprocessing store of this registration; undefined when the deployment configures none.
 * @param dramas - Drama read-ahead whose window a call moves forward; undefined without `drama_prep`.
 */
export function applyVideoOcr(ctx: Context, config: Config, runtime: OcrRuntime, prep: VideoPrep | undefined,
  dramas: DramaReadAhead | undefined): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'video_ocr',
    description: 'Recognize visible text from bounded, timestamped samples of a local video with the configured offline OCR engine. '
      + 'Returns raw evidence JSON, merged text, source timestamps and explicit scan coverage. '
      + 'A partial or failed scan is indeterminate, never proof that the video has no subtitles. '
      + 'Persistent text remains a content candidate; visual persistence does not identify watermarks or non-narrative text. This tool never invokes audio transcription.'
      + (prep === undefined ? '' : ' Videos are prepared in the background. When this video is not ready yet, the result has scan_status=preparing '
        + 'with the ready ranges and an estimated wait instead of evidence files: use the ready ranges or other work first and call again later; '
        + 'never run FFmpeg or OCR in a shell instead.'),
    parameters: {
      file_path: { type: 'string', required: true, description: 'Local video path in the current Session filesystem.' },
      start_seconds: { type: 'number', description: 'Inclusive source range start; default 0.' },
      end_seconds: { type: 'number', description: `Exclusive source range end; default video end. One call scans at most ${config.ocrMaxRangeSeconds}s and ${config.ocrMaxFrames} frames; continue from next_start_seconds.` },
      frame_interval_seconds: { type: 'number', description: `OCR sample spacing; default ${config.ocrFrameIntervalSeconds}s.` },
      language: { type: 'string', enum: ['auto', 'zh-Hans-CN', 'zh-Hant-TW', 'en-US'], description: `OCR language; default ${config.ocrLanguage}. Missing requested language returns an explicit failure and never falls back to ASR.` },
      raw_json_path: { type: 'string', description: 'Optional new raw evidence JSON path inside the workspace. Existing files are never replaced.' },
      merged_text_path: { type: 'string', description: 'Optional new timestamped text path inside the workspace. Existing files are never replaced.' },
    },
    output: {
      schema: outputSchema,
      preserveBodyMeta: true,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => value.scan_status === 'preparing'
        ? { path: value.path, sourceVersion: value.source_version, scanStatus: value.scan_status }
        : { path: value.path, rawJsonPath: value.raw_json_path,
          rawJsonSha256: value.raw_json_sha256, sourceVersion: value.source_version,
          mergedTextPath: value.merged_text_path, scanStatus: value.scan_status, textStatus: value.text_status },
    },
    presentCall: args => ({ card: 'generic', title: 'video_ocr', kind: 'read', locations: [{ path: args.file_path }] }),
    isConcurrencySafe: () => true,
    execute: (args, exec) => runtime.track(exec, async (signal): Promise<VideoOcrResult | VideoOcrPreparing> => {
      const policy = ctx.sandboxPolicy.resolve(exec.agent ? { session: exec.agent.session } : {})
      const target = await ctx.fs.resolve(args.file_path, { cwd: policy.workspaceRoot, signal })
      const info = await ctx.fs.stat(target, signal)
      if (info?.type !== 'file' || info.size === undefined || info.size > config.maxSourceBytes) {
        throw Error('Video source must be an existing regular file within maxSourceBytes')
      }
      await ctx.fs.readByteRange(target, { offset: 0, length: 1 }, signal)
      const source = ctx.fs.processPath(target)
      const metadata = await Media.probeVideo(ctx, config.ffprobePath, source, policy, signal,
        { timeoutMs: config.commandTimeoutMs, graceMs: config.graceMs }, 'video')
      if (metadata.duration_seconds > config.maxDurationSeconds || metadata.width * metadata.height > config.maxSourcePixels) {
        throw Error('Video duration or encoded image area exceeds deployment limits')
      }
      const start = args.start_seconds ?? 0, requestedEnd = args.end_seconds ?? metadata.duration_seconds
      const interval = args.frame_interval_seconds ?? config.ocrFrameIntervalSeconds
      if (!Number.isFinite(start) || start < 0 || start >= metadata.duration_seconds || !Number.isFinite(requestedEnd)
        || requestedEnd <= start || requestedEnd > metadata.duration_seconds || !Number.isFinite(interval)
        || interval < config.ocrMinFrameIntervalSeconds || interval > config.ocrMaxFrameIntervalSeconds) {
        throw Error('OCR range and frame interval are outside deployment bounds')
      }
      const boundedEnd = Math.min(requestedEnd, start + config.ocrMaxRangeSeconds, start + config.ocrMaxFrames * interval)
      const planned = Array.from({ length: Math.min(config.ocrMaxFrames, Math.ceil((boundedEnd - start) / interval)) },
        (_, index) => start + index * interval).filter(timestamp => timestamp < boundedEnd)
      const rawTarget = await ctx.fs.resolve(args.raw_json_path ?? `.muse/video-ocr/${randomUUID()}.json`, { cwd: policy.workspaceRoot, signal })
      const textTarget = await ctx.fs.resolve(args.merged_text_path ?? `.muse/video-ocr/${randomUUID()}.txt`, { cwd: policy.workspaceRoot, signal })
      const root = await ctx.fs.resolve(policy.workspaceRoot, { signal })
      if (!ctx.fs.contains(root, rawTarget) || !ctx.fs.contains(root, textTarget) || rawTarget.displayPath === textTarget.displayPath) {
        throw Error('OCR outputs must be distinct paths inside the current workspace')
      }
      if (await ctx.fs.stat(rawTarget, signal) !== undefined || await ctx.fs.stat(textTarget, signal) !== undefined) {
        throw Error('OCR output paths must not already exist')
      }
      const language = args.language ?? config.ocrLanguage
      let outcome: OcrOutcome | undefined
      dramas?.touch(target)
      // Prepared recognitions exist only for the deployment's default language, on an engine that can run here.
      if (prep !== undefined && language === config.ocrLanguage && (config.ocrEngine !== 'windows-native' || platform() === 'win32')) {
        const prepSource = { target, info, metadata, policy }
        const key = await prep.key(prepSource, signal)
        const read = () => prep.cached(key, start, planned.length, interval)
        let cached = await read()
        if (cached === undefined && prep.covers(start, planned.length, interval, metadata.duration_seconds)) {
          prep.request(key, prepSource, PREP_WAITING_PRIORITY)
          const waited = await prep.await(key, read, signal)
          if (waited.kind === 'timeout') {
            const preparation = await prep.progress(key, metadata.duration_seconds)
            return { path: target.displayPath, source_version: info.version, duration_seconds: metadata.duration_seconds,
              text_source: 'ocr', interval: { start_seconds: start, end_seconds: boundedEnd }, scan_status: 'preparing',
              language_requested: language, preparation, notice: preparingNotice(preparation) }
          }
          if (waited.kind === 'cached') cached = waited.cached
        }
        if (cached !== undefined) outcome = { frames: cached.frames, failed: [], languageUsed: cached.languageUsed, failureCode: undefined }
      }
      // A request outside the default grid or language, or one whose preparation failed, decodes and recognizes in this call.
      outcome ??= config.ocrEngine === 'windows-native' && platform() !== 'win32'
        ? { frames: [], failed: [...planned], languageUsed: undefined, failureCode: 'windows_only' }
        : await runtime.capacity(exec, signal, media => recognizeLive(media))
      const { frames, failed, languageUsed, failureCode } = outcome
      frames.sort((left, right) => left.requested_seconds - right.requested_seconds)
      const truncated = boundedEnd < requestedEnd
      const scanStatus: ScanStatus = frames.length === 0 ? 'failed' : failed.length || truncated ? 'partial' : 'complete'
      const segments = classifyAndMerge(frames, { frameIntervalSeconds: interval,
        persistentTextMinFrames: config.ocrPersistentTextMinFrames,
        persistentTextMinSeconds: config.ocrPersistentTextMinSeconds, overlayMinIou: config.ocrOverlayMinIou })
      const status = textStatus(scanStatus, frames, segments)
      const coverage: OcrEvidence['coverage'] = { planned_frame_count: planned.length,
        processed_frame_count: frames.length, failed_frame_count: failed.length, frame_interval_seconds: interval,
        scanned_ranges: scannedRanges(frames, interval, boundedEnd),
        unscanned_ranges: truncated ? [{ start_seconds: boundedEnd, end_seconds: requestedEnd, reason: 'deployment_limit' }] : [],
        failed_timestamps_seconds: failed.sort((left, right) => left - right) }
      const evidence: OcrEvidence = { schema_version: 1, evidence_algorithm: 'decoded-pts-spatial-v2', path: target.displayPath, source_version: info.version,
        duration_seconds: metadata.duration_seconds, text_source: 'ocr', language_requested: language,
        ...languageUsed === undefined ? {} : { language_used: languageUsed }, interval: { start_seconds: start, end_seconds: boundedEnd },
        scan_status: scanStatus, text_status: status, coverage, frames, segments,
        ...failureCode === undefined ? {} : { failure_code: failureCode } }
      if ((await ctx.fs.stat(target, signal))?.version !== info.version) throw Error('Video changed during OCR; scan the current source again')
      const raw = JSON.stringify(evidence, null, 2) + '\n', text = mergedText(evidence)
      await ctx.fs.writeText(rawTarget, raw, { kind: 'createIfAbsent' }, signal, policy)
      await ctx.fs.writeText(textTarget, text, { kind: 'createIfAbsent' }, signal, policy)
      if (await ctx.fs.readText(rawTarget, signal) !== raw || await ctx.fs.readText(textTarget, signal) !== text) {
        throw Error('OCR output readback did not match')
      }
      signal.throwIfAborted()
      ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
      return { path: target.displayPath, source_version: info.version, duration_seconds: metadata.duration_seconds,
        text_source: 'ocr', interval: evidence.interval, scan_status: scanStatus, text_status: status, coverage,
        segment_count: segments.length,
        persistent_text_count: segments.filter(segment => segment.classification === 'persistent_text_candidate').length,
        preview_segments: segments.slice(0, config.ocrPreviewSegments).map(({ evidence_frame_ids, ...segment }) => ({
          ...segment, evidence_frame_count: evidence_frame_ids.length,
        })), raw_json_path: rawTarget.displayPath, raw_json_sha256: createHash('sha256').update(raw).digest('hex'),
        merged_text_path: textTarget.displayPath, language_requested: evidence.language_requested,
        ...languageUsed === undefined ? {} : { language_used: languageUsed },
        ...failureCode === undefined ? {} : { failure_code: failureCode },
        ...failureCode === 'frame_extraction_failed' ? { next_action: FRAME_EXTRACTION_NEXT_ACTION } : {},
        ...boundedEnd < requestedEnd ? { next_start_seconds: boundedEnd } : {} }

      async function recognizeLive(media: AbortSignal): Promise<OcrOutcome> {
        const frames: RawOcrFrame[] = [], failed: number[] = []
        let languageUsed: string | undefined, failureCode: OcrEvidence['failure_code']
        const script = ctx.fs.processPathFromHostPath(ocrBridgeHostPath(import.meta.url, config.ocrEngine))
        if (script === undefined) return { frames, failed: [...planned], languageUsed, failureCode: 'ocr_runtime_unavailable' }
        let ffmpeg: string, executable: string
        try {
          ffmpeg = await ctx.subprocess.resolveExecutable(config.ffmpegPath, undefined, media)
          executable = await ctx.subprocess.resolveExecutable(ocrBridgeExecutable(config), undefined, media)
        } catch {
          media.throwIfAborted()
          return { frames, failed: [...planned], languageUsed, failureCode: 'ocr_runtime_unavailable' }
        }
        const bridge = openBridge(ctx, config, policy, media, executable, script)
        // Frames of the next batch are extracted while the recognizer works on this batch; each is still read in batch order.
        const prefetchStop = new AbortController(), prefetchSignal = AbortSignal.any([media, prefetchStop.signal])
        const extractAt = (offset: number) => extractOcrBatch(ctx, config, source, ffmpeg, policy, prefetchSignal,
          start + offset * interval, Math.min(config.ocrBatchFrames, planned.length - offset), interval, metadata.duration_seconds)
          .then(extracted => ({ extracted }), (error: unknown) => ({ error }))
        let ahead = extractAt(0)
        let extractedAnyFrame = false
        try {
          for (let offset = 0; offset < planned.length; offset += config.ocrBatchFrames) {
            const batchPlan = planned.slice(offset, offset + config.ocrBatchFrames)
            const batch = await ahead
            if (offset + config.ocrBatchFrames < planned.length) ahead = extractAt(offset + config.ocrBatchFrames)
            if ('error' in batch) {
              media.throwIfAborted()
              if (batch.error instanceof OcrTimestampOriginError) throw batch.error
              failed.push(...batchPlan)
              continue
            }
            const extracted = batch.extracted
            const missing = batchPlan.slice(extracted.length)
            failed.push(...missing)
            if (extracted.length === 0) continue
            extractedAnyFrame = true
            let result: BridgeResult
            try {
              result = await bridge.run(language, extracted)
            }
            catch {
              media.throwIfAborted()
              failed.push(...extracted.map(frame => frame.requested_seconds))
              failureCode = 'ocr_runtime_unavailable'
              failed.push(...planned.slice(offset + batchPlan.length))
              break
            }
            if (!result.ok) {
              failed.push(...extracted.map(frame => frame.requested_seconds))
              if (result.code === 'language_unavailable' || result.code === 'ocr_engine_unavailable') {
                failureCode = result.code
                failed.push(...planned.slice(offset + batchPlan.length))
                break
              } else failureCode = 'ocr_runtime_unavailable'
              continue
            }
            languageUsed = result.language_used
            const { matched, unanswered } = matchRecognitions(extracted, result.frames)
            for (const { frame, answer } of matched) {
              frames.push({ id: answer.id, requested_seconds: frame.requested_seconds, timestamp_seconds: answer.timestamp_seconds,
                image_width: answer.image_width, image_height: answer.image_height, lines: answer.lines })
            }
            failed.push(...unanswered.map(frame => frame.requested_seconds))
          }
        } finally {
          prefetchStop.abort()
          await ahead
          await bridge.close()
        }
        if (planned.length > 0 && !extractedAnyFrame && failureCode === undefined) failureCode = 'frame_extraction_failed'
        return { frames, failed, languageUsed, failureCode }
      }
    }),
  })), 'video-inspect: local OCR')
}
