/** Read-only episode checks for native exports and videos assembled by scripts. */
import { relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { FsError } from '@deepseek-ai/dsh-fs'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-subprocess'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type InferArgs, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { productionReader } from './production-check-files.ts'
import { productionStatus, verifyProductionMedia } from './production-media.ts'
import { checkShortDramaSources } from './short-drama-delivery.ts'

const parameters = {
  file: { type: 'string', required: true, description: '当前工作区已导出的 MP4 或 MOV 成片路径。' },
  source_record: { type: 'string', description: '渲染生成的 .source-record.json。无记录时保留原片待核。' },
  sources: {
    type: 'array', description: '按选片顺序提供镜头号及选定的 MP4 或 MOV 原片路径，独立于渲染记录。',
    items: { type: 'object', additionalProperties: false,
      properties: { shot: { type: 'integer', required: true }, file: { type: 'string', required: true } } },
  },
  subtitles: { type: 'string', description: '本集应使用的 SRT 或 ASS 字幕文件。' },
  ending_effect: { type: 'string', description: '片尾画面特效参考视频。' },
  ending_audio: { type: 'string', description: '片尾音效参考文件。' },
  music: { type: 'array', items: { type: 'string' }, description: '按播放顺序提供 1–8 段完整配乐参考文件。' },
  expected_music_count: { type: 'integer', description: '制作要求或已确定的剪辑方案中的配乐段数（1–8）。请独立于现有参考文件确认，未知时留空。' },
  ending_seconds: { type: 'number', description: '约定的片尾定格秒数（0.5–15）。仅交正文填 0，未知留空待核。' },
} as const

const text = { type: 'string', required: true } as const
const number = { type: 'number', required: true } as const
const status = { ...text, enum: ['pass', 'fail', 'review'] } as const
const schema = {
  type: 'object', additionalProperties: false, properties: {
    status, turn: { type: 'integer', required: true }, callId: text, file: text, sha256: text,
    durationMs: number, width: number, height: number, endingSeconds: { type: 'number' },
    references: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
      properties: { role: text, file: text, sha256: text } } },
    checks: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
      properties: { id: text, status, evidence: text, advice: text } } },
    manualReview: { type: 'array', required: true, items: { type: 'string' } },
    next: text,
  },
} as const

type Decoders = { readonly ffmpeg: string; readonly ffprobe: string }

async function check(ctx: Context, programs: Decoders, args: InferArgs<typeof parameters>, exec: ToolRunContext, signal: AbortSignal) {
  signal.throwIfAborted()
  if (Object.keys(args).some(key => !Object.hasOwn(parameters, key))) throw new ToolArgsError(['请只提供成片、参考文件、配乐段数和片尾时长。'])
  const endingSeconds = args.ending_seconds
  const selection = args.sources ?? []
  if (selection.length > 256 || selection.some(item => !Number.isSafeInteger(item.shot) || item.shot <= 0)
    || new Set(selection.map(item => item.shot)).size !== selection.length) {
    throw new ToolArgsError(['每次最多核对 256 个镜头，镜头号须为不重复的正整数。'])
  }
  const count = args.expected_music_count
  if (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > 8)) {
    throw new ToolArgsError(['预期配乐段数须为 1–8 的整数，未知时留空。'])
  }
  if (endingSeconds !== undefined && endingSeconds !== 0 && (!Number.isFinite(endingSeconds) || endingSeconds < 0.5 || endingSeconds > 15)
    || endingSeconds === 0 && (args.ending_audio !== undefined || args.ending_effect !== undefined)
    || args.music !== undefined && (args.music.length < 1 || args.music.length > 8)) {
    throw new ToolArgsError(['片尾时长应为 0.5–15 秒，仅正文填 0 且不传片尾参考。配乐可省略或提供 1–8 段。'])
  }
  const agent = exec.agent
  if (!agent?.session.header.cwd || ctx.agents.get(agent.id) !== agent) {
    throw new ToolContextUnavailableError('production_check 需要当前会话的本地工作区。')
  }
  const session = agent.session
  const turn = ctx.agents.turnBoundaryOf(session)
  if (turn.openTurnStartSeq === null) throw new ToolContextUnavailableError('请在当前回合内调用 production_check。')
  const workspace = () => ctx.sandboxPolicy.resolve({ session }).workspaceRoot
  const cwd = () => ctx.get('workingDirectory')?.get(session) ?? workspace()
  const original = workspace()
  const base = cwd()
  const assertCurrent = () => {
    signal.throwIfAborted()
    if (ctx.agents.get(agent.id) !== agent || ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== turn.openTurnStartSeq
      || workspace() !== original || cwd() !== base) {
      throw new ToolContextUnavailableError('回合或工作区已变更。请在当前会话重新核验。')
    }
  }
  const { read, root, files } = await productionReader(ctx.fs, original, base, signal, assertCurrent)
  const path = async (name: string, role: string) => (await read(name, role)).path
  const file = await path(args.file, 'film')
  const subtitles = args.subtitles === undefined ? undefined : await path(args.subtitles, 'subtitles')
  const endingEffect = args.ending_effect === undefined ? undefined : await path(args.ending_effect, 'effect')
  const endingAudio = args.ending_audio === undefined ? undefined : await path(args.ending_audio, 'sound')
  const music: string[] = []
  for (const name of args.music ?? []) music.push(await path(name, 'music-' + String(music.length + 1)))
  const decodedReferences = files.slice(1)
  const record = args.source_record === undefined ? undefined : (await read(args.source_record, 'source-record')).record
  const selected = []
  for (const { file: name, shot } of selection) selected.push({ shot, sha256: (await read(name, `shot-${shot}`)).sha256 })
  assertCurrent()
  const ffmpeg = await ctx.subprocess.resolveExecutable(programs.ffmpeg, undefined, signal)
  const ffprobe = await ctx.subprocess.resolveExecutable(programs.ffprobe, undefined, signal)
  assertCurrent()
  const timing = endingSeconds === undefined ? {} : { endingSeconds }
  const report = await verifyProductionMedia({ root, file, ffmpeg, ffprobe, ...timing, signal,
    ...(count === undefined ? {} : { expectedMusicCount: count }),
    ...(subtitles === undefined ? {} : { subtitles }), ...(endingEffect === undefined ? {} : { endingEffect }),
    ...(endingAudio === undefined ? {} : { endingAudio }), ...(music.length ? { music } : {}) })
  assertCurrent()
  for (const input of files) await input.assertCurrent()
  if (report.sha256 !== files[0]?.sha256 || report.references.length !== decodedReferences.length
    || decodedReferences.some((input, i) => report.references[i]?.role !== input.role || report.references[i].sha256 !== input.sha256)) {
    throw new FsError('解码的文件与获准读取的版本不同，请检查成片和参考文件后重新核验。', 'FS_STALE_VERSION')
  }
  assertCurrent()
  const checks = [...report.checks, { id: 'sources', ...checkShortDramaSources(record, report.sha256, selected),
    advice: '对照选片记录逐镜查看成片。来源摘要仅核对文件版本，不能证明剪辑内容。' }]
  const verdict = productionStatus(checks)
  return {
    ...report, status: verdict, turn: turn.lastTurn, callId: exec.callId, file: relative(root, file), ...timing,
    references: files.slice(1).map(input => ({ role: input.role, file: relative(root, input.path), sha256: input.sha256 })),
    checks, manualReview: [...report.manualReview],
    next: verdict === 'fail' ? '按失败项修正，重新核验当前交付文件。'
      : verdict === 'review' ? '补齐待核项的参考材料后重验，仍存疑的项目需人工核对。'
        : '本次技术检查通过。仍需逐项人工核对，文件变更后须重验。',
  }
}

/**
 * Register the check only with Host-selected decoders. Disposal cancels and awaits active checks.
 * @param ctx - Desktop scope with native tools, Agent, filesystem, sandbox policy and subprocess services.
 * @param programs - Trusted Host decoder settings shared by the export and verification tools.
 */
export function registerProductionCheck(ctx: Context, programs: Decoders): void {
  ctx.effect(() => {
    const lifetime = new AbortController()
    const active = new Set<Promise<unknown>>()
    const unregister = ctx.tools.register(defineTool({
      name: 'production_check',
      description: '只读核验原生工具或脚本导出的本地成片。按工作区内的参考文件比对原片记录、字幕、配乐和约定片尾的画面与音效。缺证据标待核，另须实看实听。文件变更后重验。',
      parameters,
      output: { schema, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
      finalizeContent(_exec, result) {
        if (!result.isError || result.error.info?.name === 'AbortError') return undefined
        return [...result.content, { type: 'text', text: '成片待核（review）。本次未取得有效结论，确认权限并解决问题后再核验。' }]
      },
      async execute(args, exec) {
        const signal = AbortSignal.any([exec.signal, lifetime.signal])
        const operation = check(ctx, programs, args, exec, signal)
        active.add(operation)
        try {
          return await operation
        } catch (error) {
          signal.throwIfAborted()
          if (error instanceof HarnessError) throw error
          throw new HarnessError('请检查本地文件的读取权限和解码器。', 'MEDIA_REVIEW_INPUT', { cause: error })
        } finally {
          active.delete(operation)
        }
      },
    }))
    return async () => {
      unregister()
      lifetime.abort(new ToolContextUnavailableError('production_check 已卸载，未完成的核验须重做。'))
      await Promise.allSettled(active)
    }
  }, 'production-check:tool')
}
