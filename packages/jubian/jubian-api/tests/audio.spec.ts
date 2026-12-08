import { describe, expect, it } from 'vitest'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { childAudioUrls, readReferenceAudio, referenceAudioUrls, validateAudioMaterial } from '../src/audio.ts'

/** The package-authored detail of one expected rejection. */
function detailOf(run: () => unknown): string {
  try { run() } catch (error) {
    if (error instanceof JubianError) return error.detail ?? ''
    throw error
  }
  throw new Error('Expected the call to be rejected')
}

/** Complete mono PCM wave at 8000 Hz; its sample count determines duration. */
function wave(seconds: number): Uint8Array {
  const bytes = Buffer.alloc(44 + seconds * 8000 * 2)
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  return bytes
}

describe('reference audio bytes', () => {
  it('measures duration from complete PCM bytes and accepts the 15-second limit', () => {
    expect(readReferenceAudio(wave(2))).toEqual({ duration_seconds: 2, sample_rate: 8000, channels: 1,
      format: 'wav', content_type: 'audio/wav', extension: '.wav' })
    expect(readReferenceAudio(wave(15)).duration_seconds).toBe(15)
  })

  it('refuses overlong, truncated and mislabeled files before uploading', () => {
    expect(() => readReferenceAudio(wave(16))).toThrow('15')
    expect(() => readReferenceAudio(wave(2).slice(0, 44))).toThrow()
    expect(() => readReferenceAudio(new Uint8Array([1, 2, 3]))).toThrow()
  })

  it('keeps missing remote duration unverified while refusing invalid known durations and URLs', () => {
    const audio = { materialType: 'audio', materialKey: 'voice', sortOrder: 1,
      materialUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice.wav' }
    expect(validateAudioMaterial(audio)).toBe(audio)
    expect(validateAudioMaterial({ ...audio, audioDuration: 2 })).toMatchObject({ audioDuration: 2 })
    expect(validateAudioMaterial({ ...audio, audioDuration: null })).toMatchObject({ audioDuration: null })
    expect(() => validateAudioMaterial({ ...audio, audioDuration: 16 })).toThrow('15')
    expect(() => validateAudioMaterial({ ...audio, materialUrl: 'https://user:password@example.com/voice.wav' }))
      .toThrow('credential-free')
    expect(() => validateAudioMaterial({ ...audio, materialKey: '' })).toThrow('materialKey')
    expect(childAudioUrls({ audioMaterials: JSON.stringify([{ audioUrl: audio.materialUrl }]) })).toEqual([audio.materialUrl])
    expect(childAudioUrls({ audioMaterials: null, storyboardMaterialList: [
      { materialType: 'image', materialUrl: 'https://example.com/image.jpg' }, audio,
    ] })).toEqual([audio.materialUrl])
    expect(childAudioUrls({ audioMaterials: '{}' })).toBeNull()
  })

  it('refuses reversed or duplicate group ordering before audio references can be frozen', () => {
    const first = { materialType: 'audio', materialKey: 'first', fileName: 'first.wav', sortOrder: 1,
      materialUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/first.wav' }
    const second = { ...first, materialKey: 'second', fileName: 'second.wav', sortOrder: 2,
      materialUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/second.wav' }
    expect(referenceAudioUrls([first, second])).toEqual([first.materialUrl, second.materialUrl])
    expect(detailOf(() => referenceAudioUrls([second, first])))
      .toBe('Audio reference materialKey="second" fileName="second.wav": sortOrder 2 must match '
        + 'its consecutive group position 1 and prompt key order')
    expect(detailOf(() => referenceAudioUrls([first, { ...second, sortOrder: 1 }])))
      .toContain('materialKey="second" fileName="second.wav": sortOrder 1 must match its consecutive group position 2')
  })

  it.each([
    { label: 'a data chunk larger than the file', change: (bytes: Buffer) => bytes.writeUInt32LE(bytes.length, 40) },
    { label: 'a short format chunk', change: (bytes: Buffer) => bytes.writeUInt32LE(15, 16) },
    { label: 'compressed audio', change: (bytes: Buffer) => bytes.writeUInt16LE(3, 20) },
    { label: 'non-16-bit samples', change: (bytes: Buffer) => bytes.writeUInt16LE(24, 34) },
    { label: 'unsupported channel count', change: (bytes: Buffer) => bytes.writeUInt16LE(3, 22) },
    { label: 'unsupported sample rate', change: (bytes: Buffer) => bytes.writeUInt32LE(7999, 24) },
    { label: 'inconsistent block alignment', change: (bytes: Buffer) => bytes.writeUInt16LE(4, 32) },
    { label: 'inconsistent byte rate', change: (bytes: Buffer) => bytes.writeUInt32LE(1, 28) },
    { label: 'missing PCM format', change: (bytes: Buffer) => bytes.write('JUNK', 12) },
  ])('refuses $label from the actual WAV fields', ({ change }) => {
    const bytes = Buffer.from(wave(2))
    change(bytes)
    expect(() => readReferenceAudio(bytes)).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENT' }))
  })

  it('accepts stereo PCM and skips an odd-length metadata chunk with its padding byte', () => {
    const stereo = Buffer.from(wave(2))
    stereo.writeUInt16LE(2, 22); stereo.writeUInt16LE(4, 32); stereo.writeUInt32LE(32000, 28)
    const metadata = Buffer.alloc(10)
    metadata.write('JUNK'); metadata.writeUInt32LE(1, 4)
    const bytes = Buffer.concat([stereo.subarray(0, 36), metadata, stereo.subarray(36)])
    bytes.writeUInt32LE(bytes.length - 8, 4)
    expect(readReferenceAudio(bytes)).toMatchObject({ channels: 2, duration_seconds: 1 })
  })

  it('refuses duplicate, empty and incomplete sample data rather than reporting a duration', () => {
    const duplicate = Buffer.concat([Buffer.from(wave(2)), Buffer.from('64617461020000000000', 'hex')])
    duplicate.writeUInt32LE(duplicate.length - 8, 4)
    expect(() => readReferenceAudio(duplicate)).toThrow()
    expect(() => readReferenceAudio(wave(0))).toThrow()
    const partialSample = Buffer.from(wave(2)).subarray(0, 48)
    partialSample.writeUInt32LE(partialSample.length - 8, 4); partialSample.writeUInt32LE(3, 40)
    expect(() => readReferenceAudio(partialSample)).toThrow()
  })

  it.each([
    { materialType: 'image' }, { sortOrder: 0 }, { sortOrder: 1.5 }, { materialUrl: null },
    { materialUrl: 'not a URL' }, { materialUrl: 'https://x/voice.wav#private' },
    { materialUrl: 'https://x/voice\\sample.wav' }, { audioDuration: 0 }, { audioDuration: NaN },
  ])('rejects incomplete or unsafe audio material fields: %j', (overrides) => {
    expect(() => validateAudioMaterial({ materialType: 'audio', materialKey: 'voice', sortOrder: 1,
      materialUrl: 'https://x/voice.wav', ...overrides }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })

  it('names the rejected reference by key and file name without copying its URL', () => {
    const audio = { materialType: 'audio', materialKey: 'voice', fileName: '周海生声音', sortOrder: 1,
      materialUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice.wav' }
    const rejections = [
      { overrides: { materialType: 'image' }, keyword: 'materialType' },
      { overrides: { sortOrder: 0 }, keyword: 'sortOrder' },
      { overrides: { materialUrl: null }, keyword: 'materialUrl' },
      { overrides: { materialUrl: 'not a URL' }, keyword: 'materialUrl is not a URL' },
      { overrides: { materialUrl: 'https://user:password@example.com/voice.wav' }, keyword: 'credential-free' },
      { overrides: { audioDuration: 16 }, keyword: 'audioDuration' },
    ]
    for (const { overrides, keyword } of rejections) {
      const detail = detailOf(() => validateAudioMaterial({ ...audio, ...overrides }))
      expect(detail).toContain('materialKey="voice"')
      expect(detail).toContain('fileName="周海生声音"')
      expect(detail).toContain(keyword)
      expect(detail).not.toContain('password')
      expect(detail).not.toContain('tos-cn-beijing')
    }
    expect(detailOf(() => validateAudioMaterial({ ...audio, materialKey: ' ' })))
      .toBe('Audio reference fileName="周海生声音": materialKey must be nonempty text')
  })

  it('reports missing child audio evidence rather than accepting malformed rows or empty URLs', () => {
    for (const audioMaterials of ['{', [null], [[]], [{ audioUrl: '' }], [{ audioUrl: 1 }]]) {
      expect(childAudioUrls({ audioMaterials })).toBeNull()
    }
    expect(childAudioUrls({ audioMaterials: [] })).toEqual([])
  })

  it('redacts URL-like reference keys and limits long file labels in rejection details', () => {
    const prefix = 'x'.repeat(40)
    const detail = detailOf(() => validateAudioMaterial({
      materialType: 'image', materialKey: 'https://media.example.invalid/reference?token=fixture',
      fileName: prefix + 'omit-this-tail', sortOrder: 1,
    }))

    expect(detail).toContain('materialKey=<url-like>')
    expect(detail).toContain(`fileName="${prefix}…"`)
    expect(detail).not.toContain('token=fixture')
    expect(detail).not.toContain('omit-this-tail')
  })
})

/** All references share one duration allowance; backgrounds do not alter byte-based timing. */
describe('combined audio duration', () => {
  const rows = (count: number, seconds: number) => Array.from({ length: count }, (_, index) => ({ materialType: 'audio',
    materialKey: `voice-${index}`, fileName: `voice-${index}.wav`,
    materialUrl: `https://example.invalid/voice-${index}.wav`, sortOrder: index + 1, audioDuration: seconds }))
  it('accepts seven two-second references and exactly fifteen seconds', () => {
    expect(referenceAudioUrls(rows(7, 2))).toHaveLength(7)
    expect(referenceAudioUrls(rows(2, 7.5))).toHaveLength(2)
  })
  it('refuses eight two-second references even though each reference is individually valid', () => {
    expect(() => referenceAudioUrls(rows(8, 2))).toThrow('Total reference audio duration exceeds 15 seconds')
    expect(detailOf(() => referenceAudioUrls(rows(8, 2))))
      .toContain('at Audio reference materialKey="voice-7" fileName="voice-7.wav"')
  })
})
