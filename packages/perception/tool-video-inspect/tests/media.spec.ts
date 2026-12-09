/** Media adapters fail closed on provider output, cancellation, and confinement errors. */
import { PassThrough, Readable, Writable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { SubprocessRuntime, type SubprocessHandle, type SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { SandboxProvider } from '@deepseek-ai/dsh-sandbox'
import { afterEach, expect, it, vi } from 'vitest'
import { withActivityReports } from '../src/activity.ts'
import { openMediaWorker, runMedia, parseVideoMetadata } from '../src/media.ts'

const contexts: Context[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})
const policy = { mode: 'danger-full-access', workspaceRoot: process.cwd() } as const
const limits = { timeoutMs: 10_000, maxBytes: 100, graceMs: 100 }

async function fixture(kind: 'success' | 'stdout-missing' | 'encoded' | 'overflow' | 'failed' | 'spawn-error' | 'pending' | 'no-diagnostic',
  worker?: Pick<SubprocessHandle, 'stdin' | 'stdout'> & Partial<Pick<SubprocessHandle, 'done'>>) {
  const ctx = new Context()
  contexts.push(ctx)
  const calls: SubprocessSpawnSpec[] = [], cleanup: string[] = []
  const spawned = Promise.withResolvers<undefined>()
  class MediaRuntime extends SubprocessRuntime {
    async resolveExecutable(command: string): Promise<string> { return command }
    terminalEnvironment(): never { throw new Error('No terminal inspection') }
    spawnTerminal(): never { throw new Error('No terminal allocation') }
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      calls.push(spec)
      const stdout = kind === 'stdout-missing' ? undefined : kind === 'pending'
        ? Readable.from((async function* () {
          await new Promise<void>(resolve => spec.signal?.addEventListener('abort', () => { resolve() }, { once: true }))
          yield Buffer.alloc(0)
        })())
        : Readable.from([kind === 'encoded' ? 'encoded provider output' : Buffer.from(kind === 'overflow' ? 'x'.repeat(101) : 'bytes')])
      spawned.resolve(undefined)
      return { stdout, stdin: undefined, stderr: undefined, control: undefined,
        collected: kind === 'no-diagnostic' ? {} : { stderr: { readFrom: () => ({ text: 'decoder diagnostic', nextOffset: 18, lossy: false }) } },
        done: kind === 'spawn-error' ? Promise.reject(new Error('media executable unavailable'))
          : Promise.resolve({ exitCode: kind === 'failed' ? 7 : 0, signal: null }),
        terminate() { cleanup.push('terminate') }, waitForExit: async () => { cleanup.push('wait'); return true },
        ...worker,
      }
    }
  }
  await ctx.plugin(MediaRuntime).await()
  return { ctx, calls, cleanup, spawned }
}

it('terminates an inspection worker when the provider omits a required stream', async () => {
  const f = await fixture('success')
  await expect(openMediaWorker(f.ctx, ['media'], policy, undefined, limits)).rejects.toThrow('did not provide its streams')
  expect(f.cleanup).toEqual(['terminate', 'wait'])
})

it('keeps a partial next response when stdout coalesces the media worker replies', async () => {
  const stdout = new PassThrough()
  const requests: string[] = []
  const stdin = new Writable({ write(chunk: Uint8Array, _encoding, complete) {
    requests.push(Buffer.from(chunk).toString('utf8'))
    stdout.write(requests.length === 1 ? Buffer.from('first\nsec') : Buffer.from('ond\n'))
    complete()
  } })
  const f = await fixture('success', { stdout, stdin })
  const worker = await openMediaWorker(f.ctx, ['media'], policy, undefined, limits)
  try {
    expect(Buffer.from(await worker.request('{"index":1}', limits)).toString('utf8')).toBe('first')
    expect(Buffer.from(await worker.request('{"index":2}', limits)).toString('utf8')).toBe('second')
    expect(requests).toEqual(['{"index":1}\n', '{"index":2}\n'])
  } finally {
    await worker.close()
    stdout.destroy()
    stdin.destroy()
  }
})

it.each(['decoded data', 'unterminated output', 'write failure'] as const)('ends an inspection worker on %s', async (failure) => {
  const stdout = new PassThrough()
  const stdin = new Writable({ write(_chunk, _encoding, complete) {
    if (failure === 'write failure') { complete(new Error('Worker input is closed')); return }
    complete()
    if (failure === 'decoded data') stdout.emit('data', 'not a buffer')
    else stdout.write(Buffer.alloc(limits.maxBytes + 1, 120))
  } })
  const f = await fixture('success', { stdout, stdin })
  const worker = await openMediaWorker(f.ctx, ['media'], policy, undefined, limits)
  try {
    const message = { 'decoded data': 'non-binary bytes', 'unterminated output': 'byte limit', 'write failure': 'input is closed' }[failure]
    await expect(worker.request('{}', limits)).rejects.toThrow(message)
  } finally {
    await worker.close()
    stdout.destroy()
    stdin.destroy()
  }
  expect(f.cleanup).toEqual(['terminate', 'terminate', 'wait'])
})

it('reports cancellation while a provider is still accepting a request', async () => {
  const stdout = new PassThrough(), writing = Promise.withResolvers<undefined>()
  const stdin = new Writable({ write() { writing.resolve(undefined) } })
  const f = await fixture('success', { stdout, stdin })
  const caller = new AbortController()
  const worker = await openMediaWorker(f.ctx, ['media'], policy, caller.signal, limits)
  try {
    const pending = expect(worker.request('{}', limits)).rejects.toThrow('Canceled during write')
    await writing.promise
    caller.abort(new Error('Canceled during write'))
    await pending
  } finally {
    await worker.close()
    stdout.destroy()
    stdin.destroy()
  }
  expect(f.cleanup).toEqual(['terminate', 'terminate', 'wait'])
})

it.each([false, true])('retains the provider exit outcome and accepts missing diagnostics (failed exit read: %s)', async (fails) => {
  const stdout = new PassThrough()
  const settled = Promise.withResolvers<Awaited<SubprocessHandle['done']>>()
  const stdin = new Writable({ write(_chunk, _encoding, complete) {
    complete()
    if (fails) settled.reject('Exit facts unavailable')
    else settled.resolve({ exitCode: 3, signal: null })
    stdout.destroy()
  } })
  const f = await fixture('no-diagnostic', { stdout, stdin, done: settled.promise })
  const worker = await openMediaWorker(f.ctx, ['media'], policy, undefined, limits)
  try {
    const result = worker.request('{}', limits)
    if (fails) await expect(result).rejects.toBe('Exit facts unavailable')
    else await expect(result).rejects.toThrow('worker exited (exit 3) before answering')
  } finally {
    await worker.close()
    stdin.destroy()
  }
  expect(f.cleanup).toEqual(['terminate', 'terminate', 'wait'])
})

it.each(['stdout-missing', 'encoded', 'overflow', 'failed', 'spawn-error'] as const)(
  'rejects %s media output and awaits owned process cleanup', async (kind) => {
    const f = await fixture(kind)
    const message = { 'stdout-missing': 'output stream', encoded: 'non-binary', overflow: 'byte limit',
      failed: 'exit 7', 'spawn-error': 'executable unavailable' }[kind]
    await expect(runMedia(f.ctx, ['media'], policy, undefined, limits)).rejects.toThrow(message)
    expect(f.cleanup).toEqual(['terminate', 'wait'])
  })

it('reports activity to the inspection that owns the command, at start, per output chunk and at the end', async () => {
  const f = await fixture('success')
  let reports = 0
  await withActivityReports(() => { reports += 1 }, () => runMedia(f.ctx, ['media'], policy, undefined, limits))
  expect(reports).toBe(3)
  await runMedia(f.ctx, ['media'], policy, undefined, limits)
  expect(reports).toBe(3)
})

it('accepts binary output when a provider does not expose collected stderr', async () => {
  const f = await fixture('no-diagnostic')
  expect(await runMedia(f.ctx, ['media'], policy, undefined, limits)).toEqual({ bytes: Buffer.from('bytes'), diagnostic: '' })
})

it('forwards bounded in-memory input and a caller-owned diagnostic limit without using a shell', async () => {
  const f = await fixture('success')
  await runMedia(f.ctx, ['media', 'bridge.ps1'], policy, undefined,
    { ...limits, stdin: '{"frames":[]}', maxDiagnosticBytes: 4096 })
  expect(f.calls[0]).toMatchObject({ argv: ['media', 'bridge.ps1'],
    stdio: { stdin: { data: '{"frames":[]}' }, stdout: 'pipe', stderr: { maxBytes: 4096 } } })
})

it('rejects an already-cancelled operation before spawning', async () => {
  const f = await fixture('success'), controller = new AbortController()
  controller.abort(new Error('cancelled before media'))
  await expect(runMedia(f.ctx, ['media'], policy, controller.signal, limits)).rejects.toThrow('cancelled before media')
  expect(f.calls).toEqual([])
  expect(f.cleanup).toEqual([])
})

it('aborts a pending media command at its owned deadline and waits for cleanup', async () => {
  const f = await fixture('pending')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const operation = runMedia(f.ctx, ['media'], policy, undefined, limits)
  const failed = expect(operation).rejects.toThrow('timed out')
  await f.spawned.promise
  await vi.advanceTimersByTimeAsync(limits.timeoutMs)
  await failed
  expect(f.cleanup).toEqual(['terminate', 'wait'])
})

it('requires a confinement provider and forwards its returned command', async () => {
  const f = await fixture('success'), confinedPolicy = { ...policy, mode: 'read-only' } as const
  await expect(runMedia(f.ctx, ['media', 'input'], confinedPolicy, undefined, limits)).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
  expect(f.calls).toEqual([])
  class Confinement extends SandboxProvider {
    async confine(argv: readonly string[]) { return { argv: ['fixture-runner', ...argv], enforcement: 'full' as const,
      denialSignatures: [], runnerFailureRules: [] } }
  }
  await f.ctx.plugin(Confinement).await()
  expect(await runMedia(f.ctx, ['media', 'input'], confinedPolicy, undefined, limits)).toEqual({ bytes: Buffer.from('bytes'), diagnostic: 'decoder diagnostic' })
  expect(f.calls[0]?.argv).toEqual(['fixture-runner', 'media', 'input'])
})

it.each([
  { duration: 0, width: 2, height: 2, codec_name: 'h264' },
  { duration: 'Infinity', width: 2, height: 2, codec_name: 'h264' },
  { duration: 4, width: 0, height: 2, codec_name: 'h264' },
  { duration: 4, width: 1.5, height: 2, codec_name: 'h264' },
  { duration: 4, width: 2, height: -1, codec_name: 'h264' },
  { duration: 4, width: 2, height: 1.5, codec_name: 'h264' },
  { duration: 4, width: 2, height: 2, codec_name: null },
])('rejects invalid persisted probe facts %#', ({ duration, ...stream }) => {
  expect(() => parseVideoMetadata(Buffer.from(JSON.stringify({ format: { duration }, streams: [{ codec_type: 'video', ...stream }] })))).toThrow('invalid')
})

it('reports audio presence without inventing video observations', () => {
  expect(parseVideoMetadata(Buffer.from(JSON.stringify({ format: { duration: '4' }, streams: [null, 2, {},
    { codec_type: 'video', width: 2, height: 2, codec_name: 'h264' }, { codec_type: 'audio' }] })))).toMatchObject({ has_audio: true })
})

const longAudioProbe = { format: { duration: '67.523628', start_time: '0.000000' }, streams: [
  { codec_type: 'video', width: 64, height: 48, codec_name: 'h264', duration: '67.500000', start_time: '0.000000' },
  { codec_type: 'audio', duration: '67.523628', start_time: '0.000000' },
] }

it('selects video EOF for explicit video planning while preserving default container duration', () => {
  const bytes = Buffer.from(JSON.stringify(longAudioProbe))
  expect(parseVideoMetadata(bytes).duration_seconds).toBe(67.523628)
  expect(parseVideoMetadata(bytes, 'video')).toMatchObject({ duration_seconds: 67.5, has_audio: true })
  expect(parseVideoMetadata(Buffer.from(JSON.stringify({ ...longAudioProbe,
    format: { duration: 67.523628, start_time: 0 }, streams: [{ ...longAudioProbe.streams[0], duration: 67.5, start_time: 0 }],
  })), 'video').duration_seconds).toBe(67.5)
})

it.each([undefined, 'N/A', '', ' ', 'bad', 'Infinity', 0, -1, false, null, [], {}])(
  'keeps container duration when video stream duration is unavailable: %j', (duration) => {
    const bytes = Buffer.from(JSON.stringify({ ...longAudioProbe, streams: [{ ...longAudioProbe.streams[0], duration }] }))
    expect(parseVideoMetadata(bytes, 'video').duration_seconds).toBe(67.523628)
  })

it.each(['container', 'video'] as const)('rejects invalid container duration even for %s planning', (basis) => {
  expect(() => parseVideoMetadata(Buffer.from(JSON.stringify({ ...longAudioProbe,
    format: { duration: 'N/A', start_time: 0 },
  })), basis)).toThrow('invalid')
})

it.each(['container', 'video'] as const)('does not infer %s duration from frame counts or duration tags', (basis) => {
  const bytes = Buffer.from(JSON.stringify({ format: longAudioProbe.format, streams: [
    { codec_type: 'video', width: 64, height: 48, codec_name: 'h264', start_time: 0,
      nb_frames: '2025', avg_frame_rate: '30/1', tags: { DURATION: '00:01:07.500000000' } },
  ] }))
  expect(parseVideoMetadata(bytes, basis).duration_seconds).toBe(67.523628)
})

it.each([
  { format: { ...longAudioProbe.format, start_time: undefined } },
  { format: { ...longAudioProbe.format, start_time: 'N/A' } },
  { format: { ...longAudioProbe.format, start_time: 5 } },
  { streams: [{ ...longAudioProbe.streams[0], start_time: undefined }] },
  { streams: [{ ...longAudioProbe.streams[0], start_time: 'N/A' }] },
  { streams: [{ ...longAudioProbe.streams[0], start_time: -0.02 }] },
  { streams: [{ ...longAudioProbe.streams[0], start_time: 5 }] },
])('preserves container timestamp bounds when either media origin is unknown or offset: %j', (change) => {
  expect(parseVideoMetadata(Buffer.from(JSON.stringify({ ...longAudioProbe, ...change })), 'video').duration_seconds).toBe(67.523628)
})
