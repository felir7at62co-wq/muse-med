/** Cordis plugin exposing deterministic short-drama BGM preview, composition, and verification. */

import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { BGM_LICENSE_RECORD_TOOL_SCHEMA, LICENSE_INFO_TOOL_SCHEMA } from '@deepseek-ai/dsh-bgm-license-info'
import { runDramaBgm } from './compose.ts'
import { createSubprocessChannel } from './media.ts'
import { DEFAULT_BGM_BATCH_POLICY } from './plan.ts'

export { runDramaBgm } from './compose.ts'
export type { DramaBgmArguments, DramaBgmReport } from './types.ts'

/** Cordis plugin identity. */
export const name = 'tool-bgm-compose'

/** Required registries and the provider-managed process service. */
export const inject = ['tools', 'subprocess']

/** Deployment-varying executable, subprocess limits, and batch policy. */
export interface Config {
  /** Largest source-window gain in dB; default 9, negative values require attenuation. */
  readonly maxSourceGainDb?: number
  /** Optional integrated loudness target for each adopted music window, before fades. */
  readonly targetLufs?: number
  /** Advisory adjacent emotion-distance ceiling; default 3. */
  readonly maxEmotionStep?: number
  /** Advisory adjacent tag-set overlap minimum; default 0.2. */
  readonly minTagOverlap?: number
  /** FFmpeg executable or command name. */
  readonly ffmpegPath?: string
  /** ffprobe executable or command name. */
  readonly ffprobePath?: string
  /** Maximum duration of one media command. */
  readonly commandTimeoutMs?: number
  /** Provider termination grace. */
  readonly terminationGraceMs?: number
  /** Collected output cap for each process stream. */
  readonly outputMaxBytes?: number
  /** Suggested distinct tracks per episode with music. */
  readonly minTracksPerEpisode?: number
  /** Episodes one track may appear in across a batch. */
  readonly maxEpisodesPerTrack?: number
  /** Suggested tracks not reused by other batch episodes. */
  readonly freshTracksPerEpisode?: number
  /** Seconds a cut may sit away from a package boundary. */
  readonly boundaryToleranceSeconds?: number
}

/** Validate and default plugin configuration. */
export const Config: z<Config> = z.object({
  maxSourceGainDb: z.number().min(-120).max(9).default(9),
  targetLufs: z.number().min(-70).max(0),
  maxEmotionStep: z.number().min(0).max(16).default(3),
  minTagOverlap: z.number().min(0).max(1).default(0.2),
  ffmpegPath: z.string().default('ffmpeg'),
  ffprobePath: z.string().default('ffprobe'),
  commandTimeoutMs: z.number().min(1).max(3_600_000).default(300_000),
  terminationGraceMs: z.number().min(1).max(60_000).default(5_000),
  outputMaxBytes: z.number().min(1).max(67_108_864).default(1_048_576),
  minTracksPerEpisode: z.number().min(1).max(64).default(DEFAULT_BGM_BATCH_POLICY.minTracksPerEpisode),
  maxEpisodesPerTrack: z.number().min(1).max(64).default(DEFAULT_BGM_BATCH_POLICY.maxEpisodesPerTrack),
  freshTracksPerEpisode: z.number().min(0).max(64).default(DEFAULT_BGM_BATCH_POLICY.freshTracksPerEpisode),
  boundaryToleranceSeconds: z.number().min(0).max(10)
    .default(DEFAULT_BGM_BATCH_POLICY.boundaryToleranceSeconds),
})

const SegmentSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    tags: { type: 'array', items: { type: 'string' }, description: '本段实际候选的音频/情绪标签。' },
    story_context: { type: 'string', description: '实际情节推进与音乐目的。' },
    dialogue_context: { type: 'string', description: '人物对白实际含义，含反讽、隐瞒或无对白状态。' },
    transition_reason: { type: 'string', description: '明确剧情转折支持较大音乐变化的依据。' },
    track: { type: 'string', required: true, description: '计划里的曲目名。' },
    source: { type: 'string', required: true, description: '源曲绝对路径。' },
    track_id: { type: 'string', description: '计划可选：曲库稳定曲目 ID。' },
    license_info: { ...LICENSE_INFO_TOOL_SCHEMA, required: true },
    source_sha256: { type: 'string', required: true, description: '实际源文件 SHA-256。' },
    start_seconds: { type: 'number', required: true, description: '正文时间线起点。' },
    end_seconds: { type: 'number', required: true, description: '正文时间线终点。' },
    reason: { type: 'string', required: true, description: 'Agent 记录的剧情选曲理由。' },
    input_duration_seconds: { type: 'number', required: true, description: '交叉淡化前消耗的源曲长度。' },
    source_start_seconds: { type: 'number', required: true, description: '源曲实际起播点。' },
    source_start_kind: { type: 'string', required: true, enum: ['explicit', 'onset'],
      description: 'explicit=计划指定；onset=在 1–5 秒窗口检测首个可听起音。' },
    source_mean_db: { type: 'number', required: true, description: '源窗口实测平均响度。' },
    applied_gain_db: { type: 'number', required: true, description: '实际源曲增益，受部署 maxSourceGainDb 限制；负值表示相对源曲衰减。' },
    valence: { type: 'number', description: '计划可选：bgm_match 返回的实际愉悦度。' },
    arousal: { type: 'number', description: '计划可选：bgm_match 返回的实际能量。' },
  },
} as const

const RESULT_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    method: { type: 'string', required: true, enum: ['preview', 'compose', 'verify'] },
    music_decision: { type: 'string', enum: ['music', 'none'], description: '计划明确声明的配乐决定；省略为旧连续计划。' },
    decision_reason: { type: 'string', description: '明确配乐决定的理由。' },
    status: { type: 'string', enum: ['no_added_music'], description: '不加配乐：未生成、未验证任何 WAV。' },
    preview_notice: { type: 'string', description: 'preview 是 JSON 计划检查，实际试听使用 drama_render.audio_preview。' },
    intended_use: { type: 'string', required: true, enum: ['commercial', 'non_commercial', 'unknown'],
      description: '计划声明的发行用途；未声明为 unknown。' },
    license_records: { type: 'array', required: true, items: BGM_LICENSE_RECORD_TOOL_SCHEMA,
      description: '选定曲目的音频许可声明与用途风险；三种方法都保留，verify 不核验源曲或法律授权。' },
    episode: { type: 'string', required: true },
    project: { type: 'string', required: true },
    plan: { type: 'string', required: true },
    timeline: { type: 'string', required: true },
    output: { type: 'string', required: true },
    report: { type: 'string', required: true },
    body_duration_seconds: { type: 'number', required: true },
    crossfade_seconds: { type: 'number', required: true },
    segments: { type: 'array', required: true, items: SegmentSchema },
    repeated_sequence_episodes: { type: 'array', required: true, items: { type: 'string' } },
    batch_episodes: { type: 'array', required: true, items: { type: 'string' },
      description: '本批参与跨集复用核对的集号（来自计划同目录的全部计划文件）。' },
    policy_findings: { type: 'array', required: true,
      description: '选曲与切点建议，每条含规则号、现状和建议；允许保留合适曲目或无配乐，不拦截调用。',
      items: { type: 'object', additionalProperties: false, properties: {
        rule: { type: 'string', required: true, description: '规则号：R1 曲目数、R2 集内重复、R3 单曲集数、R4 新曲、R5 切点、R6 相邻音乐情绪/标签跳变、R7 相邻两集重复配乐。' },
        detail: { type: 'string', required: true, description: '这条规则现在违反成什么样。' },
        fix: { type: 'string', required: true, description: '可考虑的调整，不是交付门禁。' },
      } } },
    media: {
      type: 'object', required: true, additionalProperties: false,
      properties: {
        codec: { type: 'string', required: true },
        sample_rate: { type: 'integer', required: true },
        channels: { type: 'integer', required: true },
        duration_seconds: { type: 'number', required: true },
        size_bytes: { type: 'integer', required: true },
        sha256: { type: 'string', required: true },
      },
    },
  },
} as const

function description(targetLufs?: number): string {
  const measurement = targetLufs === undefined
    ? '测量源窗口平均响度，按目标 -17.5 dB 计算增益'
    : `测量实际选用片段的综合响度和真峰值，按 ${String(targetLufs)} LUFS 计算增益并保留 1.5 dB 真峰余量`
  return '短剧整集 BGM 合成工具；只执行 Agent 已确认的 episodes/segments 计划，不选曲、不替代试听。'
    + '可先用 bgm_match 获取带实测愉悦度/能量的候选，再由 Agent 按剧情选择曲目、切点和理由并写入计划。'
    + '计划可声明 music_decision=music 或 none，并记录 decision_reason；none 必须 segments=[]，不读取源曲，不生成或验证 WAV，返回 status=no_added_music。'
    + 'music 允许单曲及部分场景留白；省略决定保持旧连续覆盖计划。留白不会加入音乐，也不跨留白交叉淡化。'
    + 'preview=JSON 计划检查，不是试听：验证时间线与来源，检测 1–5 秒内的起音，' + measurement + '并受部署 maxSourceGainDb 限制，不写正式产物。'
    + '计划段落记录 story_context、dialogue_context、tags 及实测 valence/arousal；结合前后情节和对白实际含义选曲，R6 复核相接段落的情绪距离和标签重叠。无依据的大跳变优先延续原曲或用相近片段，不每镜换曲，不把缺元数据当衔接已通过。'
    + 'R7 提醒编号相邻两集重复同曲，优先用符合剧情与衔接的替代曲；确需跨集延续时可保留并在 reason 记录剧情依据，不要求提示清零。曲库 ID 或音频 SHA 相同视为同曲，旧计划缺身份时按源路径比较。'
    + '实际试听用 drama_render.audio_preview，并将同一混音配置用于正式 render；不要把 JSON 预检当听感通过。'
    + 'compose=按计划截取源曲，以计划 crossfade_seconds（默认 1.5 秒）交叉淡化，首尾淡入淡出，输出 48kHz 双声道 pcm_s16le WAV；'
    + '先在同目录暂存并 ffprobe 回读，整批成功后才无覆盖发布 WAV 与 generation.json，失败会清理暂存文件。'
    + 'verify=只回读已有 WAV 的编码、采样率、声道、时长、大小和 SHA-256，不读取源曲、不重写文件，segments 为空。'
    + '跨集复用与切点建议以 policy_findings 返回，不拦截调用，不要求为了数量或新鲜度硬配音乐：'
    + '默认建议有乐集至少 1 首（R1）、检查集内重复（R2）、整批单曲超过 2 集时复核（R3）、'
    + '不要求每集新曲（R4）、切点建议靠近镜头包边界（R5，容差 0.05 秒）；none 不参与这些建议。'
    + '批次 = 计划文件所在目录里所有含 episodes 数组的 JSON（通常 episodes/segments/*.json），'
    + '因此同目录放不相关的 JSON 没关系，但读不动的文件会直接报错；返回的 batch_episodes 就是本次核对过的集号。'
    + 'R2–R4 按解析后的绝对 source 路径核对，track 只当展示名；R7 优先核对稳定曲库 ID 或音频 SHA。'
    + '阈值是部署配置项（minTracksPerEpisode、maxEpisodesPerTrack、freshTracksPerEpisode、boundaryToleranceSeconds）。'
    + 'timeline、plan、output 的相对路径都以 project 为基准，不使用进程 cwd；跨工具调用优先传上一步返回的绝对路径。'
    + 'compose 返回的绝对 output 传给 drama_render.bgm，返回的绝对 plan 传给 drama_render.bgm_plan。'
    + 'episodes 可声明 intended_use=商业 commercial、非商业 non_commercial 或 unknown；segments 可保留 track_id 和 license_info。'
    + '许可缺失返回 unknown；许可事实与用途风险随结果和 generation.json 保留，不认证版权，也不因风险阻止合成。'
    + '本工具不依赖 bgm_match；bgm_match 的 m-a-p/MERT-v1-95M 骨干采用 CC-BY-NC-4.0，仅限非商业用途，只要使用其候选就必须遵守。'
}

/**
 * Register the `drama_bgm` model tool.
 * @param ctx - Host context carrying tool and subprocess services.
 * @param config - Deployment executable and subprocess limits.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const resolvedConfig = Config(config) as Required<Omit<Config, 'targetLufs'>> & Pick<Config, 'targetLufs'>
  ctx.tools.register(defineTool({
    name: 'drama_bgm',
    description: description(resolvedConfig.targetLufs) + `本实例每段源曲增益上限为 ${String(resolvedConfig.maxSourceGainDb)} dB；后续混音不得补回所需衰减。`,
    parameters: {
      method: { type: 'string', required: true, enum: ['preview', 'compose', 'verify'],
        description: 'preview=预检且不发布；compose=合成并无覆盖发布；verify=核验已有 WAV。' },
      project: { type: 'string', required: true, description: '短剧项目根目录。' },
      episode: { type: 'integer', required: true, description: '正整数集号，内部补成两位。' },
      timeline: { type: 'string', required: true,
        description: '项目内时间线 JSON，必须含 body_end，通常为 editing/<集>-timeline.json；相对路径以 project 为基准。' },
      plan: { type: 'string', required: true,
        description: '项目内 episodes/segments BGM 计划 JSON；用 write 创建时把 file_path 写成项目内绝对路径，'
          + '并把 write 返回的绝对 path 原样传入；相对路径以 project 为基准。music_decision=music 可单曲或留白；'
          + 'none 配合 decision_reason 和 segments=[] 表示不加配乐；省略决定须连续覆盖。policy_findings 仅为可审查建议。' },
      output: { type: 'string', description: '项目内 WAV 路径；相对路径以 project 为基准，省略为 audio/bgm/<集>.wav。' },
    },
    output: {
      schema: RESULT_SCHEMA,
      render: (_args, value): ContentBlock[] => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: async (args, exec) => await runDramaBgm(args, {
      maxSourceGainDb: resolvedConfig.maxSourceGainDb,
      ...(resolvedConfig.targetLufs === undefined ? {} : { targetLufs: resolvedConfig.targetLufs }),
      ffmpegPath: resolvedConfig.ffmpegPath,
      ffprobePath: resolvedConfig.ffprobePath,
      channel: createSubprocessChannel(
        ctx.subprocess,
        resolve(args.project),
        resolvedConfig.commandTimeoutMs,
        resolvedConfig.terminationGraceMs,
        resolvedConfig.outputMaxBytes,
      ),
      signal: exec.signal,
      policy: {
        maxEmotionStep: resolvedConfig.maxEmotionStep,
        minTagOverlap: resolvedConfig.minTagOverlap,
        minTracksPerEpisode: resolvedConfig.minTracksPerEpisode,
        maxEpisodesPerTrack: resolvedConfig.maxEpisodesPerTrack,
        freshTracksPerEpisode: resolvedConfig.freshTracksPerEpisode,
        boundaryToleranceSeconds: resolvedConfig.boundaryToleranceSeconds,
      },
    }),
  }))
}
