/** Prepared OCR reaches the same evidence as live OCR, without a media slot, and says plainly when it is not ready yet. */
import { addAbortListener } from 'node:events'
import { chmod, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import * as Os from 'node:os'
import { isAbsolute, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { preparingNotice } from '../src/ocr.ts'
import { PrepStore } from '../src/prep-store.ts'
import { cleanupPrepFixtures, clip, contentBridge, CLIPS, setup, type PrepFixture } from './prep-fixture.ts'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: vi.fn(actual.platform) }
})

afterEach(cleanupPrepFixtures)

interface Evidence {
  frames: { id: string }[]
  segments: { evidence_frame_ids: string[] }[]
}

/** Everything a call produced except the identities that are random by design. */
async function produced(h: PrepFixture, value: Record<string, unknown>) {
  const at = (path: string) => isAbsolute(path) ? path : join(h.root, path)
  const raw = JSON.parse(await readFile(at(String(value.raw_json_path)), 'utf8')) as Evidence
  const order = new Map(raw.frames.map((frame, index) => [frame.id, index]))
  const { raw_json_path: _raw, merged_text_path: _text, raw_json_sha256: _digest, ...result } = value
  return { result, text: await readFile(at(String(value.merged_text_path)), 'utf8'),
    raw: { ...raw, frames: raw.frames.map(({ id: _id, ...frame }) => frame),
      segments: raw.segments.map(segment => ({ ...segment,
        evidence_frame_ids: segment.evidence_frame_ids
          .map(id => order.get(id)) })) } }
}

/** The calls a model makes: whole video from zero following next_start_seconds, an on-grid start and a doubled spacing. */
async function sequence(h: PrepFixture, file: string, tag: string) {
  const results: Awaited<ReturnType<typeof produced>>[] = []
  const save = async (args: Record<string, unknown>) => {
    const result = await h.ocr({ file_path: file, raw_json_path: `qa/${tag}-${results.length}.json`,
      merged_text_path: `qa/${tag}-${results.length}.txt`, ...args })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    const value = result.value as Record<string, unknown>
    expect(value.scan_status).not.toBe('preparing')
    results.push(await produced(h, value))
    return value
  }
  let next: number | undefined = 0
  while (next !== undefined) next = (await save({ start_seconds: next })).next_start_seconds as number | undefined
  await save({ start_seconds: 1.5, end_seconds: 3 })
  await save({ start_seconds: 1, frame_interval_seconds: 1 })
  return results
}

it.each(Object.keys(CLIPS) as (keyof typeof CLIPS)[])(
  'prepared OCR reproduces the live frames, lines, merged segments and text of the %s fixture', async (name) => {
    const h = await setup()
    const file = await clip(h, name)
    const bridge = contentBridge()
    await h.load({})
    const live = await sequence(h, file, 'live')
    expect((live.at(0)?.result as { scan_status?: string } | undefined)?.scan_status).toMatch(/^(complete|partial)$/u)
    await h.load({ prepDirectory: h.prepDirectory, prepWaitMs: 60_000 })
    const waited = await sequence(h, file, 'waited')
    const before = bridge.media()
    const cached = await sequence(h, file, 'cached')
    expect(bridge.media(), 'cached calls neither decode frames nor run the recognizer').toBe(before)
    expect(waited).toEqual(live)
    expect(cached).toEqual(live)
  }, 120_000,
)

it('serves prepared OCR while every media slot is busy, and writes fresh evidence for each call', async () => {
  const h = await setup({ maxConcurrent: 1, slotWaitMs: 0 })
  const file = await clip(h, 'red-blue')
  contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  const first = await h.ocr({ file_path: file, raw_json_path: 'qa/first.json' })
  expect(first.value).toMatchObject({ scan_status: 'complete' })
  const entered = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>()
  vi.spyOn(h.ctx.llm, 'resolveModelInfo').mockImplementationOnce(async (provider, model) => {
    entered.resolve(undefined)
    await gate.promise
    return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
  })
  const holder = h.call('video_inspect', { file_path: file })
  await entered.promise
  const busy = await h.call('video_contact_sheet', { file_path: file })
  expect(busy.error?.info).toEqual({ name: 'HarnessError', code: 'VIDEO_INSPECT_BUSY' })
  const second = await h.ocr({ file_path: file, raw_json_path: 'qa/second.json' })
  expect(second.isError, JSON.stringify(second.content)).toBe(false)
  expect(second.value).toMatchObject({ scan_status: 'complete', source_version: (first.value as { source_version: string }).source_version })
  const raw = (path: string) => readFile(join(h.root, path), 'utf8')
  const written = JSON.parse(await raw('qa/second.json')) as { frames: { id?: string }[] }
  expect(written.frames.length).toBeGreaterThan(0)
  expect(typeof written.frames[0]?.id).toBe('string')
  expect(await raw('qa/second.json')).not.toBe(await raw('qa/first.json'))
  gate.resolve(undefined)
  expect((await holder).isError).toBe(false)
}, 60_000)

it('one preparation serves identical bytes copied to another path', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  const copy = join(h.root, 'copy', 'episode.mp4')
  await mkdir(join(h.root, 'copy'))
  await copyFile(file, copy)
  const bridge = contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  const before = bridge.media()
  const copied = await h.ocr({ file_path: copy })
  expect(copied.value).toMatchObject({ scan_status: 'complete', path: copy })
  expect(bridge.media()).toBe(before)
  expect(await readdir(h.prepDirectory)).toHaveLength(1)
}, 60_000)

it('answers with the ready ranges and an estimate instead of evidence while its own source is still being prepared', async () => {
  const h = await setup()
  const file = await clip(h, 'eleven-seconds')
  const bridge = contentBridge()
  const gate = Promise.withResolvers<undefined>()
  const nextBatchEntered = Promise.withResolvers<undefined>()
  const release = bridge.run.getMockImplementation()!
  let batches = 0
  bridge.run.mockImplementation(async (...args) => {
    if (args[1].some(value => value.endsWith('ocr_bridge.ps1')) && ++batches > 1) {
      const signal = args[3]!
      using _listener = addAbortListener(signal, () => { gate.resolve(undefined) })
      nextBatchEntered.resolve(undefined)
      await gate.promise
      signal.throwIfAborted()
    }
    return await release(...args)
  })
  await h.load({ prepDirectory: h.prepDirectory, prepWaitMs: 0 })
  try {
    const answer = await h.ocr({ file_path: file, start_seconds: 5, raw_json_path: 'qa/wait.json', merged_text_path: 'qa/wait.txt' })
    expect(answer.isError, JSON.stringify(answer.content)).toBe(false)
    type Preparation = { state: string; ready_ranges: unknown[]; estimated_wait_seconds: number }
    const value = answer.value as { scan_status: string; notice: string; preparation: Preparation }
    expect(value).toMatchObject({ scan_status: 'preparing', text_source: 'ocr', interval: { start_seconds: 5, end_seconds: 10 },
      language_requested: 'auto', preparation: { state: 'running' } })
    expect(value.preparation.estimated_wait_seconds).toBeGreaterThanOrEqual(5)
    expect(value.notice).toBe(preparingNotice(value.preparation as never))
    expect(value.notice).toContain('不要在 bash 里另跑 FFmpeg 或 OCR')
    await expect(readFile(join(h.root, 'qa/wait.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    const tool = h.ctx.tools.get('video_ocr')!, meta = tool.output.presentationMeta?.({}, answer.value!) as
      { path?: string; sourceVersion?: string; scanStatus?: string }
    expect(meta).toMatchObject({ path: file, scanStatus: 'preparing' })
    expect(typeof meta.sourceVersion).toBe('string')
    await nextBatchEntered.promise
    const ready = await h.ocr({ file_path: file, start_seconds: 0, end_seconds: 2 })
    expect(ready.value).toMatchObject({ scan_status: 'complete' })
    const progress = await h.ocr({ file_path: file, start_seconds: 5 })
    expect(progress.value).toMatchObject({ scan_status: 'preparing',
      preparation: { state: 'running', ready_ranges: [{ start_seconds: 0, end_seconds: 2 }] } })
    gate.resolve(undefined)
    await vi.waitFor(async () => {
      expect((await h.ocr({ file_path: file, start_seconds: 5 })).value)
        .toMatchObject({ scan_status: 'partial', next_start_seconds: 10 })
    }, { timeout: 30_000 })
  } finally {
    gate.resolve(undefined)
  }
}, 90_000)

it('names the ready ranges and a wait in minutes for a long queue', () => {
  expect(preparingNotice({ state: 'queued', ready_ranges: [], estimated_wait_seconds: 150 }))
    .toBe('这个视频的字幕识别正在后台准备，已排到最前；还没有已好的区间；全部完成预计还要约 3 分钟。'
      + '已好的区间现在就能用 video_ocr 读取；其余部分先做别的集或别的步骤，过后再调用这一段。不要连续重试等待，也不要在 bash 里另跑 FFmpeg 或 OCR。')
  expect(preparingNotice({ state: 'running', ready_ranges: [{ start_seconds: 0, end_seconds: 12 }, { start_seconds: 24, end_seconds: 30 }],
    estimated_wait_seconds: 40 })).toContain('已好的区间：0–12 秒、24–30 秒；全部完成预计还要约 40 秒')
})

it('decodes in the call when the request is off the prepared grid, in another language, or its preparation failed', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  const bridge = contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  for (const args of [{ frame_interval_seconds: 0.4 }, { start_seconds: 0.25 }, { language: 'en-US' }]) {
    const before = bridge.media()
    const result = await h.ocr({ file_path: file, ...args })
    expect(result.value, JSON.stringify(args)).toMatchObject({ scan_status: 'complete' })
    expect(bridge.media(), JSON.stringify(args)).toBeGreaterThan(before)
  }
  const failing = await setup()
  const other = await clip(failing, 'red-blue')
  contentBridge({ fail: 'ocr_engine_unavailable' })
  await failing.load({ prepDirectory: failing.prepDirectory })
  expect((await failing.ocr({ file_path: other })).value).toMatchObject({ scan_status: 'failed', failure_code: 'ocr_engine_unavailable' })
}, 60_000)

it('keeps the Windows-only answer on other systems instead of preparing', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  vi.mocked(Os.platform).mockReturnValue('darwin')
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'failed', failure_code: 'windows_only' })
  // The directory exists from loading; nothing was prepared in it.
  expect(await readdir(h.prepDirectory)).toEqual([])
}, 30_000)

it('stops waiting when the caller is cancelled and stops preparing when the plugin is removed', async () => {
  const h = await setup()
  const file = await clip(h, 'eleven-seconds')
  const bridge = contentBridge()
  const release = bridge.run.getMockImplementation()!
  const entered = Promise.withResolvers<undefined>()
  let stopped = 0
  bridge.run.mockImplementation(async (...args) => {
    if (!args[1].some(value => value.endsWith('ocr_bridge.ps1'))) return await release(...args)
    const closed = Promise.withResolvers<never>()
    const signal = args[3]!
    using _listener = addAbortListener(signal, () => { stopped += 1; closed.reject(new Error('stopped')) })
    entered.resolve(undefined)
    return await closed.promise
  })
  const plugin = await h.load({ prepDirectory: h.prepDirectory, prepWaitMs: 60_000 })
  const controller = new AbortController()
  const waiting = h.ocr({ file_path: file }, controller.signal)
  try {
    await Promise.race([entered.promise, waiting.then(() => { throw new Error('OCR finished before the background recognizer started') })])
    controller.abort(new Error('caller left'))
    expect((await waiting).isError).toBe(true)
    expect(stopped).toBe(0)
  } finally {
    controller.abort()
    await plugin.dispose()
    await waiting
  }
  expect(stopped).toBe(1)
  expect(h.ctx.tools.get('video_ocr')).toBeUndefined()
}, 90_000)

it('rejects a relative preprocessing directory when the plugin loads', async () => {
  const h = await setup()
  await expect(h.load({ prepDirectory: 'relative/prep' })).rejects.toThrow('prepDirectory must be an absolute Host directory')
})

it('creates the preprocessing directory when the plugin loads, and refuses to load when it cannot hold files', async () => {
  const h = await setup()
  await h.load({ prepDirectory: join(h.prepDirectory, 'nested') })
  expect(await readdir(join(h.prepDirectory, 'nested'))).toEqual([])
  await writeFile(join(h.root, 'occupied'), 'a file, not a directory')
  await expect(h.load({ prepDirectory: join(h.root, 'occupied', 'prep') }))
    .rejects.toThrow(`prepDirectory ${join(h.root, 'occupied', 'prep')} cannot hold preprocessing results`)
  vi.spyOn(PrepStore.prototype, 'prepare').mockRejectedValueOnce('a store on read-only media')
  await expect(h.load({ prepDirectory: h.prepDirectory }))
    .rejects.toThrow('cannot hold preprocessing results: a store on read-only media')
  if (process.platform === 'win32' || process.getuid?.() === 0) return
  const locked = join(h.root, 'locked')
  await mkdir(locked, { mode: 0o500 })
  try {
    await expect(h.load({ prepDirectory: locked })).rejects.toThrow(/cannot hold preprocessing results: .*EACCES/u)
  } finally { await chmod(locked, 0o700) }
}, 30_000)

it('reads the FFmpeg build again after a failed version read', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  const bridge = contentBridge()
  const release = bridge.run.getMockImplementation()!
  let refused = false
  let versions = 0
  bridge.run.mockImplementation(async (...args) => {
    if (args[1].includes('-version')) {
      versions += 1
      if (!refused) { refused = true; throw new Error('version unavailable') }
    }
    return await release(...args)
  })
  await h.load({ prepDirectory: h.prepDirectory })
  const failure = await h.ocr({ file_path: file })
  expect(failure.isError).toBe(true)
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  expect(bridge.commands.filter(argv => argv.includes('-version'))).toHaveLength(1)
  expect(versions).toBe(2)
}, 30_000)

/** Total bytes the preprocessing store holds. */
async function prepStoreBytes(path: string): Promise<number> {
  let total = 0
  for (const item of await readdir(path, { recursive: true, withFileTypes: true })) {
    if (item.isFile()) total += (await import('node:fs/promises').then(fs => fs.stat(join(item.parentPath, item.name)))).size
  }
  return total
}

it('ignores a stored entry of another processing version and prepares the source again', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  const bridge = contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  const [key] = await readdir(h.prepDirectory)
  const entryPath = join(h.prepDirectory, key!, 'ocr.json')
  const entry = JSON.parse(await readFile(entryPath, 'utf8')) as Record<string, unknown>
  await writeFile(entryPath, JSON.stringify({ ...entry, processing: 'other' }))
  const warn = vi.spyOn(h.ctx.logger, 'warn')
  await h.load({ prepDirectory: h.prepDirectory })
  const before = bridge.media()
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  expect(bridge.media()).toBeGreaterThan(before)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('belongs to another processing version'))
}, 30_000)

it('leaves an undecodable or empty batch unprepared, decodes it in the call, and prepares it on the next request', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  const bridge = contentBridge()
  const release = bridge.run.getMockImplementation()!
  let extractions = 0
  bridge.run.mockImplementation(async (...args) => {
    if (!args[1].includes('mjpeg')) return await release(...args)
    extractions += 1
    if (extractions === 1) throw new Error('decoder stalled')
    const output = await release(...args)
    // The second batch decodes, but its showinfo lines and images are dropped, so no selected frame comes back.
    return extractions === 2 ? { bytes: Buffer.alloc(0), diagnostic: output.diagnostic.replace(/^.*\bn:\s*\d+\s+pts:.*$/gmu, '') } : output
  })
  await h.load({ prepDirectory: h.prepDirectory })
  // A live call decodes the batches preparation left out, and the repeat serves every batch from the store.
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete',
    coverage: { planned_frame_count: 8, processed_frame_count: 8, failed_frame_count: 0 } })
  expect(extractions).toBe(4)
  // The repeat runs preparation again from the start and the stored batches answer it without decoding.
  await vi.waitFor(async () => {
    expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  }, { timeout: 30_000 })
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  const before = bridge.media()
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  expect(bridge.media()).toBe(before)
}, 60_000)

it('keeps a recognizer answer for an unknown frame or for another time out of the store', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  const bridge = contentBridge()
  const release = bridge.run.getMockImplementation()!
  let recognitions = 0
  bridge.run.mockImplementation(async (...args) => {
    const output = await release(...args)
    if (!args[1].some(value => value.endsWith('ocr_bridge.ps1')) || ++recognitions > 1) return output
    const answer = JSON.parse(Buffer.from(output.bytes).toString('utf8')) as { frames: { id: string; timestamp_seconds: number }[] }
    answer.frames[0]!.timestamp_seconds += 1
    answer.frames.push({ ...answer.frames[1]!, id: 'frame-unknown' })
    return { ...output, bytes: Buffer.from(JSON.stringify(answer)) }
  })
  await h.load({ prepDirectory: h.prepDirectory })
  const first = bridge.media()
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'complete' })
  const [key] = await readdir(h.prepDirectory)
  const entry = JSON.parse(await readFile(join(h.prepDirectory, key!, 'ocr.json'), 'utf8')) as { samples: Record<string, number> }
  expect(entry.samples).not.toHaveProperty('0')
  expect(Object.keys(entry.samples)).toHaveLength(7)
  expect(bridge.media() - first).toBe(8)
}, 60_000)

it('fails preparation of a source with an unknown time origin, and the call reports the origin as before', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  const bridge = contentBridge()
  const release = bridge.run.getMockImplementation()!
  bridge.run.mockImplementation(async (...args) => {
    const output = await release(...args)
    if (!args[1].includes('-read_intervals')) return output
    const probe = JSON.parse(Buffer.from(output.bytes).toString('utf8')) as Record<string, unknown>
    delete probe.format
    return { ...output, bytes: Buffer.from(JSON.stringify(probe)) }
  })
  const warn = vi.spyOn(h.ctx.logger, 'warn')
  await h.load({ prepDirectory: h.prepDirectory })
  const result = await h.ocr({ file_path: file, raw_json_path: 'qa/origin.json' })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('非零或未知起点')
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('非零或未知起点'))
  await expect(readFile(join(h.root, 'qa/origin.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(bridge.media()).toBe(0)
}, 30_000)

it('fails preparation when the bridge script is outside the execution world, and the call reports the unavailable runtime', async () => {
  const h = await setup()
  const file = await clip(h, 'red-blue')
  contentBridge()
  vi.spyOn(h.ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined)
  const warn = vi.spyOn(h.ctx.logger, 'warn')
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await h.ocr({ file_path: file })).value).toMatchObject({ scan_status: 'failed', failure_code: 'ocr_runtime_unavailable' })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('the local OCR bridge is outside this execution world'))
}, 30_000)

it('never deletes stored text for capacity: a source that does not fit pauses, is logged, and is read in the call', async () => {
  const h = await setup()
  const first = await clip(h, 'red-blue'), second = await clip(h, 'eleven-seconds')
  contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await h.ocr({ file_path: first })).value).toMatchObject({ scan_status: 'complete' })
  const [firstKey = ''] = await readdir(h.prepDirectory)
  const firstEntry = await readFile(join(h.prepDirectory, firstKey, 'ocr.json'), 'utf8')
  // Room for the first source, but not for the second source's first batch beside it.
  const capacity = await prepStoreBytes(h.prepDirectory) + 200
  await h.load({ prepDirectory: h.prepDirectory, prepMaxBytes: capacity })
  const warn = vi.spyOn(h.ctx.logger, 'warn')
  const live = await h.ocr({ file_path: second })
  expect(live.value).toMatchObject({ scan_status: 'partial', next_start_seconds: 5,
    coverage: { planned_frame_count: 10, processed_frame_count: 10 } })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(`reached prepMaxBytes (${capacity} bytes)`))
  expect(await readdir(h.prepDirectory)).toEqual([firstKey])
  expect(await readFile(join(h.prepDirectory, firstKey, 'ocr.json'), 'utf8')).toBe(firstEntry)
  expect(await prepStoreBytes(h.prepDirectory)).toBeLessThanOrEqual(capacity)
  // The full store reads as full: the next request starts no decoding for preparation, only the call's own.
  const before = await prepStoreBytes(h.prepDirectory)
  expect((await h.ocr({ file_path: second, start_seconds: 5 })).value).toMatchObject({ scan_status: 'partial' })
  expect(await prepStoreBytes(h.prepDirectory)).toBe(before)
}, 60_000)

it('estimates a queued source from the assumed run time while the pool is busy', async () => {
  const h = await setup({ prepPoolSize: 1, prepWaitMs: 0, prepAssumedSeconds: 90 })
  const first = await clip(h, 'red-blue'), second = await clip(h, 'sixty-fps')
  const bridge = contentBridge()
  const release = bridge.run.getMockImplementation()!, gate = Promise.withResolvers<undefined>()
  bridge.run.mockImplementation(async (...args) => {
    if (args[1].some(value => value.endsWith('ocr_bridge.ps1'))) await gate.promise
    return await release(...args)
  })
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await h.ocr({ file_path: first })).value).toMatchObject({ scan_status: 'preparing', preparation: { state: 'running' } })
  // A wait of a minute or more is estimated in whole minutes.
  expect((await h.ocr({ file_path: second })).value).toMatchObject({ scan_status: 'preparing',
    preparation: { state: 'queued', ready_ranges: [], estimated_wait_seconds: 120 } })
  gate.resolve(undefined)
}, 30_000)
