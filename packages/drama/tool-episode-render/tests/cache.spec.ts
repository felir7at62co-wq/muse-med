/** Source identities retain cancellation and filesystem error semantics. */
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { fileSha256, readCacheIdentity, removeShotCheckpoint, restoreShotCheckpoint, saveShotCheckpoint } from '../src/cache.ts'

const replacement = vi.hoisted(() => ({ path: '', contents: '' }))
const restoreFault = vi.hoisted(() => ({ checkpoint: '', candidate: '', kind: '' }))
vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof import('node:fs/promises')>()
  return { ...actual, readFile: async (...args: Parameters<typeof actual.readFile>) => {
    if (args[0] === replacement.path) {
      replacement.path = ''
      await actual.writeFile(args[0], replacement.contents)
    }
    return actual.readFile(...args)
  }, link: async (...args: Parameters<typeof actual.link>) => {
    if (args[0] === restoreFault.checkpoint) {
      if (restoreFault.kind === 'missing') await actual.unlink(args[0])
      if (restoreFault.kind === 'replaced') await actual.rename(`${restoreFault.checkpoint}.replacement`, args[0])
      if (restoreFault.kind === 'non-regular') return actual.symlink(args[0], args[1], 'file')
      if (restoreFault.kind === 'unsupported') throw Object.assign(new Error('Cross-volume link'), { code: 'EXDEV' })
    }
    return actual.link(...args)
  }, lstat: async (...args: Parameters<typeof actual.lstat>) => {
    if (args[0] === restoreFault.candidate && restoreFault.kind === 'different device') {
      const staged = await actual.lstat(args[0], { bigint: true })
      staged.dev += 1n
      return staged
    }
    return actual.lstat(...args)
  }, rm: async (...args: Parameters<typeof actual.rm>) => {
    if (args[0] === restoreFault.candidate && restoreFault.kind === 'cleanup') {
      throw Object.assign(new Error('Checkpoint link cleanup denied'), { code: 'EACCES' })
    }
    return actual.rm(...args)
  } }
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-cache-identity-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

it('streams the same source identity with and without an active cancellation token', async () => {
  const root = await fixture(), file = join(root, 'source.bin')
  const bytes = Buffer.alloc(256 * 1024, 0x3a)
  await writeFile(file, bytes)
  const expected = createHash('sha256').update(bytes).digest('hex')
  await expect(fileSha256(file)).resolves.toBe(expected)
  await expect(fileSha256(file, new AbortController().signal)).resolves.toBe(expected)
  const controller = new AbortController(), reason = new Error('source operation cancelled')
  controller.abort(reason)
  await expect(fileSha256(file, controller.signal)).rejects.toBe(reason)
})

it('distinguishes an absent identity from an unreadable identity', async () => {
  const root = await fixture(), file = join(root, 'identity.txt')
  await expect(readCacheIdentity(file)).resolves.toBe('')
  await writeFile(file, 'recorded-source-identity\n')
  await expect(readCacheIdentity(file)).resolves.toBe('recorded-source-identity\n')
  await expect(readCacheIdentity(root)).rejects.toMatchObject({ code: 'EISDIR' })
})

const checkpointIdentity = 'a'.repeat(64)
const checkpointMedia = 'encoded shot'
const checkpointDigest = createHash('sha256').update(checkpointMedia).digest('hex')
const checkpointReceipt = `${checkpointIdentity}\n${checkpointDigest}\n`

function faultDuringRestore(checkpoint: string, target: string, kind: string): string {
  const candidate = `${target}.restore-checkpoint`
  Object.assign(restoreFault, { checkpoint, candidate, kind })
  onTestFinished(() => { Object.assign(restoreFault, { checkpoint: '', candidate: '', kind: '' }) })
  return candidate
}

it('reuses a verified checkpoint inode after the shared slot is replaced', async () => {
  const root = await fixture()
  const checkpoint = join(root, 'checkpoint.mp4')
  const target = join(root, 'attempt.mp4')
  await writeFile(`${checkpoint}.identity`, checkpointReceipt)
  await writeFile(checkpoint, checkpointMedia)

  await expect(restoreShotCheckpoint(checkpoint, checkpointIdentity, target)).resolves.toBe(checkpointDigest)
  const shared = await lstat(checkpoint, { bigint: true })
  expect(await lstat(target, { bigint: true })).toMatchObject({ dev: shared.dev, ino: shared.ino, nlink: 2n })

  const replacement = join(root, 'replacement.mp4')
  await writeFile(replacement, 'replacement shot')
  await saveShotCheckpoint(checkpoint, checkpointIdentity, replacement, await fileSha256(replacement))

  await expect(readFile(target, 'utf8')).resolves.toBe(checkpointMedia)
  await expect(readFile(checkpoint, 'utf8')).resolves.toBe('replacement shot')
})

it.each(['short receipt', 'receipt directory', 'malformed digest', 'empty media', 'media directory'] as const)(
  'does not restore a checkpoint with %s', async (damage) => {
    const root = await fixture(), checkpoint = join(root, 'checkpoint.mp4'), target = join(root, 'attempt.mp4')
    const receipt = `${checkpoint}.identity`
    if (damage === 'receipt directory') await mkdir(receipt)
    else await writeFile(receipt, damage === 'short receipt' ? checkpointIdentity
      : damage === 'malformed digest' ? `${checkpointIdentity}\n${'z'.repeat(64)}\n` : checkpointReceipt)
    if (damage === 'media directory') await mkdir(checkpoint)
    else await writeFile(checkpoint, damage === 'empty media' ? '' : checkpointMedia)

    await expect(restoreShotCheckpoint(checkpoint, checkpointIdentity, target)).resolves.toBeUndefined()
    await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

it('does not restore a checkpoint whose digest disappears between stat and read', async () => {
  const root = await fixture(), checkpoint = join(root, 'checkpoint.mp4'), target = join(root, 'attempt.mp4')
  const receipt = `${checkpoint}.identity`
  await writeFile(receipt, checkpointReceipt)
  await writeFile(checkpoint, checkpointMedia)
  replacement.path = receipt
  replacement.contents = checkpointIdentity
  onTestFinished(() => { replacement.path = '' })

  await expect(restoreShotCheckpoint(checkpoint, checkpointIdentity, target)).resolves.toBeUndefined()
  await expect(readFile(receipt, 'utf8')).resolves.toBe(checkpointIdentity)
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('preserves an existing private encode when the verified link cannot be installed exclusively', async () => {
  const root = await fixture(), checkpoint = join(root, 'checkpoint.mp4'), target = join(root, 'attempt.mp4')
  await writeFile(`${checkpoint}.identity`, checkpointReceipt)
  await writeFile(checkpoint, checkpointMedia)
  await writeFile(target, 'private encode')

  await expect(restoreShotCheckpoint(checkpoint, checkpointIdentity, target)).rejects.toMatchObject({ code: 'EEXIST' })
  await expect(readFile(target, 'utf8')).resolves.toBe('private encode')
  await expect(lstat(`${target}.restore-checkpoint`)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['missing', 'replaced', 'non-regular', 'different device', 'stale digest'] as const)(
  'leaves the encode target absent when a checkpoint has %s verification evidence', async (kind) => {
    const root = await fixture(), checkpoint = join(root, 'checkpoint.mp4'), target = join(root, 'attempt.mp4')
    await writeFile(`${checkpoint}.identity`, checkpointReceipt)
    await writeFile(checkpoint, kind === 'stale digest' ? 'different media' : checkpointMedia)
    if (kind === 'replaced') await writeFile(`${checkpoint}.replacement`, checkpointMedia)
    const candidate = faultDuringRestore(checkpoint, target, kind)

    await expect(restoreShotCheckpoint(checkpoint, checkpointIdentity, target)).resolves.toBeUndefined()
    await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(candidate)).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

it('leaves the encode target absent if this filesystem cannot link a checkpoint', async () => {
  const root = await fixture(), checkpoint = join(root, 'checkpoint.mp4'), target = join(root, 'attempt.mp4')
  await writeFile(`${checkpoint}.identity`, checkpointReceipt)
  await writeFile(checkpoint, checkpointMedia)
  const candidate = faultDuringRestore(checkpoint, target, 'unsupported')

  await expect(restoreShotCheckpoint(checkpoint, checkpointIdentity, target)).rejects.toMatchObject({ code: 'EXDEV' })
  await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(candidate)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('still returns the verified link when the private verification name cannot be removed', async () => {
  const root = await fixture(), checkpoint = join(root, 'checkpoint.mp4'), target = join(root, 'attempt.mp4')
  await writeFile(`${checkpoint}.identity`, checkpointReceipt)
  await writeFile(checkpoint, checkpointMedia)
  const candidate = faultDuringRestore(checkpoint, target, 'cleanup')

  await expect(restoreShotCheckpoint(checkpoint, checkpointIdentity, target)).resolves.toBe(checkpointDigest)
  const shared = await lstat(checkpoint, { bigint: true })
  const restored = await lstat(target, { bigint: true })
  expect(restored.ino).toBe(shared.ino)
  expect(restored.ino).toBe((await lstat(candidate, { bigint: true })).ino)
})

it('retains changed checkpoint media pending a matching replacement receipt', async () => {
  const root = await fixture(), checkpoint = join(root, 'checkpoint.mp4'), receipt = `${checkpoint}.identity`
  await writeFile(receipt, checkpointReceipt)
  await writeFile(checkpoint, 'concurrent replacement')

  await removeShotCheckpoint(checkpoint, checkpointIdentity, checkpointDigest)

  await expect(readFile(checkpoint, 'utf8')).resolves.toBe('concurrent replacement')
  await expect(readFile(receipt, 'utf8')).resolves.toBe(checkpointReceipt)
})
