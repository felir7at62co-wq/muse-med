/** Content identity and processing version of one preprocessing cache entry. */
import { createHash } from 'node:crypto'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'

/** Host-issued identity of one video's preprocessing entry; identical bytes map to one key wherever they sit. */
export type PrepKey = Branded<'PrepKey'>

/** Brand a digest computed from verified source facts.
 * @param value - Hex digest of the source content and its processing version.
 * @returns The same digest carrying the preprocessing brand.
 */
export const PrepKey = brandString<PrepKey>

/** Bytes hashed from each end of a source; both ends of a file shorter than twice this size overlap. */
export const PREP_EDGE_BYTES = 4 * 1024 * 1024

/** Stored entry layout version; raising it makes every earlier entry unusable. */
export const PREP_FORMAT_VERSION = 1

/** OCR evidence algorithm whose per-frame output a stored recognition holds. */
export const PREP_OCR_ALGORITHM = 'decoded-pts-spatial-v2'

/**
 * Deployment values whose change alters a stored OCR recognition. Sampling spacing, batch sizes and text-merge
 * thresholds are absent: recognitions are stored per source frame and merged for each call.
 */
export interface OcrVersionInputs {
  /** Local OCR engine. */
  ocrEngine: string
  /** SHA-256 of the packaged bridge script, which pins the recognizer runtime and model digests. */
  bridgeSha256: string
  /** CPU threads the recognizer uses. */
  ocrCpuThreads: number
  /** Recognition language of prepared frames. */
  ocrLanguage: string
  /** Largest decoded OCR frame dimension. */
  ocrFrameMaxDimension: number
  /** FFmpeg JPEG quantizer of OCR input frames. */
  ocrFrameJpegQuality: number
}

/**
 * Hash every input of a stored recognition into one version string.
 * @param inputs - Deployment values and the bridge digest.
 * @returns Stable SHA-256 hex digest of the ordered inputs and the stored-layout and algorithm versions.
 */
export function ocrProcessingVersion(inputs: OcrVersionInputs): string {
  return createHash('sha256').update(JSON.stringify([PREP_FORMAT_VERSION, PREP_OCR_ALGORITHM, inputs.ocrEngine,
    inputs.bridgeSha256, inputs.ocrCpuThreads, inputs.ocrLanguage, inputs.ocrFrameMaxDimension,
    inputs.ocrFrameJpegQuality])).digest('hex')
}

/** Facts that identify one source's content. */
export interface PrepContentFacts {
  /** Source file size in bytes. */
  size: number
  /** SHA-256 of the first `min(size, PREP_EDGE_BYTES)` bytes. */
  headSha256: string
  /** SHA-256 of the last `min(size, PREP_EDGE_BYTES)` bytes. */
  tailSha256: string
  /** Probed source duration in seconds. */
  durationSeconds: number
  /** Processing version of the outputs stored under this key. */
  processing: string
}

/**
 * Derive the content key shared by every copy of the same bytes.
 * @param facts - Size, both edge digests, probed duration and processing version.
 * @returns Preprocessing key; paths, filesystem versions and modification times are deliberately absent.
 */
export function contentKey(facts: PrepContentFacts): PrepKey {
  return PrepKey(createHash('sha256').update(JSON.stringify([facts.size, facts.headSha256, facts.tailSha256,
    facts.durationSeconds, facts.processing])).digest('hex'))
}
