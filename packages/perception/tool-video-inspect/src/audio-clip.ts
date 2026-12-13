/** Bounded source-audio playback files; this module never submits speech or model requests. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { pcmWavDuration } from '@deepseek-ai/dsh-util-values'
import { probeVideo, runMedia } from './media.ts'
import type { Config } from './index.ts'

type ClipFailure = 'VIDEO_AUDIO_CLIP_SOURCE_CHANGED' | 'VIDEO_AUDIO_CLIP_NO_AUDIO'
  | 'VIDEO_AUDIO_CLIP_FORMAT' | 'VIDEO_AUDIO_CLIP_EMPTY' | 'VIDEO_AUDIO_CLIP_FAILED'

function failure(code: ClipFailure, message: string, cause?: unknown): HarnessError {
  return new HarnessError(message, code, cause === undefined ? undefined : { cause })
}

/** Finalize the RIFF lengths left open by FFmpeg's bounded, bitexact PCM pipe. */
function playbackWav(input: Uint8Array) {
  const bytes = Buffer.from(input)
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 16) !== 'WAVEfmt '
    || bytes.readUInt32LE(16) !== 16 || bytes.toString('ascii', 36, 40) !== 'data') {
    throw failure('VIDEO_AUDIO_CLIP_FORMAT', '无法保留完整的单声道或双声道 PCM 回听片段，请核对原片音轨。')
  }
  const wav = bytes
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.writeUInt32LE(wav.length - 44, 40)
  const duration = pcmWavDuration(wav)
  if (wav.length === 44) throw failure('VIDEO_AUDIO_CLIP_EMPTY', '所选范围没有可提取的音频样本；这不能证明原片静音。')
  if (duration === undefined) throw failure('VIDEO_AUDIO_CLIP_FORMAT', '回听片段不是完整的单声道或双声道 PCM 音频。')
  return { wav, duration, channels: wav.readUInt16LE(22), sampleRate: wav.readUInt32LE(24) }
}

/**
 * Register source playback extraction under the video's existing ownership and filesystem policy.
 * @param ctx - Scoped tools, filesystem, media processes and durable attachment store.
 * @param config - Deployment limits for the source, interval and complete WAV bytes.
 * @param run - Existing slot, cancellation and plugin-unload owner.
 */
export function applyAudioClip(ctx: Context, config: Config,
  run: <T>(exec: ToolExecution, operation: (signal: AbortSignal) => Promise<T>) => Promise<T>): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'video_audio_clip',
    description: '从当前有权读取的原视频第一条音轨提取一个原声片段，返回可回听的 WAV、来源版本、实际声音起止和摘要。'
      + '仅供回听，未听到；不调用 ASR 或音频模型，不发出付费请求，也不判定声源、次数或因果。',
    parameters: {
      file_path: { type: 'string', required: true, description: '原视频路径。' },
      start_seconds: { type: 'number', required: true, description: '原片时间轴开始秒数，包含该时刻；须非负。' },
      end_seconds: { type: 'number', required: true,
        description: `原片时间轴结束秒数，不含该时刻；范围须在片内且不超过 ${config.maxAudioClipSeconds} 秒。` },
      source_version: { type: 'string', description: '已知的来源版本；提供时须与当前原片一致。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        status: { type: 'string', enum: ['replay_only'], required: true },
        listening_verified: { type: 'boolean', required: true }, paid_request: { type: 'boolean', required: true },
        source_path: { type: 'string', required: true }, source_version: { type: 'string', required: true },
        requested_start_seconds: { type: 'number', required: true }, requested_end_seconds: { type: 'number', required: true },
        audio_start_seconds: { type: 'number', required: true }, audio_end_seconds: { type: 'number', required: true },
        duration_seconds: { type: 'number', required: true }, sample_rate: { type: 'integer', required: true },
        channels: { type: 'integer', required: true }, sha256: { type: 'string', required: true },
        wav: { type: 'object', additionalProperties: false, required: true, properties: {
          attachmentId: { type: 'string', required: true }, name: { type: 'string', required: true }, bytes: { type: 'integer', required: true },
        } },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value)
        + '\n仅供回听，未听到。此文件不会作为音频输入送给当前模型。' },
      { type: 'file', attachment: { ...value.wav, attachmentId: AttachmentId(value.wav.attachmentId) } }],
      presentationMeta: (_args, value) => ({ path: value.source_path, sourceVersion: value.source_version,
        startSeconds: value.audio_start_seconds, endSeconds: value.audio_end_seconds, listeningVerified: false, paidRequest: false }),
    },
    presentCall: args => ({ card: 'generic', title: 'video_audio_clip', kind: 'read', locations: [{ path: args.file_path }] }),
    isConcurrencySafe: () => true,
    execute: (args, exec) => run(exec, async (signal) => {
      const start = args.start_seconds, end = args.end_seconds
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end - start > config.maxAudioClipSeconds) {
        throw new ToolArgsError([`请给出非负起点和更晚的终点，片段不超过 ${config.maxAudioClipSeconds} 秒。`])
      }
      const policy = ctx.sandboxPolicy.resolve(exec.agent ? { session: exec.agent.session } : {})
      const target = await ctx.fs.resolve(args.file_path, { cwd: policy.workspaceRoot, signal })
      const info = await ctx.fs.stat(target, signal)
      if (info?.type !== 'file' || info.size === undefined || info.size > config.maxSourceBytes) {
        throw new ToolArgsError(['原视频须为容量限制内可读的普通文件。'])
      }
      const unchanged = async () => {
        await ctx.fs.readByteRange(target, { offset: 0, length: 1 }, signal)
        if ((await ctx.fs.stat(target, signal))?.version !== info.version) {
          throw failure('VIDEO_AUDIO_CLIP_SOURCE_CHANGED', '原视频版本已变，请核对当前来源后重新提取。')
        }
      }
      await unchanged()
      if (args.source_version !== undefined && args.source_version !== info.version) {
        throw failure('VIDEO_AUDIO_CLIP_SOURCE_CHANGED', '所选来源版本与当前原视频不同，请先回读当前版本。')
      }
      try {
        const source = ctx.fs.processPath(target)
        const metadata = await probeVideo(ctx, config.ffprobePath, source, policy, signal,
          { timeoutMs: config.commandTimeoutMs, graceMs: config.graceMs })
        if (!metadata.has_audio) throw failure('VIDEO_AUDIO_CLIP_NO_AUDIO', '原视频没有可提取的音轨；未进行听音判断。')
        if (end > metadata.duration_seconds) throw new ToolArgsError(['所选终点超出原视频时长，请缩小范围。'])
        const ffmpeg = await ctx.subprocess.resolveExecutable(config.ffmpegPath, undefined, signal)
        const filter = `[0:a:0]atrim=start=${start}:end=${end},asplit=2[clip][proof];`
          + '[proof]atrim=end_sample=1,ashowinfo,anullsink'
        const decoded = await runMedia(ctx, [ffmpeg, '-nostdin', '-hide_banner', '-v', 'info', '-xerror',
          '-protocol_whitelist', 'file,pipe', '-ss', String(start), '-copyts', '-i', source,
          '-filter_complex', filter, '-map', '[clip]', '-vn', '-sn', '-dn', '-c:a', 'pcm_s16le', '-ar', '48000',
          '-map_metadata', '-1', '-bitexact', '-f', 'wav', 'pipe:1'], policy, signal,
        { timeoutMs: config.commandTimeoutMs, maxBytes: config.maxAudioClipBytes, graceMs: config.graceMs })
        const playback = playbackWav(decoded.bytes)
        const first = /ashowinfo[^\n]*\bpts_time:([\d.e+-]+)/u.exec(decoded.diagnostic)
        const audioStart = first === null ? NaN : Number(first[1]), audioEnd = audioStart + playback.duration
        if (!Number.isFinite(audioStart) || audioStart < start - 1 / playback.sampleRate || audioEnd > end + 1 / playback.sampleRate) {
          throw failure('VIDEO_AUDIO_CLIP_FORMAT', '无法核实所选原片时间范围内的完整音频，请保留未听状态。')
        }
        await unchanged()
        const sha256 = createHash('sha256').update(playback.wav).digest('hex')
        const wav = await ctx.attachments.saveFile({ data: playback.wav, name: `source-audio-${sha256.slice(0, 16)}.wav` })
        signal.throwIfAborted()
        await unchanged()
        return { status: 'replay_only' as const, listening_verified: false, paid_request: false,
          source_path: target.displayPath, source_version: info.version,
          requested_start_seconds: start, requested_end_seconds: end, audio_start_seconds: audioStart,
          audio_end_seconds: audioEnd, duration_seconds: playback.duration, sample_rate: playback.sampleRate,
          channels: playback.channels, sha256, wav }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof HarnessError) throw error
        throw failure('VIDEO_AUDIO_CLIP_FAILED', '原声片段未生成，请检查媒体解码与容量限制；本次未调用音频模型。', error)
      }
    }),
  })))
}
