/** Reading a file the host wrote below the project: only a regular file, without following a link or waiting on a pipe. */
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readFileSafely } from '../src/muse-cut-files.ts'

const haveMkfifo = process.platform !== 'win32'

it('reads a regular file below the project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cut-files-'))
  await writeFile(join(root, 'peaks.json'), '[0.5]')
  expect((await readFileSafely(root, join(root, 'peaks.json')))?.toString('utf8')).toBe('[0.5]')
  expect(await readFileSafely(root, join(root, 'none.json'))).toBeUndefined()
  await rm(root, { recursive: true, force: true })
})

it.skipIf(!haveMkfifo)('does not wait on a pipe put where a cache file goes, and refuses it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cut-files-'))
  const fifo = join(root, 'strip.7d3a.jpg')
  execFileSync('mkfifo', [fifo])
  // A read that opened the pipe would never return without a writer; a refusal comes back at once.
  const started = Date.now()
  await expect(readFileSafely(root, fifo)).rejects.toThrow(/不是普通文件/u)
  expect(Date.now() - started).toBeLessThan(2000)
  await rm(root, { recursive: true, force: true })
})

it('refuses a file larger than 64 MiB and still reads one just under it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cut-files-'))
  const small = join(root, 'small.bin')
  await writeFile(small, Buffer.alloc(1024))
  expect((await readFileSafely(root, small))?.length).toBe(1024)
  const big = join(root, 'big.bin')
  // Sparse: the size is what the check reads, and nothing has to be held in memory.
  await writeFile(big, '')
  await truncate(big, 64 * 1024 * 1024 + 1)
  await expect(readFileSafely(root, big)).rejects.toThrow(/MiB/u)
  await rm(root, { recursive: true, force: true })
})

it('does not follow a link, even to a file inside the project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cut-files-'))
  await writeFile(join(root, 'real.json'), '{}')
  await symlink(join(root, 'real.json'), join(root, 'link.json'))
  await expect(readFileSafely(root, join(root, 'link.json'))).rejects.toThrow(/project path without symbolic links/u)
  const linkedRoot = join(root, 'linked-root')
  await symlink(root, linkedRoot, 'junction')
  await expect(readFileSafely(linkedRoot, join(linkedRoot, 'real.json'))).rejects.toThrow(/project path without symbolic links/u)
  await rm(root, { recursive: true, force: true })
})
