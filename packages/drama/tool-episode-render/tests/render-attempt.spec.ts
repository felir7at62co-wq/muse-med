/** Failed-attempt cleanup owns only fresh scratch files and requires finished command outcomes. */
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { failedAttemptMedia } from '../src/render-attempt.ts'
import type { MediaCommandOutcome, ProcessChannel } from '../src/types.ts'

const roots: string[] = []
const failure = vi.hoisted(() => ({ remove: '', beforeReceipt: undefined as (() => Promise<void>) | undefined }))
vi.mock('node:fs/promises', async (load) => {
  const original = await load<typeof import('node:fs/promises')>()
  return { ...original, rm: async (...args: Parameters<typeof original.rm>) => {
    if (String(args[0]) === failure.remove) throw Object.assign(Error('scratch file busy'), { code: 'EBUSY' })
    await original.rm(...args)
  }, stat: async (...args: Parameters<typeof original.stat>) => {
    if (String(args[0]).endsWith('.source-record.json') && failure.beforeReceipt !== undefined) {
      const mutate = failure.beforeReceipt
      failure.beforeReceipt = undefined
      await mutate()
    }
    return await original.stat(...args)
  } }
})
afterEach(async () => {
  failure.remove = ''
  failure.beforeReceipt = undefined
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(channel: ProcessChannel = { run: async () => ({ code: 1, stdout: '', stderr: 'failed after exit' }) }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-failed-render-')))
  roots.push(root)
  const directory = await mkdtemp(join(root, 'resume-'))
  const media = join(directory, 'shot_001.mp4')
  await writeFile(media, 'partial private video')
  const guard = await failedAttemptMedia(directory, channel)
  guard.track(media)
  return { root, directory, media, guard }
}

it('releases only registered private media after finished commands, retaining checkpoint links and evidence', async () => {
  const h = await fixture()
  const checkpoint = join(h.root, 'resume-shot_001.mp4')
  await link(h.media, checkpoint)
  for (const suffix of ['.restore-checkpoint', '.checkpoint']) {
    await link(h.media, h.media + suffix)
    h.guard.track(h.media + suffix)
  }
  const checkpointIdentity = checkpoint + '.identity'
  await writeFile(checkpointIdentity, 'verified checkpoint identity')
  const evidence = join(h.directory, 'report.json'), subtitle = join(h.directory, '02.srt')
  const declared = join(h.directory, 'declared.mp4'), nonFile = join(h.directory, 'directory.mp4')
  await writeFile(evidence, 'retained evidence')
  await writeFile(subtitle, 'retained subtitle')
  await writeFile(declared, 'declared media')
  await writeFile(declared + '.source-record.json', 'recorded output')
  await mkdir(nonFile)
  h.guard.track(declared)
  h.guard.track(nonFile)
  h.guard.track(join(h.directory, 'not-created.mp4'))
  const original = Object.assign(Error('render failed'), { code: 'RENDER_CLOCK' })
  const execute = async () => {
    await using guard = h.guard
    expect((await guard.channel.run('ffmpeg', [])).code).toBe(1)
    throw original
  }
  await expect(execute()).rejects.toBe(original)
  await expect(readFile(h.media)).rejects.toMatchObject({ code: 'ENOENT' })
  for (const suffix of ['.restore-checkpoint', '.checkpoint']) await expect(readFile(h.media + suffix)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(checkpoint, 'utf8')).toBe('partial private video')
  expect((await lstat(checkpoint)).nlink).toBe(1)
  expect(await readFile(checkpointIdentity, 'utf8')).toBe('verified checkpoint identity')
  expect(await readFile(evidence, 'utf8')).toBe('retained evidence')
  expect(await readFile(subtitle, 'utf8')).toBe('retained subtitle')
  expect(await readFile(declared, 'utf8')).toBe('declared media')
  expect((await lstat(nonFile)).isDirectory()).toBe(true)
})

it('retains successful-attempt media and refuses registration outside its private directory', async () => {
  const h = await fixture(), outside = join(h.root, 'existing.mp4')
  await writeFile(outside, 'existing output')
  expect(() => { h.guard.track(outside) }).toThrow('this attempt directory')
  h.guard.complete()
  await h.guard[Symbol.asyncDispose]()
  expect(await readFile(h.media, 'utf8')).toBe('partial private video')
  expect(await readFile(outside, 'utf8')).toBe('existing output')
})

it.each([new Error('unknown process range'), 'arbitrary cancellation reason'])('preserves private media and the original rejected value: %s', async (reason) => {
  const h = await fixture({ run: async () => { throw reason } })
  const execute = async () => {
    await using guard = h.guard
    await guard.channel.run('ffmpeg', [])
  }
  await expect(execute()).rejects.toBe(reason)
  expect(await readFile(h.media, 'utf8')).toBe('partial private video')
})

it('does not delete or wait on a command whose exit is still pending', async () => {
  const completion = Promise.withResolvers<MediaCommandOutcome>()
  const h = await fixture({ run: async () => await completion.promise })
  const running = h.guard.channel.run('ffmpeg', [])
  try {
    await h.guard[Symbol.asyncDispose]()
    expect(await readFile(h.media, 'utf8')).toBe('partial private video')
  } finally {
    completion.resolve({ code: 1, stdout: '', stderr: 'finished' })
    await running
  }
})

it.each(['replaced', 'junction', 'missing'] as const)('retains media when its directory owner is %s', async (kind) => {
  const h = await fixture(), original = join(h.root, 'original-attempt')
  await rename(h.directory, original)
  if (kind === 'replaced') await mkdir(h.directory)
  else if (kind === 'junction') await symlink(original, h.directory, process.platform === 'win32' ? 'junction' : 'dir')
  if (kind === 'replaced') await writeFile(h.media, 'another owner')
  await h.guard[Symbol.asyncDispose]()
  expect(await readFile(join(original, 'shot_001.mp4'), 'utf8')).toBe('partial private video')
  if (kind === 'replaced') expect(await readFile(h.media, 'utf8')).toBe('another owner')
})

it.each(['directory', 'file'] as const)('preserves a new owner replacing the %s during receipt inspection', async (kind) => {
  const h = await fixture()
  failure.beforeReceipt = async () => {
    if (kind === 'directory') {
      await rename(h.directory, join(h.root, 'previous-owner'))
      await mkdir(h.directory)
    } else await rename(h.media, h.media + '.previous-owner')
    await writeFile(h.media, 'new owner media')
  }
  await h.guard[Symbol.asyncDispose]()
  expect(await readFile(h.media, 'utf8')).toBe('new owner media')
})

it('keeps the original failure when scratch unlink fails and rejects an unavailable directory before ownership', async () => {
  const h = await fixture()
  failure.remove = h.media
  const original = 'original render failure'
  const execute = async () => {
    await using guard = h.guard
    await guard.channel.run('ffmpeg', [])
    throw original
  }
  await expect(execute()).rejects.toBe(original)
  expect(await readFile(h.media, 'utf8')).toBe('partial private video')
  await expect(failedAttemptMedia(join(h.root, 'absent'), h.guard.channel)).rejects.toMatchObject({ code: 'ENOENT' })
})
