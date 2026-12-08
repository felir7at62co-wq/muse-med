import { join } from 'node:path'
import { appendFile, copyFile, mkdir, open, readFile, realpath, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import * as Files from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createSourceQaStagedAccess, verifySourceQa, type SourceQaVerifier } from '../src/source-qa.ts'
import { fileSha256 } from '../src/cache.ts'
import { sameSourceDialogueTrialSchema } from '../src/same-source-dialogue-trial.ts'
import { cleanup, tempProject, writePlaceholder } from './harness.ts'
import { sourceQaFixture, sourceQaOcrLine, verifiedSourceQaFixture } from './source-qa-fixture.ts'

vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
}))

const projects: string[] = []
afterEach(async () => { await Promise.all(projects.splice(0).map(cleanup)) })

async function fixture(clean = false) {
  const project = await tempProject()
  projects.push(project)
  const videoPath = join(project, 'selected.mp4'), originalPath = clean ? join(project, 'original.mp4') : videoPath
  await writePlaceholder(videoPath, 'selected test media')
  if (clean) await writePlaceholder(originalPath, 'original test media')
  const selected = await sourceQaFixture(project, videoPath)
  const original = clean ? await sourceQaFixture(project, originalPath, 'original') : undefined
  const qa = { version: 1, selected: selected.declaration,
    ...(original === undefined ? {} : { original: original.declaration, affected_intervals: [{ start_seconds: 2, end_seconds: 3 }] }) }
  const input = { project, review: { subtitle_cleanup: clean ? 'clean' : 'not_required', source_qa: qa },
    videoPath, videoSha256: await fileSha256(videoPath), originalPath, originalSha256: await fileSha256(originalPath),
    verifier: verifiedSourceQaFixture }
  return { input, selected, original, qa }
}

async function savedReview(f: Awaited<ReturnType<typeof fixture>>, qa: Record<string, unknown>) {
  const path = join(f.input.project, 'review-declaration.json')
  await writeFile(path, JSON.stringify({ ...f.input.review, source_qa: qa }))
  return z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile(path, 'utf8')))
}

async function evidenceBytes(f: Awaited<ReturnType<typeof fixture>>) {
  const paths = [f.input.videoPath, f.input.originalPath, f.selected.declaration.ocr.path, f.selected.declaration.inspection.path,
    ...f.original === undefined ? [] : [f.original.declaration.ocr.path, f.original.declaration.inspection.path]]
  return await Promise.all([...new Set(paths)].map(async path => ({ path, bytes: await readFile(path) })))
}

it('accepts a fully inspected unchanged original without unnecessary before/after comparisons', async () => {
  const f = await fixture()
  const verifier = vi.fn(verifiedSourceQaFixture)
  const qa = await verifySourceQa({ ...f.input, verifier })
  expect(qa.sha256).toMatch(/^[a-f0-9]{64}$/u)
  expect(qa.files).toHaveLength(3)
  expect(verifier).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    mediaPath: await realpath(f.input.videoPath), mediaSha256: f.input.videoSha256, reviewId: 'review-selected' }), f.input.project)
})


it('requires independent source observations of the actual same-source trial and its original', async () => {
  const f = await fixture(true), { project } = f.input
  const original = await realpath(f.input.originalPath)
  const outputDirectory = join(project, 'editing', 'same-source-dialogue-trial-24-Ab123z')
  await mkdir(outputDirectory, { recursive: true })
  const output = join(outputDirectory, 'clip.mp4')
  const reordered = join(project, 'reordered.mp4')
  await copyFile(f.input.videoPath, output)
  await writePlaceholder(reordered, 'reordered media')
  const outputSha = await fileSha256(output), originalSha = await fileSha256(original)
  const selected = await sourceQaFixture(project, output, 'same-source')
  const originalMedia = { path: original, sha256: originalSha }
  const trial = sameSourceDialogueTrialSchema.parse({
    kind: 'muse_same_source_dialogue_trial', version: 1, project, episode: '24',
    reordered: { project, episode: '24', original: originalMedia, output: { path: reordered, sha256: await fileSha256(reordered) },
      startMs: 0, endMs: 5000, durationSeconds: 5, pictureClock: { status: 'matching', matchingSamples: 4 },
      frameOrder: { frameRate: '24/1', sourceFrameCount: 120, audioSampleRate: 48000, audioSampleCount: 240000,
        ranges: [{ startFrame: 60, endFrame: 120 }, { startFrame: 0, endFrame: 60 }] } },
    recipe: { target: { startSample: 20_000, endSample: 24_800 }, donor: { startSample: 40_000, endSample: 44_800 },
      gain: 1, fadeSamples: 200 },
    output: { path: output, sha256: outputSha }, video: { packetsSha256: outputSha, frames: 120, timeBase: '1/12288' },
    audio: { sampleRate: 48000, sampleFormat: 's16le', channels: 2, samples: 240_000,
      beforeSha256: originalSha, afterSha256: outputSha, outsideTargetSha256: originalSha,
      targetBeforeSha256: originalSha, targetAfterSha256: outputSha },
    reviewStatus: 'pending_review', listeningVerified: false, sourceApproved: false,
  })
  const sameSourceDialogue = { project, episode: '24', output, sha256: outputSha, trial,
    scriptId: 12, episodeId: 34, storyboardId: 56,
    original: { ...originalMedia, task_id: 4, subtask_id: 5, first_result_id: 6,
      receiptPath: join(project, 'original-download.json'), urlSha256: 'a'.repeat(64) },
    pronunciationEvidenceIds: ['5496c6b5-a416-4932-acc7-7d2baa03a932'] }
  const review = { subtitle_cleanup: 'not_required', source_qa: { ...f.qa, selected: selected.declaration } }
  const verifier = vi.fn(verifiedSourceQaFixture)
  const input = { ...f.input, videoPath: output, originalPath: output, videoSha256: outputSha, originalSha256: outputSha,
    verifier, review }
  await expect(verifySourceQa(input)).rejects.toThrow('同源修音候选缺少原生')
  await expect(verifySourceQa({ ...input, sameSourceDialogue, originalPath: original, originalSha256: originalSha }))
    .rejects.toThrow('同源修音必须核验本次工具输出的同片画面和原声')
  await expect(verifySourceQa({ ...input, sameSourceDialogue: { ...sameSourceDialogue, output: reordered } }))
    .rejects.toThrow('同源修音必须核验本次工具输出的同片画面和原声')
  expect(verifier).not.toHaveBeenCalled()

  const checked = await verifySourceQa({ ...input, sameSourceDialogue })
  expect(checked.files).toHaveLength(6)
  expect(verifier).toHaveBeenNthCalledWith(1, expect.objectContaining({ mediaPath: output, sameSourceDialogue }), project)
  const originalBinding = verifier.mock.calls[1]?.[0]
  expect(originalBinding).toMatchObject({ mediaPath: original, mediaSha256: originalSha })
  expect(originalBinding?.sameSourceDialogue).toBeUndefined()

  const rejectOrigin = vi.fn<SourceQaVerifier>(async (binding) => {
    if (binding.sameSourceDialogue === undefined) throw Error('Original source inspection was not issued')
  })
  await expect(verifySourceQa({ ...input, sameSourceDialogue, verifier: rejectOrigin }))
    .rejects.toThrow('Original source inspection was not issued')
  expect(rejectOrigin).toHaveBeenCalledTimes(2)
})

it('accepts an omitted text decision list when complete OCR found no text', async () => {
  const f = await fixture()
  const { text_decisions: _decisions, ...selected } = f.qa.selected
  const verifier = vi.fn(verifiedSourceQaFixture)
  const result = await verifySourceQa({ ...f.input, verifier,
    review: { ...f.input.review, source_qa: { ...f.qa, selected } } })
  expect(result.files).toHaveLength(3)
  expect(verifier).toHaveBeenCalledOnce()
})

it('rejects an empty OCR inventory before accepting Host execution evidence', async () => {
  const f = await fixture(), verifier = vi.fn(verifiedSourceQaFixture)
  await expect(verifySourceQa({ ...f.input, verifier,
    review: { ...f.input.review, source_qa: { ...f.qa, selected: { ...f.qa.selected, ocr: [] } } } }))
    .rejects.toThrow('复验缺少OCR文件')
  expect(verifier).not.toHaveBeenCalled()
})

it('rejects cleaned footage without the original source evidence', async () => {
  const f = await fixture(true)
  await expect(verifySourceQa({ ...f.input,
    review: { ...f.input.review, source_qa: { ...f.qa, original: null } } }))
    .rejects.toThrow('复验没有绑定本次实际源片')
})

it('reads only captured directory inventories and rejects evidence from another project', async () => {
  const f = await fixture(), project = await realpath(f.input.project)
  const staged = createSourceQaStagedAccess(project, join(project, 'private-stage'), [], new AbortController().signal,
    [{ originalPath: project, entries: ['selected-ocr.json', 'selected-observation.json'] }])
  expect(staged.list(project)).toEqual(['selected-ocr.json', 'selected-observation.json'])
  expect(() => staged.list('not-captured')).toThrow('no captured directory snapshot')
  await expect(verifySourceQa({ ...f.input, project: join(project, 'another-project'), staged }))
    .rejects.toThrow('暂存证据属于另一项目')
})

it('rejects relative or noncanonical stage roots before building any file mapping', async () => {
  const f = await fixture(), project = await realpath(f.input.project)
  const stage = join(project, 'private-stage'), signal = new AbortController().signal
  for (const [root, privateRoot] of [
    ['relative-project', stage], [project + '/./', stage],
    [project, 'relative-stage'], [project, stage + '/./'],
  ] as const) {
    expect(() => createSourceQaStagedAccess(root, privateRoot, [], signal))
      .toThrow('canonical absolute roots')
  }
})

it('rejects malformed captured directory inventories before making a reader', async () => {
  const f = await fixture(), project = await realpath(f.input.project)
  const stage = join(project, 'private-stage'), signal = new AbortController().signal
  const invalid = [
    [{ originalPath: 'relative-directory', entries: [] }],
    [{ originalPath: project + '/./', entries: [] }],
    [{ originalPath: project, entries: [] }, { originalPath: project, entries: [] }],
    ...[['entry', 'entry'], [''], ['.'], ['..'], ['parent/child'], ['parent\\child']]
      .map(entries => [{ originalPath: project, entries }]),
  ]
  for (const directories of invalid) {
    expect(() => createSourceQaStagedAccess(project, stage, [], signal, directories))
      .toThrow('invalid directory snapshot')
  }
})

it.each(['selected', 'original'] as const)('rejects saved source QA with an empty %s OCR declaration', async (source) => {
  const f = await fixture(source === 'original'), before = await evidenceBytes(f)
  const declaration = source === 'selected' ? f.qa.selected : f.qa.original
  if (declaration === undefined) throw new Error('Expected the selected fixture source')
  const review = await savedReview(f, { ...f.qa, [source]: { ...declaration, ocr: [] } })
  const verifier = vi.fn(verifiedSourceQaFixture)
  await expect(verifySourceQa({ ...f.input, review, verifier })).rejects.toThrow('复验缺少OCR文件。')
  expect(verifier).toHaveBeenCalledTimes(source === 'selected' ? 0 : 1)
  expect(await evidenceBytes(f)).toEqual(before)
})

it('rejects saved source QA without the original evidence for cleaned media', async () => {
  const f = await fixture(true), before = await evidenceBytes(f)
  const { original: _original, ...qa } = f.qa
  const review = await savedReview(f, qa), verifier = vi.fn(verifiedSourceQaFixture)
  await expect(verifySourceQa({ ...f.input, review, verifier })).rejects.toThrow('复验没有绑定本次实际源片。')
  expect(verifier).toHaveBeenCalledOnce()
  expect(await evidenceBytes(f)).toEqual(before)
})

it.each([
  { label: 'no affected intervals', intervals: [], error: '清理片缺少实际处理时段。' },
  { label: 'missing start', intervals: [{ end_seconds: 3 }], error: '处理时段超出当前源片。' },
  { label: 'negative start', intervals: [{ start_seconds: -1, end_seconds: 3 }], error: '处理时段超出当前源片。' },
  { label: 'nonpositive end', intervals: [{ start_seconds: 0, end_seconds: 0 }], error: '处理时段超出当前源片。' },
  { label: 'empty interval', intervals: [{ start_seconds: 2, end_seconds: 2 }], error: '处理时段超出当前源片。' },
  { label: 'reversed interval', intervals: [{ start_seconds: 3, end_seconds: 2 }], error: '处理时段超出当前源片。' },
  { label: 'end beyond source', intervals: [{ start_seconds: 2, end_seconds: 6 }], error: '处理时段超出当前源片。' },
])('rejects saved source QA with $label', async ({ intervals, error }) => {
  const f = await fixture(true), before = await evidenceBytes(f)
  const review = await savedReview(f, { ...f.qa, affected_intervals: intervals })
  const verifier = vi.fn(verifiedSourceQaFixture)
  await expect(verifySourceQa({ ...f.input, review, verifier })).rejects.toThrow(error)
  expect(verifier).toHaveBeenCalledTimes(2)
  expect(await evidenceBytes(f)).toEqual(before)
})

it('validates unmodified staged copies against original identities without treating the map as authorization', async () => {
  const f = await fixture(), stage = join(f.input.project, 'private-stage')
  await mkdir(stage)
  const project = await realpath(f.input.project), stageRoot = await realpath(stage)
  const originals = [f.input.videoPath, f.selected.declaration.ocr.path, f.selected.declaration.inspection.path]
  const files = await Promise.all(originals.map(async (spelling, index) => {
    const originalPath = await realpath(spelling), stagedPath = join(stageRoot, `${index}.data`), data = await readFile(spelling)
    await copyFile(spelling, stagedPath)
    return { originalPath, stagedPath, aliases: [spelling], sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length }
  }))
  const staged = createSourceQaStagedAccess(project, stageRoot, files, new AbortController().signal)
  const media = files[0]
  if (media === undefined) throw new Error('Fixture media was not captured')
  expect(staged.stagedPath(media.originalPath)).toBe(media.stagedPath)
  expect(() => { staged.stagedPath(join(project, 'uncaptured-video.mp4')) }).toThrow('no captured mapping')
  await expect(staged.read(media.originalPath)).resolves.toEqual(await readFile(media.stagedPath))
  await expect(staged.read(join(project, 'uncaptured-video.mp4'))).rejects.toThrow('no captured mapping')
  await expect(staged.hash(join(project, 'uncaptured-video.mp4'))).rejects.toThrow('no captured mapping')
  const verifier = vi.fn(verifiedSourceQaFixture)
  const original = await verifySourceQa({ ...f.input, verifier })
  const stagedResult = await verifySourceQa({ ...f.input, project, verifier, staged })
  expect(stagedResult).toEqual(original)
  expect(verifier).toHaveBeenLastCalledWith(expect.objectContaining({ mediaPath: files[0]!.originalPath,
    ocrPath: files[1]!.originalPath, inspectionPath: files[2]!.originalPath }), project)
  await expect(verifySourceQa({ ...f.input, project, staged, verifier: async () => { throw Error('Session not authorized') } }))
    .rejects.toThrow('Session not authorized')
  await writeFile(files[0]!.stagedPath, 'replacement media bytes')
  await expect(verifySourceQa({ ...f.input, project, staged })).rejects.toThrow('Source QA stage file changed')
})

it('refuses ambiguous, missing, escaped or cancelled stage mappings', async () => {
  const f = await fixture(), stage = join(f.input.project, 'private-stage')
  await mkdir(stage)
  const data = await readFile(f.input.videoPath), stagedPath = join(stage, 'media')
  await writeFile(stagedPath, data)
  const file = { originalPath: f.input.videoPath, stagedPath, sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length }
  const controller = new AbortController()
  expect(() => createSourceQaStagedAccess(f.input.project, stage, [file, file], controller.signal)).toThrow('ambiguous mapping')
  expect(() => createSourceQaStagedAccess(f.input.project, stage, [{ ...file, stagedPath: f.input.videoPath }], controller.signal))
    .toThrow('ambiguous mapping')
  expect(() => createSourceQaStagedAccess(f.input.project, stage, [{ ...file, aliases: [file.stagedPath] }], controller.signal))
    .toThrow('invalid alias')
  const access = createSourceQaStagedAccess(f.input.project, stage, [file], controller.signal)
  expect(() => access.logical(f.selected.declaration.ocr.path)).toThrow('no captured mapping')
  controller.abort()
  await expect(access.hash(file.originalPath)).rejects.toThrow()
})

// Real entry: `createSourceQaStagedAccess`, the public reader factory the Host calls with
// its captured mapping (re-exported from src/index.ts). The second captured file claims the
// first file's original spelling as one of its Host-resolved aliases, so that spelling would
// name two different captured originals; the factory refuses the whole mapping.
it('refuses an alias that contradicts another captured original identity', async () => {
  const f = await fixture(), project = await realpath(f.input.project), stage = join(project, 'private-stage')
  await mkdir(stage)
  const media = await realpath(f.input.videoPath), ocr = await realpath(f.selected.declaration.ocr.path)
  const mediaBytes = await readFile(media), ocrBytes = await readFile(ocr)
  await Promise.all([writeFile(join(stage, 'media'), mediaBytes), writeFile(join(stage, 'ocr'), ocrBytes)])
  const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
  expect(() => createSourceQaStagedAccess(project, stage, [
    { originalPath: media, stagedPath: join(stage, 'media'), sha256: digest(mediaBytes), bytes: mediaBytes.length },
    { originalPath: ocr, stagedPath: join(stage, 'ocr'), sha256: digest(ocrBytes), bytes: ocrBytes.length, aliases: [media] },
  ], new AbortController().signal)).toThrow('Source QA stage has an ambiguous alias')
})

it('rejects an already incorrect same-length staged copy without modifying either file', async () => {
  const f = await fixture(), project = await realpath(f.input.project), stage = join(project, 'private-stage')
  await mkdir(stage)
  const originalPath = await realpath(f.input.videoPath), original = await readFile(originalPath)
  const stagedPath = join(stage, 'incorrect-copy'), stagedBytes = Buffer.alloc(original.length, 0x5a)
  expect(stagedBytes).not.toEqual(original)
  await writeFile(stagedPath, stagedBytes)
  const access = createSourceQaStagedAccess(project, stage, [{ originalPath, stagedPath,
    sha256: createHash('sha256').update(original).digest('hex'), bytes: original.length }], new AbortController().signal)
  await expect(access.hash(originalPath)).rejects.toThrow('Source QA stage file changed')
  await expect(access.read(originalPath)).rejects.toThrow('Source QA stage file changed')
  expect(await readFile(originalPath)).toEqual(original)
  expect(await readFile(stagedPath)).toEqual(stagedBytes)
})

it('bounds collected staged evidence while still hashing an intact large source', async () => {
  const project = await realpath(await tempProject())
  projects.push(project)
  const stage = join(project, 'private-stage'), originalPath = join(project, 'large-original.data')
  await mkdir(stage)
  const writer = await open(originalPath, 'wx')
  try {
    const block = Buffer.alloc(1024 * 1024, 0x61)
    for (let index = 0; index < 64; index += 1) await writer.writeFile(block)
    await writer.writeFile(Buffer.from('\n'))
  } finally { await writer.close() }
  const smallPath = join(project, 'small-original.json'), smallBytes = Buffer.from('{"review":"ordinary source evidence"}')
  await writeFile(smallPath, smallBytes)
  const files = await Promise.all([originalPath, smallPath].map(async (path, index) => {
    const stagedPath = join(stage, `${index}.data`), original = await stat(path)
    await copyFile(path, stagedPath)
    const staged = await stat(stagedPath), sha256 = await fileSha256(path)
    expect(original.isFile()).toBe(true)
    expect(staged.isFile()).toBe(true)
    expect(staged.size).toBe(original.size)
    expect(await fileSha256(stagedPath)).toBe(sha256)
    return { originalPath: path, stagedPath, sha256, bytes: original.size }
  }))
  expect(files[0]!.bytes).toBe(64 * 1024 * 1024 + 1)
  const access = createSourceQaStagedAccess(project, stage, files, new AbortController().signal)
  await expect(access.read(originalPath)).rejects.toThrow('Source QA evidence exceeds its read limit')
  await expect(access.hash(originalPath)).resolves.toBe(files[0]!.sha256)
  await expect(access.read(smallPath)).resolves.toEqual(smallBytes)
  await expect(access.hash(smallPath)).resolves.toBe(files[1]!.sha256)
  for (const file of files) {
    expect((await stat(file.originalPath)).size).toBe(file.bytes)
    expect((await stat(file.stagedPath)).size).toBe(file.bytes)
    expect(await fileSha256(file.originalPath)).toBe(file.sha256)
    expect(await fileSha256(file.stagedPath)).toBe(file.sha256)
  }
})

it('refuses a staged file replaced by a symlink even when it names the original bytes', async () => {
  const f = await fixture(), project = await realpath(f.input.project), stage = join(project, 'private-stage')
  await mkdir(stage)
  const originalPath = await realpath(f.input.videoPath), data = await readFile(originalPath), stagedPath = join(stage, 'media')
  await writeFile(stagedPath, data)
  const access = createSourceQaStagedAccess(project, stage, [{ originalPath, stagedPath,
    sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length }], new AbortController().signal)
  await unlink(stagedPath)
  await symlink(originalPath, stagedPath)
  await expect(access.hash(originalPath)).rejects.toThrow('not canonical')
})

// Real entry: the staged reader's own `hash` (src/index.ts re-exports the factory). The Host
// appends to the private copy while the reader is streaming it, so the reader sees a byte
// beyond the captured length instead of hashing a longer file: the read loop stops at the
// `size > file.bytes` guard. The warm-up hash proves the mapping is otherwise sound, and the
// append starts on a timer well after `lstat`, so no earlier identity guard can answer first.
it('refuses a staged file that grows while its bytes are being read', async () => {
  const project = await realpath(await tempProject())
  projects.push(project)
  const stage = join(project, 'private-stage'), originalPath = join(project, 'growing-original.data')
  await mkdir(stage)
  const bytes = Buffer.alloc(8 * 1024 * 1024, 0x62)
  await writeFile(originalPath, bytes)
  const stagedPath = join(stage, 'growing')
  await copyFile(originalPath, stagedPath)
  const file = { originalPath, stagedPath, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
  const access = createSourceQaStagedAccess(project, stage, [file], new AbortController().signal)
  await expect(access.hash(originalPath)).resolves.toBe(file.sha256)
  const appending = new Promise<void>((resolve, reject) => {
    setTimeout(() => { appendFile(stagedPath, Buffer.alloc(2 * 1024 * 1024, 0x63)).then(() => { resolve() }, reject) }, 2)
  })
  await expect(access.hash(originalPath)).rejects.toThrow('Source QA stage file changed')
  await appending
})

// Real entry: the staged reader's own `hash`. The Host replaces the private copy with another
// file of identical bytes while the reader is between its identity probe and its open, so the
// opened file is not the identity it just probed and the reader refuses instead of trusting a
// digest from an unverified inode. Only a writer on a second thread can land in that window:
// nothing in the reader's own continuation yields between the probe and the open, so a timer or
// microtask cannot, and the replacement races a real concurrent writer.
it('refuses a staged file whose identity is replaced between the probe and the open', async () => {
  const project = await realpath(await tempProject())
  projects.push(project)
  const stage = join(project, 'private-stage'), originalPath = join(project, 'replaced-original.data')
  await mkdir(stage)
  const bytes = Buffer.alloc(1024, 0x51), stagedPath = join(stage, 'replaced'), spare = join(project, 'host-spare')
  await writeFile(originalPath, bytes)
  await writeFile(stagedPath, bytes)
  const file = { originalPath, stagedPath, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
  const access = createSourceQaStagedAccess(project, stage, [file], new AbortController().signal)
  await expect(access.hash(originalPath)).resolves.toBe(file.sha256)
  await writeFile(spare, bytes)
  const realOpen = Files.open
  const replaceOnOpen = vi.spyOn(Files, 'open').mockImplementation(async (path, flags, mode) => {
    if (path === stagedPath) await Files.rename(spare, stagedPath)
    return await realOpen(path, flags, mode)
  })
  try {
    await expect(access.hash(originalPath)).rejects.toThrow('Source QA stage file changed')
    expect(replaceOnOpen).toHaveBeenCalledTimes(1)
  } finally { replaceOnOpen.mockRestore() }
})

it('requires an independent execution verifier even when every declared artifact looks complete', async () => {
  const f = await fixture()
  const { verifier: _verifier, ...input } = f.input
  await expect(verifySourceQa(input)).rejects.toThrow(/真实OCR执行/u)
  await expect(verifySourceQa({ ...input, verifier: async () => { throw Error('No real successful OCR tool result') } }))
    .rejects.toThrow('No real successful OCR tool result')
})

it('accepts exact Host-proven Session cache paths for a nested production project', async () => {
  const workspace = await tempProject()
  projects.push(workspace)
  const project = join(workspace, 'nested-project')
  await mkdir(project)
  const media = join(project, 'original.mp4')
  await writePlaceholder(media, 'nested current source')
  const selected = await sourceQaFixture(workspace, media)
  const qa = await verifySourceQa({ project, videoPath: media, videoSha256: await fileSha256(media),
    originalPath: media, originalSha256: await fileSha256(media), verifier: verifiedSourceQaFixture,
    review: { subtitle_cleanup: 'not_required', source_qa: { version: 1, selected: selected.declaration } } })
  expect(qa.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: await realpath(selected.declaration.ocr.path) })]))
})

it.runIf(process.platform === 'win32')('accepts the same source through case and junction aliases without accepting another same-byte file', async () => {
  const f = await fixture()
  const alias = join(f.input.project, 'same-source-alias')
  await symlink(f.input.project, alias, 'junction')
  const toolPath = join(alias, 'selected.mp4').toUpperCase()
  f.selected.ocr.path = toolPath
  f.selected.inspection.path = toolPath
  f.selected.declaration.media_path = toolPath
  await f.selected.save()
  await expect(verifySourceQa(f.input)).resolves.toHaveProperty('sha256')
  const copy = join(f.input.project, 'same-byte-copy.mp4')
  await copyFile(f.input.videoPath, copy)
  f.selected.ocr.path = copy
  f.selected.inspection.path = copy
  await f.selected.save()
  await expect(verifySourceQa(f.input)).rejects.toThrow(/属于另一份源片/u)
})

it.each(['residual dialogue', 'partial OCR', 'OCR gap', 'sparse OCR', 'unseen image', 'old source', 'artifact mutation', 'fake text decision'])
('rejects %s despite declared approved source status', async (kind) => {
  const f = await fixture()
  if (kind === 'residual dialogue' || kind === 'fake text decision') {
    f.selected.ocr.frames[0]!.lines = [sourceQaOcrLine('再添半碗')]
    f.selected.ocr.segments = [{ text: '再添半碗', start_seconds: 2, end_seconds: 3, evidence_frame_ids: ['ocr-frame-1'] }]
    f.selected.ocr.text_status = 'candidate_text_detected'
    if (kind === 'fake text decision') f.selected.declaration.text_decisions = [{ segment_index: 0, text: '招牌',
      start_seconds: 2, end_seconds: 3, kind: 'non_dialogue_text', reason: '店门招牌', observation_frame_ids: ['F00001'] }]
  }
  if (kind === 'partial OCR') f.selected.ocr.scan_status = 'partial'
  if (kind === 'OCR gap') f.selected.ocr.coverage.scanned_ranges[0]!.start_seconds = 1
  if (kind === 'sparse OCR') f.selected.ocr.coverage.frame_interval_seconds = 5
  if (kind === 'unseen image') f.selected.inspection.frames[0]!.exposed = false
  if (kind === 'old source') f.selected.ocr.source_version = 'old-source'
  await f.selected.save()
  if (kind === 'artifact mutation') await writeFile(f.selected.declaration.ocr.path, '{}')
  await expect(verifySourceQa(f.input)).rejects.toThrow(/源画面复验未完成/u)
})

it('allows an exact observed non-dialogue mark and invalidates a changed decision', async () => {
  const f = await fixture()
  f.selected.ocr.frames[0]!.lines = [sourceQaOcrLine('内容由AI生成')]
  f.selected.ocr.segments = [{ text: '内容由AI生成', start_seconds: 0, end_seconds: 5, evidence_frame_ids: ['ocr-frame-1'] }]
  f.selected.ocr.text_status = 'candidate_text_detected'
  f.selected.declaration.text_decisions = [{ segment_index: 0, text: '内容由AI生成', start_seconds: 0, end_seconds: 5,
    kind: 'disclosure_watermark', reason: '审看F00001显示右下角为AI内容标识', observation_frame_ids: ['F00001'] }]
  await f.selected.save()
  const first = await verifySourceQa(f.input)
  f.selected.declaration.text_decisions[0]!.reason = '已观察的右下角合规标识'
  expect((await verifySourceQa(f.input)).sha256).not.toBe(first.sha256)
  f.selected.declaration.text_decisions[0]!.observation_frame_ids = ['other-review-frame']
  await expect(verifySourceQa(f.input)).rejects.toThrow(/其他审看的帧/u)
})

it('uses actual OCR equivalence for whitespace and NFKC forms but refuses changed characters', async () => {
  const f = await fixture()
  f.selected.ocr.frames[0]!.lines = [sourceQaOcrLine('内容由 ＡＩ 生成')]
  f.selected.ocr.frames[1]!.lines = [sourceQaOcrLine(' 内容由AI生成 ')]
  f.selected.ocr.segments = [{ text: '内容由 ＡＩ 生成', start_seconds: 0, end_seconds: 5,
    evidence_frame_ids: ['ocr-frame-1', 'ocr-frame-2'] }]
  f.selected.ocr.text_status = 'candidate_text_detected'
  f.selected.declaration.text_decisions = [{ segment_index: 0, text: '内容由 ＡＩ 生成', start_seconds: 0, end_seconds: 5,
    kind: 'disclosure_watermark', reason: '实际观察右下角AI合规标识', observation_frame_ids: ['F00001'] }]
  await f.selected.save()
  await expect(verifySourceQa(f.input)).resolves.toHaveProperty('sha256')
  f.selected.ocr.frames[1]!.lines = [sourceQaOcrLine('内容由AI改编')]
  await f.selected.save()
  await expect(verifySourceQa(f.input)).rejects.toThrow(/未经逐时段判定/u)
})

it('binds cleaned media and its original to paired observations inside the actual affected interval', async () => {
  const f = await fixture(true)
  const verifier = vi.fn(verifiedSourceQaFixture)
  expect((await verifySourceQa({ ...f.input, verifier })).files).toHaveLength(6)
  expect(verifier).toHaveBeenCalledTimes(2)
  f.original!.inspection.frames[0]!.time = 1
  f.original!.inspection.frames[0]!.decoded_time = 1
  await f.original!.save()
  await expect(verifySourceQa(f.input)).rejects.toThrow(/处理时段缺少/u)
})

it.each([3, 3.1])('rejects requested-time coverage when decoded time %s lies outside the cleanup interval', async (decoded) => {
  const f = await fixture(true)
  f.original!.inspection.frames[0]!.time = 2.5
  f.original!.inspection.frames[0]!.decoded_time = decoded
  await f.original!.save()
  await expect(verifySourceQa(f.input)).rejects.toThrow(/处理时段缺少/u)
})

it.each([undefined, -0.1, Number.NaN, 5])('requires a finite decoded timestamp inside the actual source: %s', async (decoded) => {
  const f = await fixture()
  const frame = f.selected.inspection.frames[0]!
  if (decoded === undefined) delete (frame as { decoded_time?: number }).decoded_time
  else frame.decoded_time = decoded
  await f.selected.save()
  await expect(verifySourceQa(f.input)).rejects.toThrow(/实际解码时码/u)
})

it.each([3, 3.1])('rejects non-dialogue text decisions outside decoded time %s', async (decoded) => {
  const f = await fixture()
  f.selected.ocr.frames[4]!.lines = [sourceQaOcrLine('内容由AI生成')]
  f.selected.ocr.segments = [{ text: '内容由AI生成', start_seconds: 2, end_seconds: 3, evidence_frame_ids: ['ocr-frame-5'] }]
  f.selected.ocr.text_status = 'candidate_text_detected'
  f.selected.declaration.text_decisions = [{ segment_index: 0, text: '内容由AI生成', start_seconds: 2, end_seconds: 3,
    kind: 'disclosure_watermark', reason: '观察到的合规标识', observation_frame_ids: ['F00001'] }]
  f.selected.inspection.frames[0]!.time = 2.5
  f.selected.inspection.frames[0]!.decoded_time = decoded
  await f.selected.save()
  await expect(verifySourceQa(f.input)).rejects.toThrow(/没有对应的已观察画面/u)
})

it('rejects media changed while successful tool evidence is being resolved', async () => {
  const f = await fixture()
  await expect(verifySourceQa({ ...f.input, verifier: async () => {
    await writeFile(f.input.videoPath, 'new current media')
  } })).rejects.toThrow(/核实执行记录期间/u)
})

it('accepts a complete fractional OCR plan without inventing an endpoint frame', async () => {
  const f = await fixture()
  const ocr = f.selected.ocr
  ocr.duration_seconds = 2.1
  ocr.interval.end_seconds = 2.1
  ocr.coverage.frame_interval_seconds = 0.3
  ocr.coverage.planned_frame_count = 7
  ocr.coverage.processed_frame_count = 7
  ocr.coverage.scanned_ranges[0]!.end_seconds = 2.1
  ocr.frames = ocr.frames.slice(0, 7).map((frame, index) => ({ ...frame,
    requested_seconds: index * 0.3, timestamp_seconds: index * 0.3 }))
  f.selected.inspection.duration = 2.1
  f.selected.inspection.scanned_until = 2.1
  f.selected.inspection.frames[0]!.time = 1.5
  f.selected.inspection.frames[0]!.decoded_time = 1.5
  await f.selected.save()
  await expect(verifySourceQa(f.input)).resolves.toHaveProperty('sha256')
})

it('requires a new OCR execution for evidence with legacy retimed timestamps', async () => {
  const f = await fixture()
  Reflect.deleteProperty(f.selected.ocr, 'evidence_algorithm')
  await f.selected.save()
  await expect(verifySourceQa(f.input)).rejects.toThrow(/当前版本重新扫描/u)
})

async function segmentedFixture() {
  const f = await fixture()
  const second = await sourceQaFixture(f.input.project, f.input.videoPath, 'second')
  f.selected.ocr.interval.end_seconds = 2
  f.selected.ocr.scan_status = 'partial'
  f.selected.ocr.text_status = 'indeterminate'
  f.selected.ocr.coverage.planned_frame_count = 4
  f.selected.ocr.coverage.processed_frame_count = 4
  f.selected.ocr.coverage.scanned_ranges[0]!.end_seconds = 2
  f.selected.ocr.coverage.unscanned_ranges = [{ start_seconds: 2, end_seconds: 5, reason: 'deployment_limit' }]
  f.selected.ocr.frames = f.selected.ocr.frames.slice(0, 4)
  second.ocr.interval.start_seconds = 2
  second.ocr.coverage.planned_frame_count = 6
  second.ocr.coverage.processed_frame_count = 6
  second.ocr.coverage.scanned_ranges[0]!.start_seconds = 2
  second.ocr.frames = second.ocr.frames.slice(4)
  await f.selected.save()
  await second.save()
  const refs = [f.selected.declaration.ocr, second.declaration.ocr]
  Reflect.set(f.selected.declaration, 'ocr', refs)
  return { ...f, second, refs }
}

it('verifies every separately issued OCR part covering a source in order', async () => {
  const f = await segmentedFixture()
  const verifier = vi.fn(verifiedSourceQaFixture)
  const result = await verifySourceQa({ ...f.input, verifier })
  expect(verifier).toHaveBeenCalledTimes(2)
  expect(result.files).toHaveLength(4)
})

// Real entry: `verifySourceQa` with the Host verifier for a two-part OCR inventory. The Host
// re-issues the FIRST part's report while it is still proving the SECOND part, so the final
// `uniqueFiles` re-hash (the last step of the public entry) disagrees with the digest the
// earlier part bound. Every per-part check has already passed by then, so only that last
// re-hash can answer.
it('refuses an earlier OCR part rewritten while a later part is verified', async () => {
  const f = await segmentedFixture(), earlier = f.refs[0]!.path
  const later = await realpath(f.second.declaration.ocr.path)
  const verifier = vi.fn<SourceQaVerifier>(async (binding) => {
    if (binding.ocrPath === later) await writeFile(earlier, 'rewritten earlier OCR segment')
  })
  await expect(verifySourceQa({ ...f.input, verifier }))
    .rejects.toThrow('核实分段证据期间源片或复验文件已变化')
  expect(verifier).toHaveBeenCalledTimes(2)
})

it.each(['gap', 'overlap', 'reversed', 'missing', 'different source', 'unissued', 'unscoped decision'])
('rejects segmented OCR with %s', async (variant) => {
  const f = await segmentedFixture()
  const refs = f.refs
  if (variant === 'gap') f.second.ocr.interval.start_seconds = 2.5
  if (variant === 'overlap') f.second.ocr.interval.start_seconds = 1.5
  if (variant === 'different source') f.second.ocr.source_version = 'other-version'
  if (variant === 'gap' || variant === 'overlap' || variant === 'different source') {
    f.second.ocr.coverage.scanned_ranges[0]!.start_seconds = f.second.ocr.interval.start_seconds
    f.second.ocr.frames = f.second.ocr.frames.map((frame, index) => ({ ...frame,
      requested_seconds: f.second.ocr.interval.start_seconds + index * 0.5,
      timestamp_seconds: f.second.ocr.interval.start_seconds + index * 0.5 }))
    await f.second.save()
    refs[1]!.sha256 = f.second.declaration.ocr.sha256
  }
  if (variant === 'reversed') refs.reverse()
  if (variant === 'missing') refs.pop()
  if (variant === 'unscoped decision') Reflect.set(f.selected.declaration, 'text_decisions', [{ segment_index: 0 }])
  const verifier = variant === 'unissued' ? async (binding: Parameters<typeof verifiedSourceQaFixture>[0]) => {
    if (binding.ocrPath === await realpath(f.second.declaration.ocr.path)) throw Error('not issued')
  } : verifiedSourceQaFixture
  await expect(verifySourceQa({ ...f.input, verifier })).rejects.toThrow()
})


it('requires independently scoped text decisions for every OCR part', async () => {
  const f = await segmentedFixture()
  f.selected.ocr.frames[0]!.lines = [sourceQaOcrLine('场景标识')]
  f.selected.ocr.segments = [{ text: '场景标识', start_seconds: 0, end_seconds: 1, evidence_frame_ids: ['ocr-frame-1'] }]
  f.selected.ocr.text_status = 'candidate_text_detected'
  f.second.ocr.frames[0]!.lines = [sourceQaOcrLine('字幕样例')]
  f.second.ocr.segments = [{ text: '字幕样例', start_seconds: 2, end_seconds: 3, evidence_frame_ids: ['ocr-frame-5'] }]
  f.second.ocr.text_status = 'candidate_text_detected'
  f.selected.inspection.frames.push({ ...f.selected.inspection.frames[0]!, id: 'F00002', time: 0.5, decoded_time: 0.5 })
  await f.selected.save()
  await f.second.save()
  const refs = f.refs
  refs[0]!.sha256 = (await fileSha256(refs[0]!.path))
  refs[1]!.sha256 = f.second.declaration.ocr.sha256
  Reflect.set(f.selected.declaration, 'text_decisions', [{ ocr_index: 0, segment_index: 0, text: '场景标识',
    start_seconds: 0, end_seconds: 1, kind: 'non_dialogue_text', reason: '画面标识', observation_frame_ids: ['F00002'] },
  { ocr_index: 1, segment_index: 0, text: '字幕样例', start_seconds: 2, end_seconds: 3,
    kind: 'non_dialogue_text', reason: '画面标识', observation_frame_ids: ['F00001'] }])
  await expect(verifySourceQa(f.input)).resolves.toHaveProperty('sha256')
  ;(Reflect.get(f.selected.declaration, 'text_decisions') as object[]).pop()
  await expect(verifySourceQa(f.input)).rejects.toThrow(/待判断文字/u)
})

it('accepts a 501-second source through separately verified bounded scans', async () => {
  const f = await fixture()
  const refs: { path: string; sha256: string }[] = []
  for (let start = 0; start < 501; start += 120) {
    const part = start === 0 ? f.selected : await sourceQaFixture(f.input.project, f.input.videoPath, `part-${start}`)
    const end = Math.min(start + 120, 501), count = (end - start) / 0.5
    part.ocr.duration_seconds = 501
    part.ocr.interval = { start_seconds: start, end_seconds: end }
    part.ocr.scan_status = end < 501 ? 'partial' : 'complete'
    part.ocr.text_status = end < 501 ? 'indeterminate' : 'no_text_detected'
    part.ocr.coverage.planned_frame_count = count
    part.ocr.coverage.processed_frame_count = count
    part.ocr.coverage.scanned_ranges = [{ start_seconds: start, end_seconds: end }]
    part.ocr.coverage.unscanned_ranges = end < 501 ? [{ start_seconds: end, end_seconds: 501, reason: 'deployment_limit' }] : []
    const frame = part.ocr.frames[0]!
    part.ocr.frames = Array.from({ length: count }, (_, index) => ({ ...frame, id: `frame-${start}-${index}`,
      requested_seconds: start + index * 0.5, timestamp_seconds: start + index * 0.5 }))
    if (start === 0) {
      part.inspection.duration = 501
      part.inspection.scanned_until = 501
    }
    await part.save()
    refs.push({ ...part.declaration.ocr })
  }
  Reflect.set(f.selected.declaration, 'ocr', refs)
  const verifier = vi.fn(verifiedSourceQaFixture)
  const result = await verifySourceQa({ ...f.input, verifier })
  expect(verifier).toHaveBeenCalledTimes(5)
  expect(result.files).toHaveLength(7)
})


it('accepts a bounded partial call whose requested end is before the source end', async () => {
  const f = await segmentedFixture()
  f.selected.ocr.coverage.unscanned_ranges[0]!.end_seconds = 4
  await f.selected.save()
  f.refs[0]!.sha256 = await fileSha256(f.refs[0]!.path)
  await expect(verifySourceQa(f.input)).resolves.toHaveProperty('sha256')
})
