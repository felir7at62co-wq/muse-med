/** Uploaded audio references are file sources, separate from trusted character image identities. */
import { JubianError } from '@deepseek-ai/dsh-jubian'

/** Maximum duration of one Jubian reference audio, in seconds. */
export const REFERENCE_AUDIO_MAX_SECONDS = 15

/** Measured PCM WAV information returned by reference-audio upload. */
export interface ReferenceAudio {
  format: 'wav'
  content_type: 'audio/wav'
  extension: '.wav'
  duration_seconds: number
  sample_rate: number
  channels: number
}

/**
 * Measure a complete PCM WAV reference using its actual sample bytes.
 * @param bytes - Local file contents; filenames and supplied duration labels are ignored.
 * @returns The measured duration, rate, channels and upload media type.
 */
export function readReferenceAudio(bytes: Uint8Array): ReferenceAudio {
  const refuse = (): never => { throw new JubianError('INVALID_ARGUMENT', 'Use a complete PCM WAV reference of at most 15 seconds; extract a 2-second voice sample first') }
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (data.length < 44 || data.toString('ascii', 0, 4) !== 'RIFF'
    || data.toString('ascii', 8, 12) !== 'WAVE' || data.readUInt32LE(4) + 8 !== data.length) refuse()
  let sampleRate = 0, channels = 0, blockAlign = 0, sampleBytes = 0
  for (let offset = 12; offset + 8 <= data.length;) {
    const tag = data.toString('ascii', offset, offset + 4)
    const length = data.readUInt32LE(offset + 4)
    const start = offset + 8
    if (start + length > data.length) refuse()
    if (tag === 'fmt ') {
      if (length < 16 || data.readUInt16LE(start) !== 1 || data.readUInt16LE(start + 14) !== 16) refuse()
      channels = data.readUInt16LE(start + 2)
      sampleRate = data.readUInt32LE(start + 4)
      blockAlign = data.readUInt16LE(start + 12)
      if (![1, 2].includes(channels) || sampleRate < 8000 || sampleRate > 96000
        || blockAlign !== channels * 2 || data.readUInt32LE(start + 8) !== sampleRate * blockAlign) refuse()
    } else if (tag === 'data') {
      if (sampleBytes !== 0) refuse()
      sampleBytes = length
    }
    offset = start + length + (length % 2)
  }
  if (!blockAlign || !sampleRate || !sampleBytes || sampleBytes % blockAlign !== 0) refuse()
  const duration = sampleBytes / blockAlign / sampleRate
  if (duration > REFERENCE_AUDIO_MAX_SECONDS) refuse()
  return { format: 'wav', content_type: 'audio/wav', extension: '.wav', duration_seconds: duration,
    sample_rate: sampleRate, channels }
}

/** Maximum characters of one reference key or file name a rejection detail may quote. */
const REFERENCE_LABEL_LIMIT = 40

/**
 * Quote one reference field in a rejection detail.
 *
 * The detail reaches the model, so a value that could carry a signed URL,
 * a credential or provider boilerplate is replaced instead of copied, and a
 * long value is cut after {@link REFERENCE_LABEL_LIMIT} characters.
 * @param value - A material's `materialKey`, `fileName` or `materialName`.
 * @returns The quoted single-line value, or null when it is absent or unreadable.
 */
function referenceText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (text.includes('://')) return '<url-like>'
  return JSON.stringify(text.length > REFERENCE_LABEL_LIMIT ? `${text.slice(0, REFERENCE_LABEL_LIMIT)}…` : text)
}

/**
 * Name one rejected audio reference by its key and file name.
 * @param material - The material whose rule failed.
 * @returns A label such as `Audio reference materialKey="voice" fileName="voice.wav"`.
 */
function referenceLabel(material: Record<string, unknown>): string {
  const fields: string[] = []
  const key = referenceText(material.materialKey)
  if (key !== null) fields.push(`materialKey=${key}`)
  const name = referenceText(material.fileName) ?? referenceText(material.materialName)
  fields.push(`fileName=${name ?? '<none>'}`)
  return `Audio reference ${fields.join(' ')}`
}

/**
 * Validate an uploaded audio row without requiring a character-image parent ID.
 * @param material - Live storyboard audio material.
 * @returns The same row after its URL, marker, order and available duration are checked.
 * @throws {JubianError} `CONTRACT_CHANGED` when a rule fails; the detail names the reference's key and file name and never its URL.
 */
export function validateAudioMaterial(material: Record<string, unknown>): Record<string, unknown> {
  const refuse = (detail: string): never => {
    throw new JubianError('CONTRACT_CHANGED', `${referenceLabel(material)}: ${detail}`)
  }
  if (material.materialType !== 'audio') refuse('materialType must be audio')
  if (typeof material.materialKey !== 'string' || !material.materialKey.trim()) refuse('materialKey must be nonempty text')
  const order = Number(material.sortOrder)
  if (!Number.isSafeInteger(order) || order < 1) refuse('sortOrder must be a positive integer')
  if (typeof material.materialUrl !== 'string') refuse('materialUrl must be text')
  let url: URL
  try { url = new URL(String(material.materialUrl)) } catch (_error) { return refuse('materialUrl is not a URL') }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash
    || String(material.materialUrl).includes('\\')) refuse('materialUrl must be a credential-free HTTPS URL')
  const duration = material.audioDuration
  if (duration !== undefined && duration !== null) {
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0
      || duration > REFERENCE_AUDIO_MAX_SECONDS) refuse(`audioDuration must be greater than 0 and at most ${REFERENCE_AUDIO_MAX_SECONDS} seconds`)
  }
  return material
}

/**
 * Read ordered reference audio URLs from a mixed storyboard material list.
 * @param materials - Already parsed live storyboard materials.
 * @returns Audio URLs in consecutive group order; absent duration metadata stays unverified.
 * @throws {JubianError} `INVALID_ARGUMENT` when the known durations exceed the shared budget, naming the reference that crossed it.
 * @throws {JubianError} `CONTRACT_CHANGED` when a reference breaks a field rule or its group order.
 */
export function referenceAudioUrls(materials: Record<string, unknown>[]): string[] {
  let total = 0
  return materials.filter(material => material.materialType === 'audio')
    .map((material, index) => {
      const audio = validateAudioMaterial(material)
      if (typeof audio.audioDuration === 'number') total += audio.audioDuration
      if (total > REFERENCE_AUDIO_MAX_SECONDS) throw new JubianError('INVALID_ARGUMENT',
        `Total reference audio duration exceeds ${REFERENCE_AUDIO_MAX_SECONDS} seconds at ${referenceLabel(audio)}; `
        + 'use short speech samples (normally 2 seconds per character)')
      if (Number(audio.sortOrder) !== index + 1) {
        throw new JubianError('CONTRACT_CHANGED',
          `${referenceLabel(audio)}: sortOrder ${Number(audio.sortOrder)} must match its consecutive group position `
          + `${index + 1} and prompt key order`)
      }
      return String(audio.materialUrl)
    })
}

/**
 * Read complete audio-source evidence from one generated child.
 * @param child - Provider child result with audioMaterials or mixed storyboardMaterialList.
 * @returns URLs in provider order, or null when the child supplies no readable evidence.
 */
export function childAudioUrls(child: Record<string, unknown>): string[] | null {
  let value = child.audioMaterials ?? child.storyboardMaterialList
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch (_error) { return null }
  }
  if (!Array.isArray(value)) return null
  const materials: Record<string, unknown>[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const material = item as Record<string, unknown>
    if ((child.audioMaterials === undefined || child.audioMaterials === null) && material.materialType !== 'audio') continue
    materials.push(material)
  }
  const urls: string[] = []
  for (const material of materials) {
    const url = material.audioUrl ?? material.materialUrl
    if (typeof url !== 'string' || !url) return null
    urls.push(url)
  }
  return urls
}
