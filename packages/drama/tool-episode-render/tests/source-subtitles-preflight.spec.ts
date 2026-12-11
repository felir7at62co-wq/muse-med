import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { fileSha256 } from '../src/cache.ts'
import type { IssuedReceiptLedger } from '../src/issued-receipts.ts'
import { createSourceSubtitleScanner, isTaskUnattended, preflightSourceSubtitles } from '../src/source-subtitles-preflight.ts'
import { cleanup, runContext, tempProject } from './harness.ts'

const cue = { index: 1, text: '给我女儿买几件衣服', startSeconds: 1, endSeconds: 1.4 }

async function fixture() {
  const root = await tempProject(), ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await cleanup(root) })
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('preflight-owner'), {}, { cwd: root })
  const parent = { ...runContext(), agent }
  const source = join(root, 'source.mp4')
  await writeFile(source, 'original source bytes')
  const hashes = new Map<string, unknown>()
  const ledger: IssuedReceiptLedger = {
    record: (_session, _kind, key, value) => { hashes.set(key, value) },
    read: (_session, _kind, key, schema) => {
      const parsed = schema.safeParse(hashes.get(key))
      return parsed.success ? parsed.data : undefined
    },
  }
  return { root, ctx, parent, source, ledger, hashes }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

function registerOcr(f: Fixture, fault?: 'failed' | 'cross-file' | 'missing' | 'invalid-json' | 'empty' | 'invalid-schema'
  | 'wrong-range' | 'source-changed' | 'prepared-changed' | 'partial-limit' | 'bad-result' | 'out-of-clip') {
  const ocr = vi.fn(async (args: { file_path: string; start_seconds?: number }) => {
    const start = args.start_seconds ?? 0
    const failed = fault === 'failed'
    if (fault === 'bad-result') return {}
    const end = start === 0 && !failed ? 1 : 2
    const frames = start === 0 && failed ? [] : [start, start + 0.5].map(timestamp_seconds => ({ timestamp_seconds, image_height: 180,
      lines: [
        { text: '给我女儿买几件衣服', bounding_box: { y: 4, height: 10 } },
        { text: '服装店', bounding_box: { y: 124, height: 10 } },
        ...(timestamp_seconds === 0 ? [{ text: '给我女儿买几件衣服', bounding_box: { y: 124, height: 10 } }] : []),
      ] }))
    if (fault === 'out-of-clip' && frames[0] !== undefined) frames[0].timestamp_seconds = 10
    const rangeEnd = fault === 'partial-limit' ? start + 1 : end
    const summary = { path: fault === 'cross-file' ? join(f.root, 'neighbor.mp4') : args.file_path, source_version: 'current',
      duration_seconds: fault === 'partial-limit' ? 20 : 2,
      interval: { start_seconds: start, end_seconds: rangeEnd },
      scan_status: failed ? 'failed' : rangeEnd === 2 && fault !== 'partial-limit' ? 'complete' : 'partial',
      coverage: { failed_frame_count: failed ? 4 : 0, planned_frame_count: failed ? 4 : 2,
        processed_frame_count: frames.length, frame_interval_seconds: 0.5 } }
    const evidence = { schema_version: 1, evidence_algorithm: 'decoded-pts-spatial-v2',
      ...summary, ...(fault === 'wrong-range' ? { interval: { start_seconds: start, end_seconds: 0 } } : {}), frames }
    const bytes = fault === 'invalid-json' ? '{' : fault === 'empty' ? '' : fault === 'invalid-schema' ? '{}' : JSON.stringify(evidence)
    const raw = join(f.root, `scan-${start}.json`)
    if (fault !== 'missing') await writeFile(raw, bytes)
    if (fault === 'source-changed') await writeFile(f.source, 'source bytes changed during OCR')
    if (fault === 'prepared-changed') await writeFile(join(f.root, 'prepared.mp4'), 'prepared bytes changed during OCR')
    return { ...summary, raw_json_path: raw, raw_json_sha256: createHash('sha256').update(bytes).digest('hex') }
  })
  const dispose = f.ctx.tools.register(defineTool({ name: 'video_ocr', description: 'Scripted OCR evidence',
    parameters: { file_path: { type: 'string', required: true }, start_seconds: { type: 'number' }, frame_interval_seconds: { type: 'number' } },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: ocr }))
  return { ocr, dispose }
}

function clips(source: string) {
  return [{ shot: 1, startUs: 0, durationUs: 2_000_000, source, prepared: source }]
}

it('keeps time-shifted text, title text and signs from triggering dialogue erasure and reuses ranges for unchanged bytes', async () => {
  const f = await fixture(), { ocr } = registerOcr(f)
  const execute = () => preflightSourceSubtitles(f.root, clips(f.source), [cue], createSourceSubtitleScanner(f.ctx, f.parent, f.ledger))
  const first = await execute()
  expect(first.warnings).toEqual([])
  expect(first.hashes.get(f.source)).toBe(await fileSha256(f.source))
  expect(ocr.mock.calls.map(([args]) => args.start_seconds)).toEqual([0, 1])
  expect(f.hashes.size).toBe(2)
  await execute()
  expect(ocr).toHaveBeenCalledTimes(2)
  const secondRange = join(f.root, 'scan-1.json')
  await writeFile(secondRange, 'overwritten evidence')
  await execute()
  expect(ocr).toHaveBeenCalledTimes(3)
  expect(await readFile(secondRange, 'utf8')).toContain('decoded-pts-spatial-v2')
  await writeFile(f.source, 'replacement source bytes')
  await execute()
  expect(ocr).toHaveBeenCalledTimes(5)
})

it('keeps a failed scan pending and respects OCR restrictions and caller cancellation', async () => {
  const f = await fixture(), { ocr, dispose } = registerOcr(f, 'failed')
  let scan = createSourceSubtitleScanner(f.ctx, f.parent, f.ledger)
  await expect(preflightSourceSubtitles(f.root, clips(f.source), [cue], scan))
    .resolves.toMatchObject({ warnings: [expect.stringContaining('源片对白字待核')] })
  expect(f.hashes.size).toBe(0)
  const lift = f.ctx.tools.guard(exec => exec.name === 'video_ocr' ? { reason: 'OCR denied here' } : undefined)
  await expect(preflightSourceSubtitles(f.root, clips(f.source), [cue], scan))
    .resolves.toMatchObject({ warnings: [expect.stringContaining('源片对白字待核')] })
  expect(ocr).toHaveBeenCalledOnce()
  lift()
  const aborted = new AbortController()
  scan = createSourceSubtitleScanner(f.ctx, { ...f.parent, signal: aborted.signal }, f.ledger)
  aborted.abort(new Error('task ended'))
  await expect(preflightSourceSubtitles(f.root, clips(f.source), [cue], scan)).rejects.toThrow('task ended')
  dispose()
})

it('rejects a source different from the prepared bytes and treats an absent Host classifier as ordinary use', async () => {
  const f = await fixture(), { ocr } = registerOcr(f)
  const prepared = join(f.root, 'prepared.mp4')
  await writeFile(prepared, 'different bytes')
  await expect(preflightSourceSubtitles(f.root, [{ ...clips(f.source)[0]!, prepared }], [cue],
    createSourceSubtitleScanner(f.ctx, f.parent, f.ledger))).rejects.toMatchObject({ code: 'SOURCE_SUBTITLE_PRECHECK_SOURCE_CHANGED' })
  expect(ocr).not.toHaveBeenCalled()
  expect(isTaskUnattended(f.ctx, f.parent.agent)).toBe(false)
  f.ctx.provide('sessionCoordinator', { isUnattendedProduction: 'wrong type' } as never)
  expect(isTaskUnattended(f.ctx, f.parent.agent)).toBe(false)
  expect(isTaskUnattended(f.ctx, undefined)).toBe(false)
})

it.each(['cross-file', 'missing', 'invalid-json', 'empty', 'invalid-schema', 'wrong-range', 'bad-result', 'partial-limit'] as const)(
  'leaves %s OCR evidence pending without signing off on the source', async (fault) => {
    const f = await fixture(), { ocr } = registerOcr(f, fault)
    await expect(preflightSourceSubtitles(f.root, clips(f.source), [cue], createSourceSubtitleScanner(f.ctx, f.parent, f.ledger)))
      .resolves.toMatchObject({ warnings: [expect.stringContaining('源片对白字待核')] })
    expect(ocr).toHaveBeenCalledTimes(fault === 'partial-limit' ? 8 : 1)
    expect(f.hashes.size).toBe(fault === 'partial-limit' ? 8 : 0)
  })

it.each(['source-changed', 'prepared-changed'] as const)('requires re-preparation if %s during OCR', async (fault) => {
  const f = await fixture()
  registerOcr(f, fault)
  const prepared = join(f.root, 'prepared.mp4')
  await writeFile(prepared, 'original source bytes')
  await expect(preflightSourceSubtitles(f.root, [{ ...clips(f.source)[0]!, prepared }], [cue],
    createSourceSubtitleScanner(f.ctx, f.parent, f.ledger))).rejects.toMatchObject({ code: 'SOURCE_SUBTITLE_PRECHECK_SOURCE_CHANGED' })
})

it('skips silent clips and frames beyond the edit and never scans a foreign original', async () => {
  const f = await fixture(), { ocr } = registerOcr(f, 'out-of-clip')
  const foreign = await tempProject()
  onTestFinished(async () => { await cleanup(foreign) })
  const outside = join(foreign, 'elsewhere.mp4')
  await writeFile(outside, 'someone else’s media')
  const first = clips(f.source)[0]!
  const scan = createSourceSubtitleScanner(f.ctx, f.parent, f.ledger)
  await expect(preflightSourceSubtitles(f.root, [first], [], scan)).resolves.toMatchObject({ warnings: [] })
  await expect(preflightSourceSubtitles(f.root, [{ ...first, source: outside }, { ...first, source: join(f.root, 'missing.mp4') }],
    [cue], scan)).resolves.toMatchObject({
    warnings: [expect.stringContaining('当前项目内可核对'), expect.stringContaining('当前项目内可核对')],
  })
  expect(ocr).not.toHaveBeenCalled()
  await expect(preflightSourceSubtitles(f.root, [first], [cue], scan)).resolves.toMatchObject({ warnings: [] })
})

it('replaces cached evidence that points to another source even when the artifact has a valid digest', async () => {
  const f = await fixture(), { ocr } = registerOcr(f)
  const scan = createSourceSubtitleScanner(f.ctx, f.parent, f.ledger)
  const bytes = await fileSha256(f.source)
  await scan(f.root, f.source, bytes)
  const raw = join(f.root, 'scan-0.json')
  const document = (await readFile(raw, 'utf8')).replace(JSON.stringify(f.source), JSON.stringify(join(f.root, 'foreign.mp4')))
  await writeFile(raw, document)
  const key = JSON.stringify([f.root, f.source, bytes, 0])
  f.hashes.set(key, { project: f.root, raw_json_path: raw, raw_json_sha256: createHash('sha256').update(document).digest('hex') })
  expect((await scan(f.root, f.source, bytes)).complete).toBe(true)
  expect(ocr).toHaveBeenCalledTimes(3)
  const wrongInterval = (await readFile(raw, 'utf8')).replace('"start_seconds":0', '"start_seconds":0.5')
  await writeFile(raw, wrongInterval)
  f.hashes.set(key, { project: f.root, raw_json_path: raw,
    raw_json_sha256: createHash('sha256').update(wrongInterval).digest('hex') })
  expect((await scan(f.root, f.source, bytes)).complete).toBe(true)
  expect(ocr).toHaveBeenCalledTimes(4)
})

it('detects original changes even after a cached scan', async () => {
  const f = await fixture(), { ocr } = registerOcr(f)
  const prepared = join(f.root, 'prepared.mp4')
  await writeFile(prepared, 'original source bytes')
  const changed = Object.assign(async () => {
    await writeFile(f.source, 'source changed before cached read completed')
    return { complete: true, ranges: [] }
  }, { signal: f.parent.signal })
  await expect(preflightSourceSubtitles(f.root, [{ ...clips(f.source)[0]!, prepared }], [cue], changed))
    .rejects.toMatchObject({ code: 'SOURCE_SUBTITLE_PRECHECK_SOURCE_CHANGED' })
  expect(ocr).not.toHaveBeenCalled()
})
