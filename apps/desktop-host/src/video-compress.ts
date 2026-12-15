/** Size-limited local recording compression for the desktop host. */
import { existsSync } from 'node:fs'
import { link, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { scrubbedParentEnv, type default as Subprocess } from '@deepseek-ai/dsh-subprocess'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

const facts = z.object({
  format: z.object({ duration: z.coerce.number().positive() }),
  streams: z.array(z.object({ codec_type: z.string(), width: z.number().optional(), height: z.number().optional() })),
})

function within(root: string, file: string) {
  const path = relative(root, file)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

/**
 * Encode a bounded recording, publishing only a complete file without replacing existing paths.
 * @param runtime - Desktop subprocess service.
 * @param input - Canonical source path.
 * @param cwd - Authorized workspace for output and temporary files.
 * @param limit - Decimal MB requested by the user.
 * @param signal - Cancellation of the initiating request.
 * @returns The usable path, measured size and number of encoding attempts.
 */
export async function compressRecording(
  runtime: Pick<Subprocess, 'resolveExecutable' | 'spawn'>,
  input: string,
  cwd: string,
  limit: number,
  signal: AbortSignal,
) {
  if (!Number.isFinite(limit) || limit <= 0 || limit > 10000) throw new Error('请指定有效的 MB 上限。')
  const cap = Math.floor(limit * 1_000_000)
  const source = await stat(input)
  const extension = extname(input)
  if (!source.isFile() || !/^\.(mp4|mov)$/iu.test(extension)) throw new Error('请选择本地 MP4 或 MOV 视频。')
  const run = async (argv: string[]) => {
    signal.throwIfAborted()
    const handle = runtime.spawn({ argv, cwd, signal, env: scrubbedParentEnv(), graceMs: 1000,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 65536 }, stderr: { maxBytes: 4096 } } })
    const outcome = await handle.done
    await handle.waitForExit()
    signal.throwIfAborted()
    const output = handle.collected.stdout?.readFrom(0)
    if (outcome.exitCode !== 0 || outcome.signal || output?.lossy) throw new Error('无法读取或压缩视频，请检查源文件和可用磁盘空间。')
    return output?.text ?? ''
  }
  const probe = await runtime.resolveExecutable(process.env.DSH_FFPROBE_PATH ?? 'ffprobe', undefined, signal)
  const local = ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov']
  const inspect = async (file: string) => {
    const data = facts.parse(JSON.parse(await run([probe, ...local, '-show_entries',
      'format=duration:stream=codec_type,width,height', '-of', 'json', '-i', file])))
    const video = data.streams.find(stream => stream.codec_type === 'video')
    if (!video?.width || !video.height) throw new Error('找不到可用视频轨。')
    return { duration: data.format.duration, audio: data.streams.some(stream => stream.codec_type === 'audio'),
      width: video.width, height: video.height }
  }
  const original = await inspect(input)
  if (source.size <= cap && extension.toLowerCase() === '.mp4') return { path: input, bytes: source.size, attempts: 0 }
  const target = join(cwd, basename(input, extension) + '_压缩版.mp4')
  if (existsSync(target)) throw new Error('工作区已有同名压缩版，未覆盖。')
  const encoder = await runtime.resolveExecutable(process.env.DSH_FFMPEG_PATH ?? 'ffmpeg', undefined, signal)
  const audio = original.audio ? 96 : 0
  let bitrate = Math.floor(cap * 0.94 * 8 / original.duration / 1000 - audio)
  const folder = await mkdtemp(join(cwd, '.muse-compress-'))
  try {
    for (const attempts of [1, 2]) {
      if (bitrate < 100) throw new Error('目标过小，无法在保留完整时长和音频的情况下压缩，请提高大小上限。')
      const file = join(folder, `${attempts}.mp4`)
      const edge = bitrate >= 1800 ? 1440 : bitrate >= 600 ? 1080 : 720
      const short = Math.max(2, Math.floor(Math.min(edge, original.width, original.height) / 2) * 2)
      const scale = `scale='if(gte(iw,ih),-2,${short})':'if(gte(iw,ih),${short},-2)'`
      await run([encoder, '-nostdin', '-n', ...local, '-i', input, '-map', '0:V:0', '-map', '0:a:0?',
        '-map_metadata', '-1', '-map_chapters', '-1', '-vf', scale,
        '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-b:v', `${bitrate}k`,
        '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', file])
      const { size } = await stat(file)
      if (size > cap) {
        bitrate = Math.floor((bitrate + audio) * cap / size * 0.88 - audio)
        continue
      }
      const result = await inspect(file)
      if (Math.abs(original.duration - result.duration) > 0.15 || original.audio !== result.audio) {
        throw new Error('视频时长或音轨不匹配，未交付。')
      }
      signal.throwIfAborted()
      try { await link(file, target) }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') throw new Error('工作区已有同名压缩版，未覆盖。')
        throw error
      }
      return { path: target, bytes: size, attempts }
    }
    throw new Error('补压后仍超限，未交付，请提高大小上限。')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * Register local compression for recording delivery.
 * @param ctx - Desktop tool scope.
 */
export function registerVideoCompression(ctx: Context): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'video_compress',
    description: '压缩本地 MP4/MOV 视频、AI 制作证明录屏到指定 MB。优先用本工具，不写临时脚本、不做多组参数比较。'
      + '保留完整时长和首条音轨，达标即用 present 交付返回路径，不再抽帧或重压。已达标的 MP4 返回原文件。',
    parameters: {
      input: { type: 'string', required: true, description: '用户指定的本地 MP4 或 MOV 路径。' },
      max_mb: { type: 'number', description: '大小上限，十进制 MB，默认 9.5。' },
    },
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    async execute(args, { agent, signal }) {
      const policy = ctx.get('sandboxPolicy')
      if (!agent || !policy) throw new Error('需要有工作区的桌面会话。')
      const { mode, workspaceRoot } = policy.resolve({ session: agent.session })
      const cwd = await realpath(workspaceRoot)
      const input = await realpath(resolve(cwd, args.input))
      if (mode === 'read-only' || mode !== 'danger-full-access' && !within(cwd, input)
        || policy.getProtectedWriteRoots().some(root => within(root, cwd))) throw new Error('请使用可写工作区中的本地视频。')
      return compressRecording(ctx.subprocess, input, cwd, args.max_mb ?? 9.5,
        AbortSignal.any([signal, AbortSignal.timeout(600_000)]))
    },
  })), 'video-compress:tool')
}
