/**
 * `episode_subtitles` call handling: argument checks, the per-root build lock, review paging and decisions, and the
 * compact results the model reads.
 */
import { mkdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { createMediaToolkit, type MediaToolkit } from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import type { AudioAccount, AudioMediaOperations } from '@deepseek-ai/dsh-tool-audio-transcribe/runner'
import { buildEpisodes, readDecisions, readReview, writeDecisions, type BuildOutcome, type EpisodeReviewItem } from './build.ts'
import { HashCache } from './hash-cache.ts'
import { localSource } from './shots.ts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { UploadApproval } from './approval.ts'
import type { DecisionAction, EpisodeSourceKind, SubtitleRules, TranscriptionMode } from './types.ts'

/** A JSON object result. */
export type JsonObject = { [key: string]: JsonValue }

/** Model arguments of one call. */
export interface EpisodeSubtitlesArgs {
  readonly method?: 'build' | 'review' | undefined
  readonly source: EpisodeSourceKind
  readonly project: string
  readonly episodes: readonly number[]
  /** Omitted uses cached shot transcripts only. */
  readonly transcription?: TranscriptionMode | undefined
  readonly wait_seconds?: number | undefined
  readonly decisions?: readonly { readonly id: string; readonly action: DecisionAction }[] | undefined
  readonly offset?: number | undefined
}

/** Deployment settings the call handler reads. */
export interface EpisodeSubtitlesSettings {
  /** FFmpeg executable that decodes shot speech for packing and staging. */
  readonly ffmpegPath: string
  /** ffprobe executable that measures shot and pack durations. */
  readonly ffprobePath: string
  /** Longest packed upload in seconds, silence included; at most the transcription chunk, so a pack is never split. */
  readonly packSeconds: number
  /** Digital silence after each shot in a pack, in seconds. */
  readonly gapSeconds: number
  /** Most episodes one call accepts. */
  readonly maxEpisodes: number
  /** Review items per page. */
  readonly reviewPageSize: number
  /** Deadline of one probe or extraction command, in milliseconds. */
  readonly commandTimeoutMs: number
  /** Longest pack the transcription runner accepts, in seconds. */
  readonly maxDurationSeconds: number
  /** Largest staged pack, in bytes. */
  readonly maxAudioBytes: number
  /** Delay between read-only queries of a pending pack, in milliseconds. */
  readonly pollIntervalMs: number
  /** Accepted for existing profiles. An approved batch always makes a single attempt per upload. */
  readonly uploadRetryBudgetMs: number
  /** Maximum packs covered by one priced approval. */
  readonly maxBatchInputs: number
  /** How long a call waits for another build of the same root, in milliseconds. */
  readonly lockWaitMs: number
}

/** Services of one call. */
export interface EpisodeSubtitlesServices {
  readonly account: AudioAccount
  /** Only an interactive host can grant a new batch. Without one, reuse and inspection remain available. */
  readonly approval?: UploadApproval | undefined
  readonly rules: SubtitleRules
  /** Session workspace; relative project paths resolve against it. */
  readonly cwd: string | undefined
  /** Ends `wait_seconds` early, normally when the user sends a message; cloud transcription keeps running. */
  readonly release?: AbortSignal | undefined
  /** Deterministic media replacements in tests; production uses FFmpeg and ffprobe from the settings. */
  readonly media?: {
    readonly runner?: AudioMediaOperations
    readonly extractPcm?: (source: string, target: string, signal?: AbortSignal) => Promise<void>
    readonly toolkit?: MediaToolkit
  }
}

/** A suggested next call. */
type NextCall = { readonly tool: 'episode_subtitles' | 'jianying_draft'; readonly args: JsonObject }

const LIST_LIMIT = 10

/** Added to a waiting build whose wait a user message ended early. */
const USER_MESSAGE_RELEASED_NOTE = '用户发来了新消息，本次等待已提前结束；云转写仍在进行，已提交的音频不会重复提交。先回复用户，之后按 next 原样再调即可续做。'

function capped(shots: readonly number[]): { shots: number[]; more?: number } {
  return { shots: shots.slice(0, LIST_LIMIT), ...(shots.length > LIST_LIMIT ? { more: shots.length - LIST_LIMIT } : {}) }
}

function check(args: EpisodeSubtitlesArgs, settings: EpisodeSubtitlesSettings): void {
  const problems: string[] = []
  if (args.episodes.length === 0 || args.episodes.length > settings.maxEpisodes) problems.push(`episodes must list 1 to ${String(settings.maxEpisodes)} episodes`)
  if (args.episodes.some(episode => !Number.isSafeInteger(episode) || episode < 1)) problems.push('episodes must be positive integers')
  if (new Set(args.episodes).size !== args.episodes.length) problems.push('episodes must not repeat')
  if (args.wait_seconds !== undefined && (!Number.isFinite(args.wait_seconds) || args.wait_seconds < 0 || args.wait_seconds > 30)) problems.push('wait_seconds must be 0 to 30')
  if (args.transcription !== undefined && !['local', 'inspect', 'request'].includes(args.transcription)) problems.push('transcription must be local, inspect or request')
  if (args.method === 'review' && (args.transcription !== undefined || args.wait_seconds !== undefined)) problems.push('transcription and wait_seconds belong to method build')
  if (args.offset !== undefined && (!Number.isSafeInteger(args.offset) || args.offset < 0)) problems.push('offset must be a non-negative integer')
  if ((args.method ?? 'build') === 'build' && (args.decisions !== undefined || args.offset !== undefined)) problems.push('decisions and offset belong to method review')
  if (!args.project.trim()) problems.push('project must name a project')
  if (problems.length > 0) throw new ToolArgsError(problems)
}

function projectRoot(args: EpisodeSubtitlesArgs, cwd: string | undefined): string {
  if (isAbsolute(args.project)) return args.project
  if (cwd === undefined) throw new ToolArgsError([`project "${args.project}" is relative but this Session has no workspace; pass an absolute project path`])
  return resolve(cwd, args.project)
}

/**
 * Handle one `episode_subtitles` call.
 * @param args - Validated model arguments.
 * @param settings - Deployment settings.
 * @param services - Account, rules and workspace.
 * @param signal - Owning call cancellation.
 * @returns The compact build or review result.
 */
export async function runEpisodeSubtitles(args: EpisodeSubtitlesArgs, settings: EpisodeSubtitlesSettings,
  services: EpisodeSubtitlesServices, signal?: AbortSignal): Promise<JsonObject> {
  check(args, settings)
  const root = projectRoot(args, services.cwd)
  await mkdir(join(root, 'subtitles'), { recursive: true, mode: 0o700 })
  return await withFileLock(join(root, 'subtitles', '.episode-subtitles'), async () => {
    const hash = await HashCache.load(root)
    try {
      const toolkit = hash.memoizeProbes(services.media?.toolkit
        ?? createMediaToolkit({ ffmpeg: settings.ffmpegPath, ffprobe: settings.ffprobePath }))
      const source = localSource(root, args.project, hash, toolkit)
      const deps = { source, rules: services.rules, hash, asr: { root, account: services.account,
        runner: { ffmpegPath: settings.ffmpegPath, ffprobePath: settings.ffprobePath, commandTimeoutMs: settings.commandTimeoutMs,
          maxDurationSeconds: settings.maxDurationSeconds, maxAudioBytes: settings.maxAudioBytes },
        approval: services.approval, pollIntervalMs: settings.pollIntervalMs,
        packSeconds: settings.packSeconds, gapSeconds: settings.gapSeconds, maxBatchInputs: settings.maxBatchInputs,
        ...(services.media === undefined ? {} : { media: services.media }) } }
      if ((args.method ?? 'build') === 'build') {
        const waitMs = (args.wait_seconds ?? 0) * 1000
        const outcome = await buildEpisodes(deps, { episodes: args.episodes, waitMs, transcription: args.transcription ?? 'local', release: services.release }, signal)
        return buildResult(outcome, args, source.filesPattern)
      }
      return await review(args, settings, deps, signal)
    } finally { await hash.save() }
  }, { waitMs: settings.lockWaitMs, ...(signal === undefined ? {} : { signal }) })
}

async function review(args: EpisodeSubtitlesArgs, settings: EpisodeSubtitlesSettings, deps: Parameters<typeof buildEpisodes>[0],
  signal?: AbortSignal): Promise<JsonObject> {
  const resolved = await deps.source.resolve(args.episodes, signal)
  const files = new Map(resolved.flatMap(episode => episode.kind === 'ok' ? [[episode.episode, episode.files] as const] : []))
  let applied = 0
  const unknown: string[] = []
  let outcome: BuildOutcome | undefined
  if (args.decisions !== undefined && args.decisions.length > 0) {
    const owners = new Map<string, number>()
    for (const [episode, paths] of files) for (const item of await readReview(paths.review) ?? []) owners.set(item.id, episode)
    const changes = new Map<number, Map<string, DecisionAction>>()
    for (const decision of args.decisions) {
      const episode = owners.get(decision.id)
      if (episode === undefined) { unknown.push(decision.id); continue }
      const paths = files.get(episode)
      if (paths === undefined) { unknown.push(decision.id); continue }
      const map = changes.get(episode) ?? await readDecisions(paths.decisions)
      map.set(decision.id, decision.action)
      changes.set(episode, map)
      applied++
    }
    for (const [episode, map] of changes) {
      const paths = files.get(episode)
      if (paths !== undefined) await writeDecisions(paths.decisions, map)
    }
    if (changes.size > 0) {
      outcome = await buildEpisodes(deps, { episodes: [...changes.keys()], waitMs: 0, transcription: 'local' }, signal)
    }
  }
  const pendingItems: EpisodeReviewItem[] = []
  for (const episode of args.episodes) {
    const paths = files.get(episode)
    if (paths === undefined) continue
    for (const item of await readReview(paths.review) ?? []) if (item.decision === null) pendingItems.push(item)
  }
  const offset = args.offset ?? 0
  const page = pendingItems.slice(offset, offset + settings.reviewPageSize)
    .map(({ decision: _decision, ...item }) => item)
  const nextOffset = offset + settings.reviewPageSize < pendingItems.length ? offset + settings.reviewPageSize : undefined
  const blocked = resolved.filter(episode => episode.kind === 'blocked').flatMap(blockedRows)
  for (const episode of outcome?.episodes ?? []) if (episode.status === 'blocked') blocked.push(...blockedRows(episode))
  return { pending: pendingItems.length, items: page, ...(nextOffset === undefined ? {} : { next_offset: nextOffset }),
    ...(args.decisions === undefined ? {} : { applied }), ...(unknown.length === 0 ? {} : { unknown }),
    ...(blocked.length === 0 ? {} : { blocked }),
    ...(outcome === undefined ? {} : { status: overallStatus(outcome) }),
    ...(pendingItems.length === 0 && blocked.length === 0 ? { next: { tool: 'jianying_draft',
      args: { source: args.source, project: args.project, episodes: [...args.episodes] } } satisfies NextCall } : {}) }
}

function blockedRows(episode: Omit<Extract<BuildOutcome['episodes'][number], { status: 'blocked' }>, 'status'>): JsonObject[] {
  return [episode, ...(episode.otherReasons ?? [])].map(({ reason, shots }) => ({
    episode: episode.episode, reason, ...(reason.startsWith('asr_') ? { shots: [...shots] } : capped(shots)),
  }))
}

function overallStatus(outcome: BuildOutcome): 'ready' | 'waiting' | 'needs_review' | 'blocked' {
  const statuses = new Set(outcome.episodes.map(episode => episode.status))
  return statuses.has('waiting') ? 'waiting' : statuses.has('needs_review') ? 'needs_review'
    : statuses.has('blocked') ? 'blocked' : 'ready'
}

/**
 * Group the build result by status. Keep all missing and outstanding transcription shot numbers.
 * A waiting build whose wait a user message ended early also carries `wait_ended`.
 * @param outcome - Per-episode outcome and recognition summary.
 * @param args - The call's source and project, repeated in the next call.
 * @param files - SRT path pattern.
 * @returns The compact result.
 */
export function buildResult(outcome: BuildOutcome, args: Pick<EpisodeSubtitlesArgs, 'source' | 'project'>, files: string): JsonObject {
  const ready: number[] = [], waiting: number[] = [], needsReview: Record<string, number> = {}, changed: Record<string, number[]> = {}
  const blocked: JsonObject[] = [], kept: Record<string, string> = {}, pendingShots: Record<string, number[]> = {}
  for (const episode of outcome.episodes) {
    if ((episode.status === 'blocked' || episode.status === 'waiting') && episode.pendingShots?.length) {
      pendingShots[String(episode.episode)] = [...episode.pendingShots]
    }
    if (episode.status === 'blocked') { blocked.push(...blockedRows(episode)); continue }
    if (episode.changed.length > 0) changed[String(episode.episode)] = episode.changed.slice(0, LIST_LIMIT)
    if (episode.status !== 'waiting' && episode.kept !== undefined) kept[String(episode.episode)] = episode.kept
    if (episode.status === 'waiting') waiting.push(episode.episode)
    else if (episode.status === 'needs_review') needsReview[String(episode.episode)] = episode.pending
    else ready.push(episode.episode)
  }
  const base = { source: args.source, project: args.project }
  const next: NextCall | undefined = waiting.length > 0 ? { tool: 'episode_subtitles', args: { method: 'build', ...base, episodes: waiting, transcription: 'inspect', wait_seconds: 30 } }
    : Object.keys(needsReview).length > 0 ? { tool: 'episode_subtitles', args: { method: 'review', ...base, episodes: Object.keys(needsReview).map(Number) } }
      : ready.length > 0 ? { tool: 'jianying_draft', args: { ...base, episodes: ready } } : undefined
  return { status: overallStatus(outcome),
    ...(ready.length === 0 ? {} : { ready }), ...(waiting.length === 0 ? {} : { waiting }),
    ...(Object.keys(needsReview).length === 0 ? {} : { needs_review: needsReview }), ...(blocked.length === 0 ? {} : { blocked }),
    ...(Object.keys(pendingShots).length === 0 ? {} : { pending_shots: pendingShots }),
    ...(Object.keys(changed).length === 0 ? {} : { changed }),
    ...(Object.keys(kept).length === 0 ? {} : { manual_srt_kept: kept }),
    asr: { new_seconds: outcome.asr.newSeconds, pending_packs: outcome.asr.pendingPacks,
      ...(outcome.asr.retryAfter === undefined ? {} : { retry_after: outcome.asr.retryAfter }) },
    files, ...(next === undefined ? {} : { next }),
    ...(outcome.asr.released === true && waiting.length > 0 ? { wait_ended: USER_MESSAGE_RELEASED_NOTE } : {}) }
}
