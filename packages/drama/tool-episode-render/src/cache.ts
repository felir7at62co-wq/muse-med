/** Content identities for prepared sources and successful per-shot encodes. */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, lstat, readFile, rename, rm } from 'node:fs/promises'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** Two newline-terminated SHA-256 digests in hexadecimal. */
const CHECKPOINT_RECEIPT_BYTES = 2 * (64 + 1)

/**
 * Hash a local media file without buffering the whole video.
 * @param path - File whose bytes identify the selected source.
 * @param signal - Optional owning operation cancellation.
 * @returns Lowercase SHA-256 digest.
 */
export async function fileSha256(path: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, signal === undefined ? {} : { signal })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * Read an optional cache identity; unreadable files remain errors.
 * @param path - The identity sidecar.
 * @returns The saved identity, or empty on a cache miss.
 */
export async function readCacheIdentity(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

/**
 * Restore a matching checkpoint as a read-only input in a private attempt.
 * @param checkpoint - Shared media path for this shot.
 * @param identity - Digest of the source, encoder invocation, and cut.
 * @param target - New media path in the private attempt.
 * @returns The verified media digest on a hit.
 */
export async function restoreShotCheckpoint(checkpoint: string, identity: string, target: string): Promise<string | undefined> {
  const candidate = `${target}.restore-checkpoint`
  let linked = false
  try {
    const sidecar = `${checkpoint}.identity`
    const receipt = await lstat(sidecar)
    if (!receipt.isFile() || receipt.size !== CHECKPOINT_RECEIPT_BYTES) return undefined
    const [recordedIdentity, digest] = (await readCacheIdentity(sidecar)).split('\n')
    if (recordedIdentity !== identity || !/^[a-f0-9]{64}$/u.test(digest ?? '')) return undefined
    const media = await lstat(checkpoint, { bigint: true })
    if (!media.isFile() || media.size === 0n) return undefined
    await link(checkpoint, candidate)
    linked = true
    // Writers replace the shared path by rename. Verify the inode held by the private link.
    const staged = await lstat(candidate, { bigint: true })
    if (!staged.isFile() || staged.dev !== media.dev || staged.ino !== media.ino) return undefined
    if (await fileSha256(candidate) !== digest) return undefined
    // A miss permits FFmpeg to write to target. Publish the link only after it is verified.
    await link(candidate, target)
    return digest
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  } finally {
    // A cleanup failure must not send FFmpeg to an already-published link.
    if (linked) await rm(candidate, { force: true }).catch(() => undefined)
  }
  return undefined
}

/**
 * Save one completed shot per slot. Only the installation is serialized, so FFmpeg always writes privately.
 * @param checkpoint - Shared media path for this shot.
 * @param identity - Digest of the source, encoder invocation, and cut.
 * @param target - Completed media in the private attempt.
 * @param digest - SHA-256 of the completed media.
 */
export async function saveShotCheckpoint(checkpoint: string, identity: string, target: string, digest: string): Promise<void> {
  const temp = `${target}.checkpoint`
  try {
    await link(target, temp)
    await withFileLock(checkpoint, async () => {
      await rename(temp, checkpoint)
      // If interrupted after moving the media, a stale receipt only matches identical bytes.
      await writeFileAtomic(`${checkpoint}.identity`, `${identity}\n${digest}\n`, { mode: 0o600 })
    })
  } finally {
    await rm(temp, { force: true })
  }
}

/**
 * Release a published render's checkpoint after checking that another attempt has not replaced it.
 * @param checkpoint - Shared media path for this shot.
 * @param identity - Digest of the source, encoder invocation, and cut.
 * @param digest - SHA-256 of the media consumed by the published render.
 */
export async function removeShotCheckpoint(checkpoint: string, identity: string, digest: string): Promise<void> {
  await withFileLock(checkpoint, async () => {
    const sidecar = `${checkpoint}.identity`
    if (await readCacheIdentity(sidecar) !== `${identity}\n${digest}\n`) return
    const info = await lstat(checkpoint)
    if (!info.isFile() || await fileSha256(checkpoint) !== digest) return
    await rm(checkpoint, { force: true })
    await rm(sidecar, { force: true })
  })
}
