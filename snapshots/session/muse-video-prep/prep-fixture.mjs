/** Replay prepared video OCR: a stored source answers without decoding, and an unfinished one answers `preparing`. */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { basename, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { importSnapshotPackage } from '../muse-fixture-import.mjs'

const [{ SubprocessRuntime }, { FsVersion }] = await Promise.all([
  importSnapshotPackage('@deepseek-ai/dsh-subprocess', new URL('../../../packages/perception/tool-video-inspect/package.json', import.meta.url)),
  importSnapshotPackage('@deepseek-ai/dsh-fs', new URL('../../../packages/perception/tool-video-inspect/package.json', import.meta.url)),
])

const TEXT = ['字幕：门已经打开。', 'The door is open.']
const SOURCE = { 'fixture.mp4': 1, 'waiting.mp4': 6 }
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
const VERSION = 'ffmpeg version 7.1-snapshot Copyright (c) 2000-2025 the FFmpeg developers'
const PREPARED = 'fixture.mp4'
const DISPLAYS = ['fixture.mp4', 'waiting.mp4', 'qa/prepared.json', 'qa/prepared.txt',
  'qa/cached.json', 'qa/cached.txt', 'qa/waiting.json', 'qa/waiting.txt']

export const name = 'snapshot-video-prep'
export const inject = ['fs', 'tools', 'llm', 'agents']

/** Install deterministic media processes over two seeded sources and verify the three real tool results.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped Headless composition.
 */
export function apply(ctx) {
  const commands = [], running = new Set()
  ctx.effect(() => {
    const resolve = ctx.fs.resolve.bind(ctx.fs), stat = ctx.fs.stat.bind(ctx.fs)
    let displayTargets
    const displays = () => displayTargets ??= Promise.all(DISPLAYS
      .map(async display => [(await resolve(display, { cwd: process.cwd() })).targetKey, display]))
      .then(entries => new Map(entries))
    ctx.fs.resolve = async (path, options) => {
      const target = await resolve(path, options)
      // Keep the real target key while fixing only its temporary-root display input.
      const displayPath = (await displays()).get(target.targetKey)
      return displayPath === undefined ? target : { ...target, displayPath }
    }
    ctx.fs.stat = async (target, signal) => {
      const info = await stat(target, signal)
      return info && (await displays()).has(target.targetKey)
        ? { ...info, version: FsVersion('fixture-video-version') } : info
    }
    // Frame identities enter bounded evidence hashed into the result, so this run numbers them instead of randomizing them.
    const randomUUID = crypto.randomUUID
    let identities = 0
    crypto.randomUUID = () => {
      identities += 1
      return `00000000-0000-4000-8000-${String(identities).padStart(12, '0')}`
    }
    syncBuiltinESMExports()
    return () => {
      ctx.fs.resolve = resolve
      ctx.fs.stat = stat
      crypto.randomUUID = randomUUID
      syncBuiltinESMExports()
    }
  })

  /** A recognizer whose answers follow the exact JPEG bytes it receives. */
  const recognizer = () => {
    const handle = { terminated: false }
    running.add(handle)
    const stdout = new Readable({ read() {} }), exit = Promise.withResolvers()
    let pending = ''
    const stdin = new Writable({
      write(chunk, _encoding, done) {
        pending += chunk.toString('utf8')
        for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
          const input = JSON.parse(pending.slice(0, end))
          pending = pending.slice(end + 1)
          assert.equal(input.language, 'auto')
          stdout.push(Buffer.from(`${JSON.stringify({ ok: true, language_used: 'zh-Hans-CN', frames: input.frames.map((frame) => {
            const digest = crypto.createHash('sha256').update(frame.image_base64).digest('hex')
            return { id: frame.id, timestamp_seconds: frame.timestamp_seconds, image_width: 640, image_height: 360,
              lines: TEXT.map((text, index) => ({ text: `${text} ${digest.slice(0, 2)}`,
                bounding_box: { x: 10, y: 20 + index * 40, width: 300, height: 30 }, words: [] })) }
          }) })}\n`, 'utf8'))
        }
        done()
      },
      final(done) {
        assert.equal(pending, '', 'Every request line is complete')
        stdout.push(null)
        exit.resolve({ exitCode: 0, signal: null })
        done()
      },
    })
    return { stdin, stdout, stderr: undefined, control: undefined,
      collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
      done: exit.promise, terminate() { handle.terminated = true },
      async waitForExit() { assert.ok(handle.terminated); running.delete(handle); return true } }
  }

  /** One finished media process whose complete bytes are known before it is awaited. */
  const finished = (bytes, diagnostic = '') => {
    const stdout = Readable.from([bytes]), handle = { terminated: false }
    running.add(handle)
    return { stdin: undefined, stdout, stderr: undefined, control: undefined,
      collected: { stderr: { readFrom: () => ({ text: diagnostic, nextOffset: diagnostic.length, lossy: false }) } },
      done: Promise.resolve({ exitCode: 0, signal: null }),
      terminate() { handle.terminated = true },
      async waitForExit() { assert.ok(handle.terminated); running.delete(handle); return true } }
  }

  /** A decode that never finishes until the preparation is aborted, so the caller still sees it running. */
  const held = signal => {
    const stdout = new Readable({ read() {} }), exit = Promise.withResolvers()
    const handle = { terminated: false, stdout, finish() {
      if (handle.terminated) return
      handle.terminated = true
      stdout.push(null)
      exit.resolve({ exitCode: null, signal: 'SIGTERM' })
      running.delete(handle)
    } }
    running.add(handle)
    signal?.addEventListener('abort', handle.finish, { once: true })
    return { stdin: undefined, stdout, stderr: undefined, control: undefined,
      collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
      done: exit.promise, terminate() { handle.finish() }, async waitForExit() { assert.ok(handle.terminated); return true } }
  }

  class PrepMedia extends SubprocessRuntime {
    async resolveExecutable(command) { return command }
    async terminalEnvironment() { return { platform: 'posix' } }
    async spawnTerminal() { throw new Error('The prepared OCR fixture does not allocate terminals') }
    spawn(spec) {
      spec.signal?.throwIfAborted()
      commands.push([...spec.argv])
      const file = spec.argv.includes('-i') ? basename(spec.argv[spec.argv.indexOf('-i') + 1]) : basename(spec.argv.at(-1))
      if (spec.argv[0] === 'ocr-fixture-python') {
        assert.deepEqual(spec.argv.slice(1, 5), ['-I', '-B', '-X', 'utf8'])
        assert.equal(basename(spec.argv[5]), 'ocr_bridge.py')
        return recognizer()
      }
      switch (spec.argv[0]) {
        case 'ffmpeg': {
          if (spec.argv.includes('-version')) {
            assert.equal(spec.argv[1], '-hide_banner')
            return finished(Buffer.from(`${VERSION}\n`))
          }
          const selection = spec.argv[spec.argv.indexOf('-vf') + 1]
          const selected = [...selection.matchAll(/eq\(pts\\?,(\d+)\)/gu)].map(match => Number(match[1]))
          assert.ok(selected.length > 0, selection)
          assert.equal(spec.argv[spec.argv.indexOf('-frames:v') + 1], String(selected.length))
          if (file === PREPARED) assert.deepEqual(selected, [0])
          if (file === 'waiting.mp4' && spec.argv[spec.argv.indexOf('-ss') + 1] === '1') return held(spec.signal)
          const diagnostic = '[Parsed_showinfo_2 @ 0x1] config in time_base: 1/1, frame_rate: 1/1\n'
            + selected.map((pts, index) => `[Parsed_showinfo_2 @ 0x1] n:   ${index} pts: ${String(pts).padStart(8, ' ')} pts_time:${pts}.000000`).join('\n')
          return finished(Buffer.concat(selected.map(() => JPEG)), diagnostic)
        }
        case 'ffprobe': {
          assert.ok(file in SOURCE, `Unexpected probe source ${file}`)
          const duration = SOURCE[file]
          const interval = spec.argv.includes('-read_intervals') ? spec.argv[spec.argv.indexOf('-read_intervals') + 1] : undefined
          if (interval === undefined) {
            return finished(Buffer.from(JSON.stringify({ format: { duration: String(duration), start_time: '0' },
              streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 640, height: 360, start_time: '0', duration: String(duration) }] })))
          }
          const [from, to] = interval.split('%').map(Number)
          const frames = []
          for (let seconds = Math.floor(from); seconds < to && seconds <= duration; seconds += 1) {
            frames.push({ best_effort_timestamp: seconds, best_effort_timestamp_time: `${seconds}.000000`,
              duration_time: '1.000000', pkt_duration_time: '1.000000' })
          }
          return finished(Buffer.from(JSON.stringify({ format: { start_time: '0' }, streams: [{ start_time: '0', time_base: '1/1' }],
            frames })))
        }
        default: throw new Error(`Unexpected external command: ${spec.argv[0]}`)
      }
    }
  }
  ctx.plugin(PrepMedia)
  ctx.on('tools/pre-execute', (exec, next) => {
    assert.equal(exec.name, 'video_ocr', 'This prepared-OCR regression calls no ASR or cloud tool')
    return next()
  })
  let call = 0, beforeCached = 0
  ctx.on('llm/stream', async function* (options, next) {
    call += 1
    if (call === 2) beforeCached = commands.length
    if (call === 3) {
      // The cached call probes its own metadata but decodes and recognizes nothing.
      const added = commands.slice(beforeCached)
      assert.ok(added.every(argv => argv[0] === 'ffprobe' && !argv.includes('mjpeg')), JSON.stringify(added))
    }
    if (call === 4) {
      const results = options.messages.flatMap(message => message.content)
        .filter(block => block.type === 'text' && block.text.startsWith('{"path":'))
      assert.equal(results.length, 3, 'Every video_ocr result reached the next model request')
      const cwd = ctx.agents.get(options.sessionId).session.header.cwd
      const prepared = JSON.parse(results[0].text)
      const cached = JSON.parse(results[1].text)
      const waiting = JSON.parse(results[2].text)
      // The source prepared by its own call reaches the model as ordinary evidence.
      assert.equal(prepared.scan_status, 'complete')
      assert.equal(prepared.text_source, 'ocr')
      assert.equal(prepared.language_used, 'zh-Hans-CN')
      assert.deepEqual(prepared.preview_segments.map(segment => segment.text.replace(/ [0-9a-f]{2}$/u, '')), TEXT)
      const raw = JSON.parse(await readFile(join(cwd, 'qa/prepared.json'), 'utf8'))
      assert.equal(raw.scan_status, 'complete')
      assert.deepEqual(raw.frames.map(frame => frame.lines.map(line => line.text.replace(/ [0-9a-f]{2}$/u, ''))), [TEXT, TEXT])
      assert.match(await readFile(join(cwd, 'qa/prepared.txt'), 'utf8'), /门已经打开/u)
      // The second call returns the same evidence from stored recognitions.
      assert.equal(cached.scan_status, 'complete')
      assert.equal(cached.raw_json_path, 'qa/cached.json')
      assert.deepEqual(cached.preview_segments.map(segment => segment.text.replace(/ [0-9a-f]{2}$/u, '')), TEXT)
      // The unfinished source answers plainly instead of failing, without writing evidence.
      assert.equal(waiting.scan_status, 'preparing')
      assert.equal(waiting.preparation.state, 'running')
      assert.deepEqual(waiting.preparation.ready_ranges, [{ start_seconds: 0, end_seconds: 1 }])
      assert.ok(waiting.preparation.estimated_wait_seconds >= 5)
      assert.ok(!JSON.stringify(waiting).includes('raw_json_path'))
      assert.ok(waiting.notice.length > 0)
      for (const name of ['prepared', 'cached', 'waiting']) {
        assert.ok(!JSON.stringify({ prepared, cached, waiting, raw }).includes(jsonEscape(cwd)),
          'The store directory is outside the model-visible text')
        void name
      }
      let missing = false
      try { await readFile(join(cwd, 'qa/waiting.json'), 'utf8') } catch (error) { missing = error.code === 'ENOENT' }
      assert.ok(missing, 'A preparing answer writes no evidence file')
    }
    yield* next()
  })
}

/** JSON spelling of one host path as it would appear inside a quoted JSON string. */
function jsonEscape(path) {
  return JSON.stringify(path).slice(1, -1)
}
