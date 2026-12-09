/** Image contact sheets use the real filesystem, attachment store and sharp; only the OCR bridge process is substituted. */
import { executeModelToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as Os from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import * as VideoInspect from '../src/index.ts'
import * as Media from '../src/media.ts'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: vi.fn(actual.platform) }
})

const contexts: Context[] = [], roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(Os.platform).mockReturnValue(process.platform)
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function setup(options: Partial<VideoInspect.Config> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-image-contact-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(LocalFileSystem, { cwd: root }).await()
  await ctx.plugin(LocalSubprocessRuntime).await()
  await ctx.plugin(LocalAttachmentStore, { dshHome: join(root, '.state') }).await()
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: root }) } as never)
  vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation(async (provider: string, model: string) => ({
    provider, id: model, name: model, inputModalities: ['text', 'image'],
  }))
  const driver = await mountAgentLoopTestHarness(ctx)
  const plugin = ctx.plugin(VideoInspect, VideoInspect.Config({ ocrEngine: 'rapidocr', ocrPythonPath: process.execPath, ...options }))
  await plugin.await()
  const images: string[] = []
  for (const [index, color] of ['red', 'green', 'blue', 'yellow'].entries()) {
    const name = `asset-${color}-with-a-very-long-file-name.png`
    await sharp({ create: { width: 40 + index * 8, height: 30, channels: 3, background: color } }).png().toFile(join(root, name))
    images.push(name)
  }
  let count = 0
  const agent = await driver.create(SessionId('image-contact'), {}, { cwd: root })
  agent.session.append('request/header', { reason: 'initial', header: { config: { provider: 'test', model: 'vision' } } })
  return { ctx, root, images, plugin,
    sheet: (args: Record<string, unknown>) => executeModelToolFixture(ctx, { callId: ToolCallId(`image-sheet-${++count}`),
      name: 'image_contact_sheet', arguments: args, signal: new AbortController().signal, agent }) }
}

it('returns labelled grid pages as images with per-image facts and default labels', async () => {
  const h = await setup()
  const result = await h.sheet({ file_paths: h.images, columns: 2, rows: 1, ocr: false })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const images = result.content.flatMap(block => block.type === 'image' ? [block] : [])
  expect(images).toHaveLength(2)
  expect(result.value).toMatchObject({
    columns: 2, rows: 1, ocr: { status: 'off' },
    pages: images.map((block, index) => ({ page: index + 1, image: { attachmentId: block.attachment.attachmentId } })),
    items: [
      { index: 1, page: 1, cell: 1, label: '1 asset-red-with-a-very-long-file-name.png', width: 40, height: 30 },
      { index: 2, page: 1, cell: 2 },
      { index: 3, page: 2, cell: 1 },
      { index: 4, page: 2, cell: 2, width: 64, height: 30 },
    ],
  })
  const first = result.content.find(block => block.type === 'text')
  expect(first && 'text' in first ? first.text : '').toContain('"page_count":2')
  const stored = await h.ctx.attachments.readImage(images[0]!.attachment)
  expect((await sharp(stored.data).metadata()).width).toBe(2 * 320)
})

it('uses explicit labels, rejects a mismatched label count, and presents every path', async () => {
  const h = await setup()
  const result = await h.sheet({ file_paths: h.images.slice(0, 2), labels: ['hero', 'villain'], ocr: false })
  expect(result.value).toMatchObject({ items: [{ label: 'hero' }, { label: 'villain' }] })
  expect((await h.sheet({ file_paths: h.images.slice(0, 2), labels: ['only one'] })).isError).toBe(true)
  expect(h.ctx.tools.get('image_contact_sheet')?.presentCall?.({ file_paths: ['a.png', 'b.png'] }))
    .toMatchObject({ kind: 'read', locations: [{ path: 'a.png' }, { path: 'b.png' }] })
})

it('reports unreadable files per item and fails only when none is readable', async () => {
  const h = await setup()
  await writeFile(join(h.root, 'notes.png'), 'not an image')
  const result = await h.sheet({ file_paths: [h.images[0], 'missing.png', 'notes.png'], ocr: false })
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({ pages: [expect.anything()], items: [{}, {}, {}] })
  expect(result.value).not.toHaveProperty(['items', 0, 'error'])
  expect(result.value).toHaveProperty(['items', 1, 'error'])
  expect(result.value).toHaveProperty(['items', 2, 'error'])
  expect(result.value).not.toHaveProperty(['items', 1, 'page'])
  const text = result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
  expect(text).toContain('"failed"')
  expect(text).not.toContain('not an image')
  const none = await h.sheet({ file_paths: ['missing.png', 'notes.png'], ocr: false })
  expect(none.isError).toBe(true)
})

it('refuses more images than maxContactImages and oversized source files', async () => {
  const h = await setup({ maxContactImages: 2 })
  expect((await h.sheet({ file_paths: h.images.slice(0, 3) })).isError).toBe(true)
  expect((await h.sheet({ file_paths: [] })).isError).toBe(true)
  const small = await setup({ maxContactImageBytes: 1024 })
  await sharp({ create: { width: 512, height: 512, channels: 3, background: '#000000', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toFile(join(small.root, 'big.png'))
  const result = await small.sheet({ file_paths: [small.images[0], 'big.png'], ocr: false })
  expect(result.value).toHaveProperty(['items', 1, 'error'], expect.stringContaining('maxContactImageBytes'))
})

it('refuses unbounded columns, rows and tile width before reading an image', async () => {
  const h = await setup()
  for (const invalid of [{ columns: 0 }, { columns: 33 }, { tile_width: 159 }, { tile_width: 1281 }]) {
    const refused = await h.sheet({ file_paths: h.images.slice(0, 1), ...invalid })
    expect(refused.isError).toBe(true)
    expect(refused.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain('Use positive bounded columns/rows and tile_width')
  }
})

it('reports the rotated dimensions of an EXIF-oriented image', async () => {
  const h = await setup()
  const file = 'rotated.jpg'
  await sharp({ create: { width: 90, height: 40, channels: 3, background: 'white' } })
    .withMetadata({ orientation: 6 }).jpeg().toFile(join(h.root, file))
  const result = await h.sheet({ file_paths: [file], ocr: false })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ items: [{ width: 40, height: 90 }] })
})

it('skips image metadata with no usable dimensions', async () => {
  const h = await setup()
  const decoder = sharp(join(h.root, h.images[0]!))
  const metadata = await decoder.metadata()
  const prototype = Object.getPrototypeOf(decoder) as Pick<typeof decoder, 'metadata'>
  vi.spyOn(prototype, 'metadata').mockResolvedValueOnce({ ...metadata, width: 0 })
  const result = await h.sheet({ file_paths: h.images.slice(0, 2), ocr: false })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ items: [{ error: 'Not a decodable image' }, { cell: 1, page: 1 }] })
})

it('reports a file that changes while it is being read and keeps the other image', async () => {
  const h = await setup()
  const [changed, stable] = h.images
  const readBytes = h.ctx.fs.readBytes.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'readBytes').mockImplementation(async (target, signal, maxBytes) => {
    const bytes = await readBytes(target, signal, maxBytes)
    if (target.displayPath === join(h.root, changed!)) {
      await writeFile(target.displayPath, Buffer.concat([bytes, Buffer.from('fixture update')]))
    }
    return bytes
  })
  const result = await h.sheet({ file_paths: [changed, stable], ocr: false })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ items: [
    { error: 'Image changed while it was read' },
    { page: 1, cell: 1 },
  ] })
})

it('reports a backend read failure per image even when it rejects with plain text', async () => {
  const h = await setup()
  vi.spyOn(h.ctx.fs, 'readBytes').mockRejectedValueOnce('fixture image unavailable')
  const result = await h.sheet({ file_paths: h.images.slice(0, 2), ocr: false })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ items: [{ error: 'fixture image unavailable' }, { page: 1, cell: 1 }] })
})

it('refuses an image contact request without a model route before reading files', async () => {
  const h = await setup()
  const read = vi.spyOn(h.ctx.fs, 'readBytes')
  const result = await executeToolFixture(h.ctx, {
    callId: ToolCallId('without-image-route'), name: 'image_contact_sheet',
    arguments: { file_paths: h.images }, signal: new AbortController().signal,
  })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('requires a resolved image-capable model route')
  expect(read).not.toHaveBeenCalled()
})

it.each([
  [{ maxContactPixels: 1024 }, 'Grid dimensions exceed image limits'],
  [{ maxContactBytes: 1024 }, 'Complete contact-sheet output exceeds maxContactBytes'],
] as const)('rejects a completed grid that exceeds its output limit', async (options, expected) => {
  const h = await setup(options)
  const result = await h.sheet({ file_paths: h.images, ocr: false })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain(expected)
})

it('returns bounded recognized text per image and reports an unavailable engine without failing', async () => {
  const h = await setup({ maxContactOcrCharacters: 8 })
  vi.mocked(Os.platform).mockReturnValue('darwin')
  // The RapidOCR engine keeps one worker per call; its fake answers each request line and counts the worker's close.
  const worker = { closed: 0 }
  const open = vi.spyOn(Media, 'openMediaWorker').mockImplementation(async () => ({
    request: async (line: string) => {
      const input = JSON.parse(line) as { frames: { id: string; timestamp_seconds: number }[] }
      return Buffer.from(JSON.stringify({ ok: true, language_used: 'en-US', frames: input.frames.map((frame, index) => ({
        ...frame, image_width: 40, image_height: 30, lines: index === 0
          ? [{ text: 'HELLO', bounding_box: { x: 0, y: 0, width: 1, height: 1 }, words: [] },
            { text: 'WORLD AGAIN', bounding_box: { x: 0, y: 0, width: 1, height: 1 }, words: [] }]
          : index === 2 ? [{ text: 'EXACTLY8', bounding_box: { x: 0, y: 0, width: 1, height: 1 }, words: [] },
            { text: 'EXTRA', bounding_box: { x: 0, y: 0, width: 1, height: 1 }, words: [] }] : [] })) }))
    },
    close: async () => { worker.closed += 1 },
  }))
  const result = await h.sheet({ file_paths: h.images.slice(0, 3) })
  expect(open).toHaveBeenCalledOnce()
  expect(worker.closed).toBe(1)
  expect(result.value).toMatchObject({ ocr: { status: 'ok', language_used: 'en-US' },
    items: [{ ocr_text: ['HELLO', 'WOR'], ocr_truncated: true }, { ocr_text: [] }, { ocr_text: ['EXACTLY8'], ocr_truncated: true }] })
  const unavailable = await setup({ ocrEngine: 'windows-native' })
  const missing = await unavailable.sheet({ file_paths: unavailable.images.slice(0, 1) })
  expect(missing.isError).toBe(false)
  expect(missing.value).toHaveProperty('ocr', { status: 'unavailable', failure_code: 'windows_only' })
})

it('reports each still-image OCR failure without failing the grid', async () => {
  const cases = [
    { name: 'outside the execution world', engine: {}, prepare: (h: Awaited<ReturnType<typeof setup>>) => {
      vi.spyOn(h.ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined) }, expected: { status: 'unavailable', failure_code: 'ocr_runtime_unavailable' } },
    { name: 'no interpreter', engine: { ocrPythonPath: '/nonexistent/python3' }, prepare: () => undefined,
      expected: { status: 'unavailable', failure_code: 'ocr_runtime_unavailable' } },
    { name: 'a bridge that stops', engine: {}, prepare: () => {
      vi.spyOn(Media, 'openMediaWorker').mockImplementation(async () => ({
        request: async () => { throw new Error('worker exited') }, close: async () => undefined }))
    }, expected: { status: 'unavailable', failure_code: 'ocr_runtime_unavailable' } },
    { name: 'a recognizer error', engine: {}, prepare: () => {
      vi.spyOn(Media, 'openMediaWorker').mockImplementation(async () => ({
        request: async () => Buffer.from(JSON.stringify({ ok: false, code: 'invalid_output' })),
        close: async () => undefined }))
    }, expected: { status: 'unavailable', failure_code: 'ocr_runtime_unavailable' } },
    { name: 'a missing language', engine: {}, prepare: () => {
      vi.spyOn(Media, 'openMediaWorker').mockImplementation(async () => ({
        request: async () => Buffer.from(JSON.stringify({ ok: false, code: 'language_unavailable' })),
        close: async () => undefined }))
    }, expected: { status: 'unavailable', failure_code: 'language_unavailable' } },
  ] as const
  vi.mocked(Os.platform).mockReturnValue('darwin')
  for (const testCase of cases) {
    const h = await setup(testCase.engine)
    testCase.prepare(h)
    const result = await h.sheet({ file_paths: h.images.slice(0, 2) })
    expect(result.isError, testCase.name).toBe(false)
    expect(result.value, testCase.name).toHaveProperty('ocr', expect.objectContaining(testCase.expected))
  }
})

it('keeps a grid when one batch of still images is not recognized and another is', async () => {
  vi.mocked(Os.platform).mockReturnValue('darwin')
  let calls = 0
  vi.spyOn(Media, 'openMediaWorker').mockImplementation(async () => ({
    request: async (line: string) => {
      calls += 1
      // A recognizer failure that leaves the engine usable marks this batch failed and goes on with the next.
      if (calls === 2) return Buffer.from(JSON.stringify({ ok: false, code: 'frame_decode_failed' }))
      const input = JSON.parse(line) as { frames: { id: string; timestamp_seconds: number }[] }
      return Buffer.from(JSON.stringify({ ok: true, language_used: 'en-US', frames: input.frames.map(frame => ({
        ...frame, image_width: 40, image_height: 30, lines: [] })) }))
    },
    close: async () => undefined }))
  const h = await setup({ ocrBatchFrames: 1 })
  const result = await h.sheet({ file_paths: h.images.slice(0, 3) })
  expect(result.isError).toBe(false)
  expect(result.value).toHaveProperty('ocr', { status: 'partial', language_used: 'en-US' })
  expect(calls).toBe(3)
})

it('reports a recognizer error on one batch as partial text when another batch answered', async () => {
  vi.mocked(Os.platform).mockReturnValue('darwin')
  let calls = 0
  vi.spyOn(Media, 'openMediaWorker').mockImplementation(async () => ({
    request: async (line: string) => {
      calls += 1
      if (calls === 2) return Buffer.from(JSON.stringify({ ok: false, code: 'invalid_output' }))
      const input = JSON.parse(line) as { frames: { id: string; timestamp_seconds: number }[] }
      return Buffer.from(JSON.stringify({ ok: true, language_used: 'en-US', frames: input.frames.map(frame => ({
        ...frame, image_width: 40, image_height: 30, lines: [] })) }))
    },
    close: async () => undefined }))
  const h = await setup({ ocrBatchFrames: 1 })
  const result = await h.sheet({ file_paths: h.images.slice(0, 3) })
  expect(result.isError).toBe(false)
  expect(result.value).toHaveProperty('ocr', { status: 'partial', language_used: 'en-US' })
  expect(calls).toBe(3)
})

it('removes the tool when the plugin is disposed', async () => {
  const h = await setup()
  expect(h.ctx.tools.get('image_contact_sheet')).toBeDefined()
  await h.plugin.dispose()
  expect(h.ctx.tools.get('image_contact_sheet')).toBeUndefined()
})
