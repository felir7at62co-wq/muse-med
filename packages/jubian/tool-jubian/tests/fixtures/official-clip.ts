/** Generate a tiny silent clip in a disposable test directory. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { expect } from 'vitest'
import type { VideoMediaDecoder } from '../../src/video-media-check.ts'

/**
 * Use the local managed decoder to create an MP4 with video and silent audio tracks.
 * @param ctx - Test Host with a local subprocess service.
 * @param base - Directory owned by the current fixture.
 * @param decoder - Resolved managed test decoder settings.
 * @returns The exact bytes served by the mock transfer.
 */
export async function offlineClip(ctx: Context, base: string, decoder: VideoMediaDecoder): Promise<Buffer<ArrayBuffer>> {
  const { ffmpegPath } = decoder
  const path = join(base, 'sample.mp4')
  const handle = ctx.subprocess.spawn({
    argv: [ffmpegPath, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=48x32:r=4:d=0.5',
      '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=0.5', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', 'faststart', path],
    cwd: base, graceMs: decoder.graceMs,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
  })
  try { expect((await handle.done).exitCode, handle.collected.stderr?.readFrom(0).text).toBe(0) }
  finally {
    handle.terminate()
    expect(await handle.waitForExit()).toBe(true)
  }
  return await readFile(path)
}
