/** Operation-local ownership of regenerable video files in a fresh resume attempt. */
import { lstat, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pathExists } from './paths.ts'
import { sourceRecordPathFor } from './source-record.ts'
import type { ProcessChannel } from './types.ts'

interface FailedAttemptMedia extends AsyncDisposable {
  readonly channel: ProcessChannel
  track(file: string): void
  complete(): void
}

/**
 * Retain successful attempts and unproved process exits; otherwise release only this call's registered media.
 * @param directory - Newly allocated private resume directory, never an existing cache directory.
 * @param channel - Existing process channel; a resolved outcome means the command finished.
 * @returns A disposable guard with a tracked channel, direct-child registration and a successful-return marker.
 * @throws If the fresh directory cannot be read or a registered path escapes it.
 */
export async function failedAttemptMedia(directory: string, channel: ProcessChannel): Promise<FailedAttemptMedia> {
  const owner = await lstat(directory, { bigint: true })
  const files = new Set<string>()
  let completed = false, inFlight = 0, unknownExit = false
  return {
    channel: {
      async run(command: string, args: readonly string[]) {
        inFlight++
        try { return await channel.run(command, args) }
        catch (error) { unknownExit = true; throw error }
        finally { inFlight-- }
      },
    },
    track(file: string) {
      if (dirname(file) !== directory) throw Error('Resume scratch media must belong to this attempt directory')
      files.add(file)
    },
    complete() { completed = true },
    async [Symbol.asyncDispose]() {
      if (completed || inFlight !== 0 || unknownExit) return
      try {
        const current = await lstat(directory, { bigint: true })
        if (!current.isDirectory() || `${current.dev}:${current.ino}` !== `${owner.dev}:${owner.ino}`) return
        await Promise.allSettled([...files].map(async (file) => {
          const info = await lstat(file, { bigint: true })
          if (!info.isFile() || await pathExists(sourceRecordPathFor(file))) return
          const [parent, present] = await Promise.all([lstat(directory, { bigint: true }), lstat(file, { bigint: true })])
          if (`${parent.dev}:${parent.ino}:${parent.mode}` !== `${owner.dev}:${owner.ino}:${owner.mode}`
            || `${present.dev}:${present.ino}:${present.mode}` !== `${info.dev}:${info.ino}:${info.mode}`) return
          await rm(file, { force: true })
        }))
      } catch {
        // Cleanup cannot replace the original render error, including non-Error cancellation reasons.
      }
    },
  }
}
