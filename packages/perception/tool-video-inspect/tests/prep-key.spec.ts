/** A content key names the same bytes wherever they sit and changes with anything that changes prepared output. */
import { expect, it } from 'vitest'
import { contentKey, ocrProcessingVersion, type OcrVersionInputs, type PrepContentFacts } from '../src/prep-key.ts'

const inputs: OcrVersionInputs = { ocrEngine: 'rapidocr', bridgeSha256: 'b'.repeat(64), ocrCpuThreads: 2, ocrLanguage: 'auto',
  ocrFrameMaxDimension: 1280, ocrFrameJpegQuality: 3 }
const facts: PrepContentFacts = { size: 4096, headSha256: 'h'.repeat(64), tailSha256: 't'.repeat(64), durationSeconds: 61.2,
  processing: ocrProcessingVersion(inputs) }

it('keys a source by its size, both edges, its duration and the processing version only', () => {
  expect(contentKey(facts)).toMatch(/^[0-9a-f]{64}$/u)
  expect(contentKey({ ...facts })).toBe(contentKey(facts))
  for (const changed of [{ size: 4097 }, { headSha256: 'x'.repeat(64) }, { tailSha256: 'x'.repeat(64) }, { durationSeconds: 61.25 },
    { processing: 'other' }]) {
    expect(contentKey({ ...facts, ...changed }), JSON.stringify(changed)).not.toBe(contentKey(facts))
  }
})

it('versions prepared OCR by every recognizer input', () => {
  expect(ocrProcessingVersion({ ...inputs })).toBe(ocrProcessingVersion(inputs))
  for (const changed of [{ ocrEngine: 'windows-native' }, { bridgeSha256: 'c'.repeat(64) }, { ocrCpuThreads: 4 }, { ocrLanguage: 'zh-Hans-CN' },
    { ocrFrameMaxDimension: 960 }, { ocrFrameJpegQuality: 2 }]) {
    expect(ocrProcessingVersion({ ...inputs, ...changed }), JSON.stringify(changed)).not.toBe(ocrProcessingVersion(inputs))
  }
})
