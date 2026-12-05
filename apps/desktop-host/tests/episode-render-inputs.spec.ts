/** Real local file capture and exclusive staging retain measured bytes and ownership. */
import { createHash } from 'node:crypto'
import type { BigIntStats, Stats } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { captureEpisodeDirectory, inspectEpisodeFile, stageEpisodeFile } from '../src/episode-render-inputs.ts'

vi.mock('node:fs/promises', { spy: true })

const signal = () => new AbortController().signal
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

/** Retain real metadata and methods, with an exact identity and an optional synthetic byte count. */
function withInode<T extends Stats | BigIntStats>(info: T, inode: bigint, bytes?: bigint): T {
  return new Proxy(info, {
    get(target, key, receiver) {
      if (key === 'ino') return typeof target.ino === 'bigint' ? inode : Number(inode)
      if (key === 'size' && bytes !== undefined) return typeof target.size === 'bigint' ? bytes : Number(bytes)
      return Reflect.get(target, key, receiver)
    },
  })
}

/** Exercise real capture IO for one private path; no byte override keeps the actual measured size. */
async function withCapturedInodes<T>(path: string, opened: bigint, current: bigint,
  action: () => Promise<T>, openedBytes?: bigint): Promise<T> {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const lstatMock = vi.mocked(lstat), openMock = vi.mocked(open)
  const previousLstat = lstatMock.getMockImplementation(), previousOpen = openMock.getMockImplementation()
  const restores: (() => void)[] = []
  let pathReads = 0
  const restore = () => {
    for (const undo of restores.splice(0).reverse()) undo()
    if (previousLstat === undefined) lstatMock.mockReset()
    else lstatMock.mockImplementation(previousLstat)
    if (previousOpen === undefined) openMock.mockReset()
    else openMock.mockImplementation(previousOpen)
  }
  onTestFinished(restore)
  try {
    lstatMock.mockImplementation(async (...args) => {
      const info = await actual.lstat(...args)
      return args[0] === path ? withInode(info, ++pathReads === 1 ? 11540474046528520n : current) : info
    })
    openMock.mockImplementation(async (...args) => {
      const handle = await actual.open(...args)
      if (args[0] === path) {
        try {
          const stat = handle.stat.bind(handle)
          const spy = vi.spyOn(handle, 'stat').mockImplementation(async (...options) => withInode(await stat(...options), opened, openedBytes))
          restores.push(() => { spy.mockRestore() })
        } catch (error) {
          await handle.close()
          throw error
        }
      }
      return handle
    })
    return await action()
  } finally { restore() }
}

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-episode-input-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'source.mp4')
  await writeFile(source, 'captured original bytes')
  return { root, source, target: join(root, 'staged.mp4') }
}

it('hashes complete local files larger than the provider video download ceiling', async () => {
  const f = await fixture(), bytes = 512 * 1024 * 1024 + 17
  const file = await open(f.source, 'r+')
  try { await file.truncate(0); await file.truncate(bytes) } finally { await file.close() }
  const expected = createHash('sha256'), zero = Buffer.alloc(65536)
  for (let remaining = bytes; remaining > 0; remaining -= zero.length) {
    expected.update(zero.subarray(0, Math.min(remaining, zero.length)))
  }
  expect(await inspectEpisodeFile(f.source, signal())).toEqual({ path: f.source, bytes, sha256: expected.digest('hex') })
})

it('stages exact captured bytes into a new file with its own inode', async () => {
  const f = await fixture(), facts = await inspectEpisodeFile(f.source, signal())
  expect(facts).toEqual({ path: f.source, bytes: Buffer.byteLength('captured original bytes'), sha256: hash('captured original bytes') })
  expect(await stageEpisodeFile(facts, f.target, signal())).toEqual({ ...facts, path: f.target })
  expect(await readFile(f.target)).toEqual(await readFile(f.source))
  const target = await lstat(f.target, { bigint: true }), source = await lstat(f.source, { bigint: true })
  expect(target.dev).toBe(source.dev)
  expect(target.ino).not.toBe(source.ino)
})

it.each(['opening', 'reading'] as const)('rejects distinct high inodes while %s even when their Number forms collide', async (phase) => {
  const f = await fixture(), before = 11540474046528520n, replaced = before + 1n
  expect(Number(before)).toBe(Number(replaced))
  await withCapturedInodes(f.source, phase === 'opening' ? replaced : before, phase === 'reading' ? replaced : before,
    async () => { await expect(inspectEpisodeFile(f.source, signal())).rejects.toThrow(`changed while ${phase}`) })
  expect(await inspectEpisodeFile(f.source, signal())).toEqual({
    path: f.source, bytes: Buffer.byteLength('captured original bytes'), sha256: hash('captured original bytes'),
  })
})

it('accepts the same exact high inode and restores physical metadata reads', async () => {
  const f = await fixture(), inode = 11540474046528520n
  const facts = await withCapturedInodes(f.source, inode, inode, () => inspectEpisodeFile(f.source, signal()))
  expect(facts).toEqual(await inspectEpisodeFile(f.source, signal()))
})

it('refuses an unsafe captured byte count before creating a stage target', async () => {
  const f = await fixture(), facts = await inspectEpisodeFile(f.source, signal()), inode = 11540474046528520n
  await withCapturedInodes(f.source, inode, inode,
    async () => { await expect(stageEpisodeFile(facts, f.target, signal())).rejects.toThrow('byte count exceeds the safe integer range') },
    BigInt(Number.MAX_SAFE_INTEGER) + 1n)
  await expect(lstat(f.target)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await inspectEpisodeFile(f.source, signal())).toEqual(facts)
})

it('rejects a font directory replaced by a high inode with the same Number representation', async () => {
  const f = await fixture(), root = join(f.root, 'fonts'), before = 11540474046528520n
  await mkdir(root)
  await writeFile(join(root, 'a.otf'), 'font bytes')
  expect(Number(before)).toBe(Number(before + 1n))
  await withCapturedInodes(root, before, before + 1n,
    async () => { await expect(captureEpisodeDirectory(root, 1, signal())).rejects.toThrow('directory changed while reading') })
  expect(await captureEpisodeDirectory(root, 1, signal())).toHaveLength(1)
})

it('refuses an occupied target without changing its contents or inode', async () => {
  const f = await fixture(), facts = await inspectEpisodeFile(f.source, signal())
  await writeFile(f.target, 'existing owner bytes')
  const before = await lstat(f.target, { bigint: true })
  await expect(stageEpisodeFile(facts, f.target, signal())).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(f.target, 'utf8')).toBe('existing owner bytes')
  expect(await lstat(f.target, { bigint: true })).toMatchObject({
    dev: before.dev, ino: before.ino, size: before.size, mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs,
  })
})

it('removes only its failed new stage when the current source differs from captured facts', async () => {
  const f = await fixture(), facts = await inspectEpisodeFile(f.source, signal())
  await writeFile(f.source, 'changed since capture')
  await expect(stageEpisodeFile(facts, f.target, signal())).rejects.toThrow('differs from its captured facts')
  await expect(lstat(f.target)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(f.source, 'utf8')).toBe('changed since capture')
})

it('leaves the source unchanged when opening a missing target parent fails', async () => {
  const f = await fixture(), facts = await inspectEpisodeFile(f.source, signal())
  await expect(stageEpisodeFile(facts, join(f.root, 'missing', 'target.mp4'), signal())).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await inspectEpisodeFile(f.source, signal())).toEqual(facts)
})

it('refuses a directory input and propagates an absent source', async () => {
  const f = await fixture()
  await expect(inspectEpisodeFile(f.root, signal())).rejects.toThrow('canonical regular file')
  await expect(inspectEpisodeFile(join(f.root, 'absent.mp4'), signal())).rejects.toMatchObject({ code: 'ENOENT' })
})

// Windows file symlinks require a developer-mode or privilege setting that this fixture does not change.
it.skipIf(process.platform === 'win32')('refuses a file symlink without replacing an occupied link target', async () => {
  const f = await fixture(), alias = join(f.root, 'alias.mp4')
  await symlink(f.source, alias)
  await expect(inspectEpisodeFile(alias, signal())).rejects.toThrow('canonical regular file')
  const facts = await inspectEpisodeFile(f.source, signal())
  await expect(stageEpisodeFile(facts, alias, signal())).rejects.toMatchObject({ code: 'EEXIST' })
  expect((await lstat(alias)).isSymbolicLink()).toBe(true)
  expect(await readFile(f.source, 'utf8')).toBe('captured original bytes')
})

it('honors cancellation before reading or allocating a target', async () => {
  const f = await fixture(), facts = await inspectEpisodeFile(f.source, signal()), control = new AbortController()
  control.abort(new Error('capture cancelled before IO'))
  await expect(inspectEpisodeFile(join(f.root, 'absent'), control.signal)).rejects.toThrow('capture cancelled before IO')
  await expect(stageEpisodeFile(facts, f.target, control.signal)).rejects.toThrow('capture cancelled before IO')
  await expect(lstat(f.target)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('captures every file in a nested font directory in stable order with exact byte facts', async () => {
  const f = await fixture(), root = join(f.root, 'fonts')
  await mkdir(join(root, 'nested'), { recursive: true })
  await writeFile(join(root, 'a.otf'), 'first font bytes')
  await writeFile(join(root, 'nested', 'b.ttf'), 'second font bytes')
  expect(await captureEpisodeDirectory(root, 3, signal())).toEqual([
    { path: join(root, 'a.otf'), bytes: 16, sha256: hash('first font bytes') },
    { path: join(root, 'nested', 'b.ttf'), bytes: 17, sha256: hash('second font bytes') },
  ])
  await expect(captureEpisodeDirectory(root, 2, signal())).rejects.toThrow('entry limit')
})

it('refuses empty font directories and cancelled traversals', async () => {
  const f = await fixture(), root = join(f.root, 'fonts'), control = new AbortController()
  await mkdir(root)
  await expect(captureEpisodeDirectory(root, 8, signal())).rejects.toThrow('font directory is empty')
  control.abort(new Error('font capture cancelled'))
  await expect(captureEpisodeDirectory(root, 8, control.signal)).rejects.toThrow('font capture cancelled')
})

// Windows file symlinks require a developer-mode or privilege setting that this fixture does not change.
it.skipIf(process.platform === 'win32')('refuses a nested font symlink rather than hashing outside the selected directory', async () => {
  const f = await fixture(), root = join(f.root, 'fonts')
  await mkdir(root)
  await symlink(f.source, join(root, 'alias.otf'))
  await expect(captureEpisodeDirectory(root, 8, signal())).rejects.toThrow('canonical regular file')
})

it('treats linked source aliases as exact bytes while staging an independent copy', async () => {
  const f = await fixture(), alias = join(f.root, 'hard-linked-source.mp4')
  await link(f.source, alias)
  const facts = await inspectEpisodeFile(alias, signal())
  await stageEpisodeFile(facts, f.target, signal())
  await writeFile(f.source, 'new linked source bytes')
  expect(await readFile(f.target, 'utf8')).toBe('captured original bytes')
})
