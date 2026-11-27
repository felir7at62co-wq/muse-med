/** Image contact sheets use the real filesystem, attachment store and sharp; only the OCR bridge process is substituted. */
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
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
import type { ImageContactSheet } from '../src/image-contact.ts'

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
  const value = result.value as unknown as ImageContactSheet
  expect(value).toMatchObject({ columns: 2, rows: 1, ocr: { status: 'off' } })
  expect(value.pages.map(page => page.page)).toEqual([1, 2])
  expect(value.items.map(({ index, page, cell }) => [index, page, cell])).toEqual([[1, 1, 1], [2, 1, 2], [3, 2, 1], [4, 2, 2]])
  expect(value.items[0]).toMatchObject({ label: '1 asset-red-with-a-very-long-file-name.png', width: 40, height: 30 })
  expect(value.items[3]).toMatchObject({ width: 64, height: 30 })
  expect(result.content.filter(block => block.type === 'image')).toHaveLength(2)
  const first = result.content.find(block => block.type === 'text')
  expect(first && 'text' in first ? first.text : '').toContain('"page_count":2')
  const stored = await h.ctx.attachments.readImage(value.pages[0]!.image)
  expect((await sharp(stored.data).metadata()).width).toBe(2 * 320)
})

it('uses explicit labels, rejects a mismatched label count, and presents every path', async () => {
  const h = await setup()
  const result = await h.sheet({ file_paths: h.images.slice(0, 2), labels: ['hero', 'villain'], ocr: false })
  expect((result.value as unknown as ImageContactSheet).items.map(item => item.label)).toEqual(['hero', 'villain'])
  expect((await h.sheet({ file_paths: h.images.slice(0, 2), labels: ['only one'] })).isError).toBe(true)
  expect(h.ctx.tools.get('image_contact_sheet')?.presentCall?.({ file_paths: ['a.png', 'b.png'] }))
    .toMatchObject({ kind: 'read', locations: [{ path: 'a.png' }, { path: 'b.png' }] })
})

it('reports unreadable files per item and fails only when none is readable', async () => {
  const h = await setup()
  await writeFile(join(h.root, 'notes.png'), 'not an image')
  const result = await h.sheet({ file_paths: [h.images[0], 'missing.png', 'notes.png'], ocr: false })
  expect(result.isError).toBe(false)
  const value = result.value as unknown as ImageContactSheet
  expect(value.items.map(item => item.error === undefined)).toEqual([true, false, false])
  expect(value.items[1]).not.toHaveProperty('page')
  expect(value.pages).toHaveLength(1)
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
  expect((result.value as unknown as ImageContactSheet).items[1]?.error).toContain('maxContactImageBytes')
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
          : [] })) }))
    },
    close: async () => { worker.closed += 1 },
  }))
  const result = await h.sheet({ file_paths: h.images.slice(0, 2) })
  expect(open).toHaveBeenCalledOnce()
  expect(worker.closed).toBe(1)
  const value = result.value as unknown as ImageContactSheet
  expect(value.ocr).toMatchObject({ status: 'ok', language_used: 'en-US' })
  expect(value.items[0]).toMatchObject({ ocr_text: ['HELLO', 'WOR'], ocr_truncated: true })
  expect(value.items[1]).toMatchObject({ ocr_text: [] })
  const unavailable = await setup({ ocrEngine: 'windows-native' })
  const missing = await unavailable.sheet({ file_paths: unavailable.images.slice(0, 1) })
  expect(missing.isError).toBe(false)
  expect((missing.value as unknown as ImageContactSheet).ocr).toEqual({ status: 'unavailable', failure_code: 'windows_only' })
})

it('removes the tool when the plugin is disposed', async () => {
  const h = await setup()
  expect(h.ctx.tools.get('image_contact_sheet')).toBeDefined()
  await h.plugin.dispose()
  expect(h.ctx.tools.get('image_contact_sheet')).toBeUndefined()
})
