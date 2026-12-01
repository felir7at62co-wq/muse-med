/** Shared fixture of the preprocessing specs: a Session workspace, synthetic clips and a content-following recognizer. */
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { vi } from 'vitest'
import * as VideoInspect from '../src/index.ts'
import * as Media from '../src/media.ts'

const contexts: Context[] = [], roots: string[] = []
// Captured before any spy, so a second recognizer replacement wraps the real commands rather than the first spy.
const realRunMedia = Media.runMedia

/** Dispose every fixture context and remove its workspace; each spec calls it after every test. */
export async function cleanupPrepFixtures(): Promise<void> {
  vi.restoreAllMocks()
  vi.mocked(Os.platform).mockReturnValue(process.platform)
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
}

/**
 * The execution policy of a fixture workspace.
 * @param root - Workspace root.
 * @returns Unconfined policy rooted at the workspace.
 */
export const policy = (root: string) => ({ mode: 'danger-full-access' as const, workspaceRoot: root })
const encode = { timeoutMs: 30_000, maxBytes: 1024, graceMs: 1000 }

/** The package's synthetic media fixtures: cut colours, moving test patterns, high and rational frame rates, an audio tail. */
export const CLIPS = {
  'red-blue': ['-f', 'lavfi', '-i', 'color=c=red:size=64x48:rate=10:d=2', '-f', 'lavfi', '-i', 'color=c=blue:size=64x48:rate=10:d=2',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
  'eleven-seconds': ['-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=24', '-frames:v', '266', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
  'sixty-fps': ['-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=60:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
  'rational-time-base': ['-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=10:duration=3', '-vf', 'settb=1/15360,setpts=N*1543',
    '-enc_time_base', '1/15360', '-fps_mode', 'vfr', '-c:v', 'libx264', '-bf', '0', '-video_track_timescale', '15360'],
  'audio-tail': ['-f', 'lavfi', '-i', 'color=c=red:size=64x48:rate=30:d=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4.1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
} as const

/**
 * A Session workspace with the video plugin loadable under changing settings.
 * @param options - Settings every load starts from.
 * @returns The context, workspace, a loader and tool callers bound to one Session.
 */
export async function setup(options: Partial<VideoInspect.Config> = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-video-prep-')))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(LocalFileSystem, { cwd: root }).await()
  await ctx.plugin(LocalSubprocessRuntime).await()
  await ctx.plugin(LocalAttachmentStore, { dshHome: join(root, '.state') }).await()
  ctx.provide('sandboxPolicy', { resolve: () => policy(root) } as never)
  vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation(async (provider: string, model: string) => ({
    provider, id: model, name: model, inputModalities: ['text', 'image'],
  }))
  const driver = await mountAgentLoopTestHarness(ctx)
  const prepDirectory = join(root, '.prep')
  let count = 0
  let plugin: ReturnType<Context['plugin']> | undefined
  const load = async (extra: Partial<VideoInspect.Config>) => {
    await plugin?.dispose()
    plugin = ctx.plugin(VideoInspect, VideoInspect.Config({ powershellPath: process.execPath, ocrFrameIntervalSeconds: 0.5,
      ocrBatchFrames: 4, ocrMaxFrames: 10, ...options, ...extra }))
    await plugin.await()
    return plugin
  }
  const agent = await driver.create(SessionId('prep-ocr'), { provider: 'test', model: 'vision' }, { cwd: root })
  const call = (name: string, args: Record<string, unknown>, signal = new AbortController().signal) => executeModelToolFixture(ctx,
    { callId: ToolCallId(`call-${++count}`), name, arguments: args, signal, agent })
  return { ctx, root, prepDirectory, load, call, ocr: (args: Record<string, unknown>, signal?: AbortSignal) => call('video_ocr', args, signal) }
}

/** One fixture workspace. */
export type PrepFixture = Awaited<ReturnType<typeof setup>>

/**
 * Encode one synthetic clip into the workspace.
 * @param h - Fixture workspace.
 * @param args - FFmpeg input and encoding arguments.
 * @param file - Workspace-relative output path.
 * @returns Absolute path of the clip.
 */
export async function encodeClip(h: PrepFixture, args: readonly string[], file: string): Promise<string> {
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg')
  const output = join(h.root, file)
  await realRunMedia(h.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-y', ...args, output], policy(h.root), undefined, encode)
  return output
}

/**
 * Encode one of the named fixture clips.
 * @param h - Fixture workspace.
 * @param name - Fixture clip.
 * @param file - Workspace-relative output path.
 * @returns Absolute path of the clip.
 */
export async function clip(h: PrepFixture, name: keyof typeof CLIPS, file = `${name}.mp4`): Promise<string> {
  return await encodeClip(h, CLIPS[name], file)
}

/**
 * Replace the Windows recognizer with one whose text and boxes follow the exact JPEG bytes it receives, plus one fixed
 * logo line on every frame; every other media command runs for real.
 * @param options - `fail` answers every recognition with that bridge failure code.
 * @returns Every media command's arguments, the spy and a count of decoding or recognizing commands.
 */
export function contentBridge(options: { fail?: string } = {}) {
  vi.mocked(Os.platform).mockReturnValue('win32')
  const commands: (readonly string[])[] = []
  const run = vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
    commands.push(args[1])
    if (!args[1].some(value => value.endsWith('ocr_bridge.ps1'))) return await realRunMedia(...args)
    const input = JSON.parse(args[4].stdin ?? '{}') as { language: string
      frames: { id: string; timestamp_seconds: number; image_base64: string }[] }
    if (options.fail !== undefined) return { bytes: Buffer.from(JSON.stringify({ ok: false, code: options.fail })), diagnostic: '' }
    return { diagnostic: '', bytes: Buffer.from(JSON.stringify({ ok: true,
      language_used: input.language === 'auto' ? 'zh-Hans-CN' : input.language,
      frames: input.frames.map((frame) => {
        const digest = createHash('sha256').update(frame.image_base64).digest('hex')
        const caption = { x: 8 + Number.parseInt(digest.slice(0, 1), 16), y: 32, width: 40, height: 10 }
        return { id: frame.id, timestamp_seconds: frame.timestamp_seconds, image_width: 64, image_height: 48, lines: [
          { text: '台标', bounding_box: { x: 2, y: 2, width: 12, height: 6 }, words: [{ text: '台标', bounding_box: { x: 2, y: 2, width: 12, height: 6 } }] },
          { text: `字幕 ${digest.slice(0, 2)}`, bounding_box: caption, words: [{ text: `字幕 ${digest.slice(0, 2)}`, bounding_box: caption }] },
        ] }
      }) })) }
  })
  const media = () => commands.filter(argv => argv.includes('mjpeg') || argv.some(value => value.endsWith('ocr_bridge.ps1'))).length
  return { commands, run, media }
}

/**
 * The source each frame extraction decoded, in command order.
 * @param commands - Recorded media commands.
 * @returns Source paths of the MJPEG extractions.
 */
export function extractedSources(commands: readonly (readonly string[])[]): string[] {
  return commands.filter(argv => argv.includes('mjpeg')).map(argv => argv[argv.indexOf('-i') + 1] as string)
}
