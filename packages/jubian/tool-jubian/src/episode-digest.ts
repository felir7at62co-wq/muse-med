/** Streaming digest shared by the episode input and publication readers. */
import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Sha256 } from './episode-delivery.ts'

/** Inspect and open a local episode input for its caller to verify and close.
 * @param path - Local episode input to open without following a symlink.
 * @param signal - Cancellation before acquiring the file descriptor.
 * @returns The owned descriptor and the precise file metadata observed before opening.
 * @internal
 */
export async function openEpisodeInput(path: string, signal?: AbortSignal): Promise<{ file: FileHandle; before: BigIntStats }> {
  signal?.throwIfAborted()
  const before = await lstat(path, { bigint: true })
  if (!before.isFile()) throw new Error('Episode input must be a regular file')
  return { file: await open(path, constants.O_RDONLY | constants.O_NOFOLLOW), before }
}

/**
 * Read an opened episode input without changing descriptor ownership.
 * @param file - Caller-owned descriptor. Reading starts at the current offset and continues through EOF.
 * @param signal - Optional cancellation between reads.
 * @returns Exact SHA and byte count of the consumed input.
 */
export async function readEpisodeDigest(file: FileHandle, signal?: AbortSignal): Promise<{ sha256: Sha256; bytes: number }> {
  const hash = createHash('sha256'), buffer = Buffer.alloc(65536)
  let bytes = 0
  while (true) {
    signal?.throwIfAborted()
    const read = await file.read(buffer, 0, buffer.length, null)
    if (read.bytesRead === 0) break
    hash.update(buffer.subarray(0, read.bytesRead)); bytes += read.bytesRead
  }
  return { sha256: brandString<Sha256>(hash.digest('hex')), bytes }
}
