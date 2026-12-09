/** `drama_prep` prepares one drama's original episodes in episode order, never more than its window ahead of the reader. */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, stat as readStat, symlink, writeFile } from 'node:fs/promises'
import * as Net from 'node:net'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { afterEach, expect, it, vi } from 'vitest'
import { DramaReadAhead, readAheadNote } from '../src/drama-prep.ts'
import { Config } from '../src/index.ts'
import { VideoPrep } from '../src/prep.ts'
import { PrepKey } from '../src/prep-key.ts'
import type { PrepState } from '../src/prep-scheduler.ts'
import * as Media from '../src/media.ts'
import { cleanupPrepFixtures, contentBridge, encodeClip, extractedSources, policy, setup, type PrepFixture } from './prep-fixture.ts'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: vi.fn(actual.platform) }
})

afterEach(cleanupPrepFixtures)

const REVIEW = { requireCompleteReview: true, prepPoolSize: 1, prepLookaheadEpisodes: 2 } as const
const outsideRoots: string[] = [], servers: Net.Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  await Promise.all(outsideRoots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

/** One second of a solid colour, so every episode has its own bytes and content key. */
async function episode(h: PrepFixture, file: string, colour: string): Promise<string> {
  return await encodeClip(h, ['-f', 'lavfi', '-i', `color=c=${colour}:size=32x32:rate=5:d=1`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], file)
}

/** A drama directory whose names sort differently as text and as episode numbers, beside a note and a nested episode. */
async function drama(h: PrepFixture, names: readonly string[]): Promise<string[]> {
  const colours = ['red', 'green', 'blue', 'yellow', 'cyan', 'magenta', 'white', 'gray']
  await mkdir(join(h.root, 'drama', 'extra'), { recursive: true })
  await writeFile(join(h.root, 'drama', 'notes.txt'), '分集说明')
  await episode(h, 'drama/extra/第9集.mp4', 'black')
  const paths: string[] = []
  for (const [index, name] of names.entries()) paths.push(await episode(h, `drama/${name}`, colours[index] as string))
  return paths
}

interface Item {
  episode: number
  name: string
  status: string
  reason?: string
  ahead?: number
  estimated_wait_seconds?: number
  ready_ranges?: { start_seconds: number; end_seconds: number }[]
}

type Status = {
  directory: string
  episode_count: number
  read_ahead_through: number
  paused_for_disk: boolean
  running: number
  queued: number
  note?: string
  episodes: Item[]
  skipped: { name: string; reason: string }[]
}

async function run(h: PrepFixture, directory = 'drama'): Promise<Status> {
  const result = await h.call('drama_prep', { directory })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  return result.value as Record<string, unknown> as Status
}

const status = (h: PrepFixture): Promise<Status> => run(h)

it('registers drama_prep only where complete review and preprocessing are both configured', async () => {
  const h = await setup()
  await h.load({ requireCompleteReview: true })
  expect(h.ctx.tools.get('drama_prep')).toBeUndefined()
  await h.load({ requireCompleteReview: true, prepDirectory: h.prepDirectory })
  expect(h.ctx.tools.get('drama_prep')).toBeDefined()
  await h.load({ sourceReviewCompanion: true, trustedEvidence: true, prepDirectory: h.prepDirectory })
  expect(h.ctx.tools.get('drama_prep')).toBeUndefined()
  expect(h.ctx.tools.get('video_ocr')).toBeDefined()
}, 30_000)

it('prepares episode 1 first, then later episodes in episode order, and moves the window with the episode being read', async () => {
  const h = await setup(REVIEW)
  const paths = await drama(h, ['第10集.mp4', '第2集.mp4', '第1集.mp4', '第3集.mp4', '第4集.MP4', '第5集.mp4'])
  const bridge = contentBridge()
  const requests = vi.spyOn(VideoPrep.prototype, 'request')
  const waitForPrepared = async (files: readonly string[]): Promise<void> => {
    const signal = AbortSignal.timeout(60_000)
    await Promise.all(files.map(async (file) => {
      const index = requests.mock.calls.findIndex(([, source]) => source.target.displayPath === file)
      const key = requests.mock.calls[index]?.[0]
      const prep: unknown = requests.mock.contexts[index]
      if (!(prep instanceof VideoPrep) || key === undefined) throw new Error(`Preparation was not queued for ${file}`)
      const ready = async () => prep.state(key)?.status === 'ready' ? true : undefined
      expect(await prep.await(key, ready, signal)).toEqual({ kind: 'cached', cached: true })
    }))
  }
  await h.load({ prepDirectory: h.prepDirectory })
  const first = await status(h)
  expect(first).toMatchObject({ directory: join(h.root, 'drama'), episode_count: 6, read_ahead_through: 3, paused_for_disk: false })
  expect(first.episodes.map(item => [item.episode, item.name])).toEqual([[1, '第1集.mp4'], [2, '第2集.mp4'], [3, '第3集.mp4'],
    [4, '第4集.MP4'], [5, '第5集.mp4'], [6, '第10集.mp4']])
  expect(first.episodes.slice(3).map(item => item.status)).toEqual(['waiting', 'waiting', 'waiting'])
  const initial = [paths[2]!, paths[1]!, paths[3]!]
  await waitForPrepared(initial)
  expect((await status(h)).episodes.slice(0, 3).map(item => item.status)).toEqual(['ready', 'ready', 'ready'])
  expect(extractedSources(bridge.commands)).toEqual(initial)
  const fourthProbe = Promise.withResolvers<undefined>()
  const statSource = h.ctx.fs.stat.bind(h.ctx.fs)
  let probingFourth = false
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
    if (!probingFourth && target.displayPath === paths[4]) {
      probingFourth = true
      await fourthProbe.promise
    }
    return statSource(target, signal)
  })
  const capacityCheck = vi.spyOn(VideoPrep.prototype, 'freeBytes')
  const registration = vi.spyOn(DramaReadAhead.prototype, 'register')
  let refresh: Promise<Status> | undefined
  try {
    const before = bridge.commands.length
    expect((await h.ocr({ file_path: 'drama/第3集.mp4' })).value).toMatchObject({ scan_status: 'complete' })
    // The already-prepared episode requires no decode. Pause the next probe while a status refresh registers the same drama.
    expect(extractedSources(bridge.commands.slice(before))).not.toContain(paths[3])
    await vi.waitFor(() => { expect(probingFourth).toBe(true) }, { timeout: 15_000 })
    const checksBeforeRefresh = capacityCheck.mock.calls.length
    refresh = status(h)
    await vi.waitFor(() => { expect(registration).toHaveBeenCalledOnce() }, { timeout: 15_000 })
    expect(capacityCheck).toHaveBeenCalledTimes(checksBeforeRefresh)
  } finally {
    fourthProbe.resolve(undefined)
    await refresh
  }
  await waitForPrepared([paths[4]!, paths[5]!])
  const moved = await status(h)
  expect(moved.read_ahead_through).toBe(5)
  expect(moved.episodes.map(item => item.status)).toEqual(['ready', 'ready', 'ready', 'ready', 'ready', 'waiting'])
  expect(extractedSources(bridge.commands)).toEqual([paths[2], paths[1], paths[3], paths[4], paths[5]])
  expect((await h.ocr({ file_path: 'drama/第2集.mp4' })).value).toMatchObject({ scan_status: 'complete' })
  expect((await status(h)).read_ahead_through).toBe(5)
}, 120_000)

it.each([false, true])('keeps concurrent read-ahead requests in episode order when cancellation is %s', async (cancel) => {
  const h = await setup()
  const config = Config({ prepLookaheadEpisodes: 1 })
  const prep = new VideoPrep(h.ctx, config, h.prepDirectory, 'test')
  const readAhead = new DramaReadAhead(h.ctx, config, prep)
  const directory = await h.ctx.fs.resolve(h.root)
  const names = ['第1集.mp4', '第2集.mp4']
  const files = await Promise.all(names.map(async (name) => {
    const path = join(h.root, name)
    await writeFile(path, 'fixture')
    return { name, target: await h.ctx.fs.resolve(path) }
  }))
  const info = await h.ctx.fs.stat(files[0]!.target)
  vi.spyOn(h.ctx.fs, 'stat').mockResolvedValue(info)
  vi.spyOn(prep, 'freeBytes').mockResolvedValue(Number.MAX_SAFE_INTEGER)
  vi.spyOn(prep, 'hasRoom').mockResolvedValue(true)
  vi.spyOn(prep, 'key').mockImplementation(async source => PrepKey(source.target.displayPath === files[0]!.target.displayPath
    ? 'a'.repeat(64) : 'b'.repeat(64)))
  const queued: string[] = []
  const states = new Map<PrepKey, PrepState>()
  vi.spyOn(prep, 'request').mockImplementation((key, source, priority) => {
    queued.push(source.target.displayPath)
    states.set(key, { key, label: source.target.displayPath, priority, status: 'queued' })
  })
  vi.spyOn(prep, 'state').mockImplementation(key => states.get(key))
  vi.spyOn(prep, 'progress').mockResolvedValue({ state: 'queued', ready_ranges: [], estimated_wait_seconds: 1 })
  const started = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const metadata = { duration_seconds: 1, width: 32, height: 32, video_codec: 'h264', has_audio: false }
  vi.spyOn(Media, 'probeVideo').mockResolvedValue(metadata).mockImplementationOnce(async (_ctx, _tool, _path, _policy, signal) => {
    started.resolve(undefined)
    await release.promise
    signal.throwIfAborted()
    return metadata
  })
  const original = new AbortController(), failure = new Error('original caller cancelled')
  const first = readAhead.register(directory, files, [], policy(h.root), original.signal)
  const firstOutcome = first.catch((error: unknown) => error)
  await started.promise
  const following = readAhead.register(directory, files, [], policy(h.root), new AbortController().signal)
  try {
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(queued).toEqual([])
  } finally {
    if (cancel) original.abort(failure)
    release.resolve(undefined)
    await Promise.allSettled([first, following])
    await readAhead.dispose()
  }
  if (cancel) expect(await firstOutcome).toBe(failure)
  else expect(await firstOutcome).toHaveProperty('read_ahead_through', 2)
  await expect(following).resolves.toMatchObject({ read_ahead_through: 2, queued: 2, running: 0 })
  await expect(following).resolves.toHaveProperty('note', expect.stringContaining('有 2 集在排队'))
  expect(queued).toEqual(files.map(file => file.target.displayPath))
})

it('retries the first episode when a tool call is cancelled before it is admitted', async () => {
  const h = await setup(REVIEW)
  const [first] = await drama(h, ['第1集.mp4'])
  const bridge = contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  const held = Promise.withResolvers<undefined>()
  const statSource = h.ctx.fs.stat.bind(h.ctx.fs)
  let inspecting = false
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
    if (!inspecting && target.displayPath === first) {
      inspecting = true
      await held.promise
    }
    return statSource(target, signal)
  })
  const cancelled = new AbortController()
  const initial = h.call('drama_prep', { directory: 'drama' }, cancelled.signal)
  try {
    await vi.waitFor(() => { expect(inspecting).toBe(true) }, { timeout: 15_000 })
  } finally {
    cancelled.abort(new Error('stop the first read-ahead attempt'))
    held.resolve(undefined)
  }
  expect((await initial).isError).toBe(true)
  await vi.waitFor(async () => {
    expect((await status(h)).episodes[0]).toMatchObject({ status: 'ready' })
  }, { timeout: 30_000 })
  expect(extractedSources(bridge.commands)).toEqual([first])
}, 60_000)

it('counts the episodes running and queued, and says how far ahead each queued episode waits', async () => {
  const h = await setup(REVIEW)
  await drama(h, ['第1集.mp4', '第2集.mp4', '第3集.mp4'])
  const bridge = contentBridge()
  const inner = bridge.run.getMockImplementation() as typeof Media.runMedia
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  // The recognition of the first episode is held, so one episode runs and the other two wait behind it in order.
  bridge.run.mockImplementation(async (...args) => {
    if (args[1].some(value => value.endsWith('ocr_bridge.ps1'))) await held
    return await inner(...args)
  })
  await h.load({ prepDirectory: h.prepDirectory })
  try {
    let waiting: Status | undefined
    await vi.waitFor(async () => {
      waiting = await status(h)
      expect(waiting.running).toBe(1)
    }, { timeout: 30_000 })
    expect(waiting).toMatchObject({ running: 1, queued: 2 })
    expect(waiting?.note).toBeUndefined()
    const [first, second, third] = waiting?.episodes ?? []
    expect(first).toMatchObject({ status: 'running' })
    expect(first?.ahead).toBeUndefined()
    expect(typeof first?.estimated_wait_seconds).toBe('number')
    expect([second?.status, second?.ahead, third?.status, third?.ahead]).toEqual(['queued', 0, 'queued', 1])
    expect(typeof second?.estimated_wait_seconds).toBe('number')
  } finally {
    release()
  }
  await vi.waitFor(async () => {
    const done = await status(h)
    expect(done).toMatchObject({ running: 0, queued: 0 })
    expect(done.episodes.map(item => item.status)).toEqual(['ready', 'ready', 'ready'])
    expect(done.episodes.every(item => item.ahead === undefined && item.estimated_wait_seconds === undefined)).toBe(true)
  }, { timeout: 30_000 })
}, 120_000)

it('says nothing about waiting episodes unless some wait while none runs and the read-ahead is not paused', () => {
  expect(readAheadNote(0, 0, false)).toBeUndefined()
  expect(readAheadNote(1, 2, false)).toBeUndefined()
  expect(readAheadNote(0, 2, true)).toBeUndefined()
  expect(readAheadNote(0, 2, false)).toMatch(/^有 2 集在排队，但现在没有任何一集在处理.*video_ocr 当场识别。$/u)
})

it('reports the read-ahead note when another drama holds the shared worker', async () => {
  const h = await setup(REVIEW)
  await drama(h, ['第1集.mp4'])
  await mkdir(join(h.root, 'waiting'))
  await episode(h, 'waiting/第1集.mp4', 'blue')
  const bridge = contentBridge()
  const runMedia = bridge.run.getMockImplementation()!
  const started = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  bridge.run.mockImplementation(async (...args) => {
    if (args[1].some(value => value.endsWith('ocr_bridge.ps1'))) {
      started.resolve(undefined)
      await release.promise
    }
    return await runMedia(...args)
  })
  await h.load({ prepDirectory: h.prepDirectory })
  try {
    await status(h)
    await started.promise
    const waiting = await run(h, 'waiting')
    expect(waiting).toMatchObject({ running: 0, queued: 1, episodes: [{ status: 'queued', ahead: 0 }] })
    expect(waiting.note).toMatch(/^有 1 集在排队.*video_ocr 当场识别。$/u)
  } finally { release.resolve(undefined) }
}, 30_000)

it('keeps an unchanged directory\'s registration and lists a changed directory again', async () => {
  const h = await setup(REVIEW)
  await drama(h, ['第1集.mp4', '第2集.mp4'])
  const bridge = contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  await vi.waitFor(async () => {
    expect((await status(h)).episodes.map(item => item.status)).toEqual(['ready', 'ready'])
  }, { timeout: 30_000 })
  const extracted = bridge.media()
  await episode(h, 'drama/第3集.mp4', 'navy')
  const changed = await status(h)
  expect(changed).toMatchObject({ episode_count: 3, read_ahead_through: 3 })
  await vi.waitFor(async () => {
    expect((await status(h)).episodes.map(item => item.status)).toEqual(['ready', 'ready', 'ready'])
  }, { timeout: 30_000 })
  expect(bridge.media()).toBe(extracted + 2)
}, 60_000)

it('prepares a directory anywhere the Session can read, while refusing a file, a missing path and a directory without episodes', async () => {
  const h = await setup(REVIEW)
  await mkdir(join(h.root, 'empty', 'nested'), { recursive: true })
  await writeFile(join(h.root, 'empty', 'readme.md'), '无视频')
  await episode(h, 'empty/nested/第1集.mp4', 'red')
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'dsh-outside-drama-')))
  outsideRoots.push(outside)
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg')
  const encode = { timeoutMs: 30_000, maxBytes: 1024, graceMs: 1000 }
  await Media.runMedia(h.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:size=32x32:rate=5:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(outside, '第1集.mp4')], policy(outside), undefined, encode)
  contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  expect(await run(h, outside)).toMatchObject({ directory: outside, episode_count: 1 })
  for (const [directory, message] of [['empty/readme.md', '需要一个已存在的原片目录'],
    ['missing', '需要一个已存在的原片目录'], ['empty', '没有找到视频文件；只列这一层，不进子目录']] as const) {
    const result = await h.call('drama_prep', { directory })
    expect(result.isError, directory).toBe(true)
    expect(JSON.stringify(result.content), directory).toContain(message)
  }
}, 30_000)

it('answers a call that names no Session with the same status', async () => {
  const h = await setup(REVIEW)
  await drama(h, ['第1集.mp4'])
  await h.load({ prepDirectory: h.prepDirectory })
  const tool = h.ctx.tools.get('drama_prep')!
  const call = { name: 'drama_prep', callId: ToolCallId('agentless'), arguments: { directory: 'drama' },
    signal: new AbortController().signal }
  // Calling the registered definition's execute directly is the agentless path: no Session to name.
  const answer = await tool.execute(call.arguments, call as never)
  expect(answer).toMatchObject({ directory: join(h.root, 'drama'), episode_count: 1 })
  expect(tool.output.render(call.arguments, answer as never)).toEqual([{ type: 'text', text: JSON.stringify(answer) }])
  expect(tool.presentCall?.(call.arguments)).toMatchObject({ card: 'generic', title: 'drama_prep', kind: 'read',
    locations: [{ path: 'drama' }] })
}, 30_000)

it('admits a listed file whose size the listing did not report', async () => {
  const h = await setup(REVIEW)
  const [first = ''] = await drama(h, ['第1集.mp4'])
  const listed = h.ctx.fs.listDir.bind(h.ctx.fs), resolved = await h.ctx.fs.resolve(first, { signal: new AbortController().signal })
  vi.spyOn(h.ctx.fs, 'listDir').mockImplementation(async (target, signal) => {
    const entries = await listed(target, signal)
    return entries.some(entry => entry.name === '第1集.mp4')
      ? entries.map(entry => entry.name === '第1集.mp4' ? { name: entry.name, type: entry.type, target: entry.target } : entry)
      : entries
  })
  contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  const seen = await run(h)
  expect(seen).toMatchObject({ episode_count: 1, skipped: [] })
  expect(seen.episodes[0]?.name).toBe('第1集.mp4')
  expect(resolved.targetKey).toBeDefined()
}, 60_000)

it('skips a listed file that another process deleted before its link check', async () => {
  const h = await setup(REVIEW)
  const [first = ''] = await drama(h, ['第1集.mp4', '第2集.mp4'])
  const listed = h.ctx.fs.listDir.bind(h.ctx.fs), lstat = h.ctx.fs.lstat.bind(h.ctx.fs)
  let vanished = false
  vi.spyOn(h.ctx.fs, 'listDir').mockImplementation(async (target, signal) => [...await listed(target, signal),
    { name: '第2集.mp4', type: 'file', target: await h.ctx.fs.resolve(first), size: 1 },
    { name: '第3集.mp4', type: 'file', target: await h.ctx.fs.resolve(first) }])
  vi.spyOn(h.ctx.fs, 'lstat').mockImplementation(async (path, options, signal) => {
    if (path.endsWith('第3集.mp4')) { vanished = true; return undefined }
    return await lstat(path, options, signal)
  })
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await run(h)).skipped).toContainEqual({ name: '第3集.mp4', reason: '不是普通文件' })
  expect(vanished).toBe(true)
}, 30_000)

it('refreshes skipped episodes when a listed name or its file type changes', async () => {
  const h = await setup(REVIEW)
  const directory = join(h.root, 'drama')
  await mkdir(join(directory, '第1集.mp4'), { recursive: true })
  await mkdir(join(directory, '第2集.mp4'), { recursive: true })
  const list = h.ctx.fs.listDir.bind(h.ctx.fs)
  const lstat = h.ctx.fs.lstat.bind(h.ctx.fs)
  let name = '第1集.mp4'
  let becameLink = false
  vi.spyOn(h.ctx.fs, 'listDir').mockImplementation(async (target, signal) => (await list(target, signal))
    .filter(entry => entry.name === name)
    .map(entry => ({ ...entry, type: becameLink ? 'file' : entry.type })))
  vi.spyOn(h.ctx.fs, 'lstat').mockImplementation(async (path, options, signal) => {
    const info = await lstat(path, options, signal)
    return becameLink && path === join(directory, name) && info ? { ...info, type: 'symlink' } : info
  })
  await h.load({ prepDirectory: h.prepDirectory })

  const skipped = async () => (await run(h)).skipped
  expect(await skipped()).toEqual([{ name, reason: '不是普通文件' }])
  expect(await skipped()).toEqual([{ name, reason: '不是普通文件' }])
  becameLink = true
  expect(await skipped()).toEqual([{ name, reason: '是软链接，不是普通文件' }])
  name = '第2集.mp4'
  expect(await skipped()).toEqual([{ name, reason: '是软链接，不是普通文件' }])
})

it('skips a FIFO under a video name even when no size is reported for it', async () => {
  if (process.platform === 'win32') return
  const h = await setup(REVIEW)
  await drama(h, ['第1集.mp4'])
  const pipe = join(h.root, 'drama', '第2集.mp4'), listDir = h.ctx.fs.listDir.bind(h.ctx.fs)
  execFileSync('mkfifo', [pipe])
  vi.spyOn(h.ctx.fs, 'listDir').mockImplementation(async (target, signal) => [...await listDir(target, signal),
    { name: '第2集.mp4', type: 'other', target: await h.ctx.fs.resolve(pipe) }])
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await run(h)).skipped).toContainEqual({ name: '第2集.mp4', reason: '不是普通文件' })
}, 30_000)

it('prepares only regular files: a linked episode, a FIFO, a device and a socket are skipped with their reason', async () => {
  if (process.platform === 'win32') return
  const h = await setup(REVIEW)
  const [first = ''] = await drama(h, ['第1集.mp4', '第2集.mp4'])
  await symlink(first, join(h.root, 'drama', '第3集.mp4'))
  execFileSync('mkfifo', [join(h.root, 'drama', '第4集.mp4')])
  await symlink('/dev/zero', join(h.root, 'drama', '第5集.mp4'))
  const server = createServer(), socket = join(h.root, 'drama', '第6集.mp4')
  await new Promise<void>((resolve) => { server.listen(socket, resolve) })
  servers.push(server)
  await h.load({ prepDirectory: h.prepDirectory })
  const seen = await run(h)
  expect(seen.episode_count).toBe(2)
  expect(seen.episodes.map(item => item.name)).toEqual(['第1集.mp4', '第2集.mp4'])
  expect(seen.skipped.map(item => item.name)).toEqual(['第3集.mp4', '第4集.mp4', '第5集.mp4', '第6集.mp4'])
  expect(seen.skipped.every(item => item.reason === '是软链接，不是普通文件' || item.reason === '不是普通文件')).toBe(true)
  expect(seen.skipped.find(item => item.name === '第3集.mp4')?.reason).toBe('是软链接，不是普通文件')
}, 60_000)

it('skips a FIFO under a video name without decoding it or starting a recognizer for it', async () => {
  if (process.platform === 'win32') return
  const h = await setup(REVIEW)
  await drama(h, ['第1集.mp4', '第2集.mp4'])
  execFileSync('mkfifo', [join(h.root, 'drama', '第3集.mp4')])
  const bridge = contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  const seen = await run(h)
  expect(seen.skipped).toEqual([{ name: '第3集.mp4', reason: '不是普通文件' }])
  await vi.waitFor(async () => {
    expect((await run(h)).episodes.map(item => item.status)).toEqual(['ready', 'ready'])
  }, { timeout: 30_000 })
  expect(extractedSources(bridge.commands).some(path => path.endsWith('第3集.mp4'))).toBe(false)
}, 60_000)

it('skips a path replaced after the listing, so no probe ever reads the pipe', async () => {
  if (process.platform === 'win32') return
  const h = await setup(REVIEW)
  const [first = ''] = await drama(h, ['第1集.mp4', '第2集.mp4'])
  const pipe = join(h.root, 'drama', '第3集.mp4')
  execFileSync('mkfifo', [pipe])
  // The listing already ran: it reported the path as a regular file, and the admission re-check now sees the pipe.
  const listDir = h.ctx.fs.listDir.bind(h.ctx.fs), resolved = await h.ctx.fs.resolve(first, { signal: new AbortController().signal })
  vi.spyOn(h.ctx.fs, 'listDir').mockImplementation(async (target, signal) => {
    const entries = [...await listDir(target, signal)]
    // No size: the listing did not report one, and the admission still counts the file as an episode.
    if (!entries.some(entry => entry.name === '第3集.mp4')) entries.push({ name: '第3集.mp4', type: 'file', target: resolved })
    return entries
  })
  const bridge = contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await run(h)).skipped).toContainEqual({ name: '第3集.mp4', reason: '不是普通文件' })
  await vi.waitFor(async () => {
    expect((await run(h)).episodes.map(item => item.status)).toEqual(['ready', 'ready'])
  }, { timeout: 30_000 })
  expect(extractedSources(bridge.commands).some(path => path.endsWith('第3集.mp4'))).toBe(false)
}, 60_000)

it('skips an episode over the per-file limit or past the directory total, and reports a directory with no usable file', async () => {
  const h = await setup({ ...REVIEW, prepDramaTotalBytes: 1 })
  await drama(h, ['第1集.mp4', '第2集.mp4'])
  await h.load({ prepDirectory: h.prepDirectory })
  const refused = await run(h)
  expect(refused).toMatchObject({ episode_count: 0, read_ahead_through: 0 })
  expect(refused.skipped).toEqual([{ name: '第1集.mp4', reason: '超过整个目录的上限 prepDramaTotalBytes' },
    { name: '第2集.mp4', reason: '超过整个目录的上限 prepDramaTotalBytes' }])
  const measured = await setup(REVIEW)
  const [first = ''] = await drama(measured, ['第1集.mp4', '第2集.mp4'])
  const size = (await readStat(first)).size
  await measured.load({ prepDirectory: measured.prepDirectory, prepDramaMaxBytes: size - 1 })
  const perFile = await run(measured)
  expect(perFile).toMatchObject({ episode_count: 0 })
  expect(perFile.skipped.map(item => [item.name, item.reason])).toEqual([['第1集.mp4', `超过单集上限 prepDramaMaxBytes（${size - 1} 字节）`],
    ['第2集.mp4', `超过单集上限 prepDramaMaxBytes（${size - 1} 字节）`]])
  await measured.load({ prepDirectory: measured.prepDirectory, prepDramaTotalBytes: size + 1 })
  expect(await run(measured)).toMatchObject({ episode_count: 1 })
}, 60_000)


it('pauses read-ahead below the free-space floor while a reader still gets its episode prepared', async () => {
  const h = await setup({ ...REVIEW, prepMinFreeBytes: Number.MAX_SAFE_INTEGER })
  await drama(h, ['第1集.mp4', '第2集.mp4'])
  const bridge = contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  expect(await status(h)).toMatchObject({ read_ahead_through: 0, paused_for_disk: true,
    episodes: [{ episode: 1, status: 'waiting' }, { episode: 2, status: 'waiting' }] })
  expect(bridge.media()).toBe(0)
  expect((await h.ocr({ file_path: 'drama/第2集.mp4' })).value).toMatchObject({ scan_status: 'complete' })
  expect(await status(h)).toMatchObject({ read_ahead_through: 0, paused_for_disk: true })
}, 60_000)

it('names the episodes that cannot be prepared and goes on with the others', async () => {
  const h = await setup(REVIEW)
  await drama(h, ['第1集.mp4', '第3集.mp4'])
  await writeFile(join(h.root, 'drama', '第2集.mp4'), 'not a video')
  contentBridge({ fail: 'ocr_engine_unavailable' })
  const stat = h.ctx.fs.stat.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
    // A provider may reject with a value that is not an Error; its text still becomes the reason.
    if (target.displayPath.endsWith('第3集.mp4')) throw 'provider offline'
    return await stat(target, signal)
  })
  await h.load({ prepDirectory: h.prepDirectory })
  await vi.waitFor(async () => {
    const [first, second, third] = (await status(h)).episodes
    expect(first).toMatchObject({ status: 'failed', reason: 'the local OCR bridge failed: ocr_engine_unavailable' })
    expect(second?.status).toBe('failed')
    expect(third).toMatchObject({ status: 'failed', reason: 'provider offline' })
  }, { timeout: 30_000 })
}, 60_000)

it('probes each episode within its own command deadline', async () => {
  const h = await setup({ ...REVIEW, commandTimeoutMs: 2000 })
  await drama(h, ['第1集.mp4'])
  contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  const probe = h.ctx.subprocess.spawn.bind(h.ctx.subprocess)
  const started = Promise.withResolvers<AbortSignal>()
  const terminate = vi.fn(), waitForExit = vi.fn(async () => true)
  vi.spyOn(h.ctx.subprocess, 'spawn').mockImplementation((spec) => {
    if (!spec.argv.includes('-show_entries')) return probe(spec)
    const signal = spec.signal
    if (signal === undefined) throw new Error('Expected a probe deadline signal')
    const exited = Promise.withResolvers<Awaited<SubprocessHandle['done']>>()
    signal.addEventListener('abort', () => {
      const reason: unknown = signal.reason
      exited.reject(reason instanceof Error ? reason : new Error('Probe aborted'))
    }, { once: true })
    const stdout = Readable.from((async function* () { await exited.promise })())
    started.resolve(signal)
    return { done: exited.promise, stdout, stdin: undefined, stderr: undefined, control: undefined, collected: {}, terminate, waitForExit }
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const pending = run(h)
    const signal = await started.promise
    await vi.advanceTimersByTimeAsync(1999)
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal.aborted).toBe(true)
    expect((await pending).episodes[0]).toMatchObject({ status: 'failed', reason: 'Video inspection command timed out' })
    expect(terminate).toHaveBeenCalledOnce()
    expect(waitForExit).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
}, 30_000)

it('names an episode that is not a regular file or exceeds the deployment limits, and goes on with the others', async () => {
  const h = await setup({ ...REVIEW, prepLookaheadEpisodes: 3, maxDurationSeconds: 3 })
  await drama(h, ['第1集.mp4', '第2集.mp4', '第3集.mp4', '第4集.mp4'])
  await encodeClip(h, ['-f', 'lavfi', '-i', 'color=c=purple:size=32x32:rate=5:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'drama/第2集.mp4')
  const stat = h.ctx.fs.stat.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
    const info = await stat(target, signal)
    return info?.type === 'file' && target.displayPath.endsWith('第3集.mp4') ? { ...info, size: Number.MAX_SAFE_INTEGER } : info
  })
  contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  await vi.waitFor(async () => {
    expect((await status(h)).episodes.map(item => [item.status, item.reason])).toEqual([
      ['ready', undefined],
      ['failed', 'the episode exceeds the deployment duration or image area limits'],
      ['failed', 'the episode is not a regular file within maxSourceBytes'],
      ['ready', undefined],
    ])
  }, { timeout: 30_000 })
}, 60_000)

it('reports an episode whose preparation stopped at the store capacity, with the reason kept in plain words', async () => {
  const h = await setup({ ...REVIEW, prepMaxBytes: 1 })
  await drama(h, ['第1集.mp4'])
  contentBridge()
  await h.load({ prepDirectory: h.prepDirectory })
  await vi.waitFor(async () => {
    expect((await status(h)).episodes[0]).toMatchObject({ status: 'paused',
      reason: '预处理缓存已达到 prepMaxBytes 上限：已存的字幕识别保留，不删除；其余部分在 video_ocr 调用时当场识别。' })
  }, { timeout: 30_000 })
}, 60_000)

it('logs a read-ahead step that fails, and stops extending the window when the plugin is removed', async () => {
  const h = await setup({ ...REVIEW, prepLookaheadEpisodes: 1 })
  await drama(h, ['第1集.mp4', '第2集.mp4', '第3集.mp4', '第4集.mp4'])
  const bridge = contentBridge()
  const plugin = await h.load({ prepDirectory: h.prepDirectory })
  await vi.waitFor(async () => {
    expect((await status(h)).episodes.slice(0, 2).map(item => item.status)).toEqual(['ready', 'ready'])
  }, { timeout: 30_000 })
  const warn = vi.spyOn(h.ctx.logger, 'warn')
  const free = vi.spyOn(VideoPrep.prototype, 'freeBytes').mockRejectedValueOnce(new Error('disk detached'))
  expect((await h.ocr({ file_path: 'drama/第2集.mp4' })).value).toMatchObject({ scan_status: 'complete' })
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('video preprocessing read-ahead failed: Error: disk detached') })
  const held = Promise.withResolvers<number>()
  free.mockReturnValueOnce(held.promise)
  expect((await h.ocr({ file_path: 'drama/第3集.mp4' })).value).toMatchObject({ scan_status: 'complete' })
  await vi.waitFor(() => { expect(free).toHaveBeenCalledTimes(2) })
  const extracted = bridge.media()
  const removed = plugin.dispose()
  held.resolve(Number.MAX_SAFE_INTEGER)
  await removed
  expect(bridge.media()).toBe(extracted)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(h.ctx.tools.get('drama_prep')).toBeUndefined()
}, 60_000)
