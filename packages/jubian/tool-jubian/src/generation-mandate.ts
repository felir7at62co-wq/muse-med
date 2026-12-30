/** Bound the native watch's follow-up to a Host-confirmed delivery and a complete episode map. */
import { createHash, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { nativeEpisodeScope, validateNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { z } from 'zod'
import { readEpisodeBytes } from './episode-delivery.ts'
import type { GenerationMandate, GenerationWatchPack, GenerationWatchRun } from './generation-watch-store.ts'
import { recoveryProject } from './video-recovery-project.ts'

type Pack = Pick<GenerationWatchPack, 'key' | 'previewPath'>
type Permission = Exclude<GenerationMandate, { mode: 'submit_only' }>
type Evidence = Omit<Permission, 'userMessageId' | 'answerId' | 'mode'>
const plan = z.object({ episode: z.string(), video_tasks: z.array(z.object({
  shots: z.array(z.number().int().positive()).min(1),
})).min(1).max(500) })
const maxBytes = 8 * 1024 * 1024
const closed = 'GENERATION_WATCH_SCOPE: 后台通知只允许核对本次原单或执行已确认范围内的交付。请报告已有回执和缺口，不要补单或重试。'

function inside(root: string, file: string): boolean {
  const path = relative(root, file)
  return !!path && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

async function inspect(packs: readonly Pack[], root: string, mode: Permission['mode'], signal: AbortSignal): Promise<Evidence | undefined> {
  if (!packs[0]) return
  const project = dirname(dirname(packs[0].previewPath))
  if (root !== project && !inside(root, project)) return
  const bound = await recoveryProject(project, signal, maxBytes)
  if (bound.directory !== project) return
  let episode: number | undefined, episodeId: number | undefined
  const items: Evidence['items'] = []
  for (const pack of packs) {
    if (dirname(pack.previewPath) !== join(project, 'video_tasks') || await realpath(pack.previewPath) !== pack.previewPath) return
    const bytes = await readEpisodeBytes(pack.previewPath, maxBytes, signal)
    if (!bytes) return
    const frozen = validateNativeVideoPreview(JSON.parse(bytes.toString('utf8')))
    const scope = nativeEpisodeScope(frozen.payload)
    if (frozen.idempotencyKey !== pack.key || frozen.scriptId !== bound.scriptId) return
    if (mode === 'download') {
      // A download-only grant can bind a single legacy card without an episode number.
      items.push({ number: items.length + 1, key: pack.key, storyboardId: frozen.storyboardId })
      continue
    }
    if (!scope.episodeId || !scope.episodeCount || typeof frozen.payload.storyboardName !== 'string') return
    const label = /^EP(\d+)-P(\d+)(?!\d)/u.exec(frozen.payload.storyboardName)
    if (!label || Number(label[1]) !== scope.episodeCount) return
    const number = Number(label[2])
    if (!Number.isSafeInteger(number) || number < 1) return
    episode ??= scope.episodeCount
    episodeId ??= scope.episodeId
    if (episode !== scope.episodeCount || episodeId !== scope.episodeId) return
    items.push({ number, key: pack.key, storyboardId: frozen.storyboardId })
  }
  if (new Set(items.map(i => i.number)).size !== items.length || new Set(items.map(i => i.storyboardId)).size !== items.length
    || new Set(items.map(i => i.key)).size !== items.length) return
  const common = { project, scriptId: bound.scriptId, items }
  if (mode === 'download') return { ...common, expected: items.length }
  if (!episode || !episodeId) return
  const ep = String(episode).padStart(2, '0')
  const file = join(project, 'episode_packages', ep, 'package.json')
  if (await realpath(file) !== file) return
  const bytes = await readEpisodeBytes(file, maxBytes, signal)
  if (!bytes) return
  const parsed = plan.parse(JSON.parse(bytes.toString('utf8')))
  if (parsed.episode !== ep || items.some(i => i.number > parsed.video_tasks.length)) return
  return { ...common, episode, episodeId, expected: parsed.video_tasks.length,
    manifestSha256: createHash('sha256').update(bytes).digest('hex') }
}

/**
 * Confirm optional background work through the tool's own fixed card. An argument cannot grant authority.
 * @param input - Current owner, frozen previews, requested follow-up and the Host's question service.
 * @returns The recorded decision or no authority when evidence is unavailable.
 */
export async function captureMandate(input: {
  owner: () => string | undefined
  root: string
  packs: readonly Pack[]
  request: unknown
  signal: AbortSignal
  ask?: ((q: AskUserQuestionItem) => Promise<AskUserQuestionAnswer>) | undefined }): Promise<GenerationMandate | undefined> {
  const { request, owner, signal, ask } = input
  if (request === 'submit_only') return { mode: request }
  if ((request !== 'episode' && request !== 'download') || !ask) return
  const userMessageId = owner()
  if (userMessageId === undefined) return
  const evidence = await inspect(input.packs, input.root, request, signal).catch(() => { signal.throwIfAborted(); return undefined })
  if (evidence === undefined) return
  const answerId = randomUUID()
  const label = request === 'episode' ? '仅本集齐包后继续' : '只取回本批结果'
  const target = request === 'episode' ? `第 ${evidence.episode} 集，应有 ${evidence.expected} 包` : '本批视频'
  const reply = await ask({ id: answerId, header: '生成后续', question: `剧变项目 ${evidence.scriptId}，${target}。提交后允许后台做到哪一步？`,
    detail: `本次分镜 ${evidence.items.map(i => i.storyboardId).join('、')}。此选择不批准新费用或重试。`,
    options: [{ label: '只提交并汇报', description: '保留原任务，随后仅查询和汇报。' },
      { label, description: request === 'episode' ? '仅核齐本集全部分包后取回并制作成片。' : '仅取回对应分镜的已核实视频，不剪辑。' },
      { label: '停止', description: '本次不提交。' }] })
  signal.throwIfAborted()
  const answer = reply.answers[0]
  if (userMessageId !== owner() || reply.answers.length !== 1 || !answer || answer.id !== answerId
    || answer.custom?.trim() || answer.selected.length !== 1 || ![label, '只提交并汇报'].includes(answer.selected[0] ?? '')) {
    throw new Error('GENERATION_WATCH_STOP: 本次未提交。请先确认最新委托。')
  }
  if (answer.selected[0] !== label) return { mode: 'submit_only' }
  return { mode: request, userMessageId, answerId, ...evidence }
}

/**
 * Classify a batch, never treating submitted count as the episode's expected count.
 * @param run - Immutable ownership and verified observation results.
 * @returns The highest permitted action, subject to fresh owner and source checks at dispatch.
 */
export function permittedContinuation(run: GenerationWatchRun): 'report' | 'download' | 'episode' {
  const grant = run.mandate
  if (!grant || grant.mode === 'submit_only' || grant.expected !== run.packs.length || grant.items.length !== grant.expected
    || (grant.mode === 'episode' && (!grant.episode || !grant.episodeId || !grant.manifestSha256))
    || new Set(grant.items.map(i => i.number)).size !== grant.expected
    || new Set(grant.items.map(i => i.storyboardId)).size !== grant.expected
    || new Set(grant.items.map(i => i.key)).size !== grant.expected
    || new Set(run.packs.map(p => p.taskId)).size !== grant.expected
    || new Set(run.packs.flatMap(p => p.outcome?.outputs?.map(o => o.subtask_id) ?? [])).size
      !== run.packs.reduce((total, p) => total + (p.outcome?.outputs?.length ?? 0), 0)
    || grant.items.some(i => i.number > grant.expected || !run.packs.some(p => p.key === i.key && p.taskId
      && p.outcome?.status === 'succeeded' && p.outcome.outputs?.length))) return 'report'
  return grant.mode
}

/**
 * Bound an automatic turn's actual tool dispatch, including nested and parallel calls.
 * @param runs - All automatic inputs consumed this turn. Missing ownership fails closed.
 * @param owner - Most recent canonical user message, if the grant can still apply.
 * @param name - Requested tool.
 * @param raw - Original structured arguments.
 * @returns Refusal text, or undefined for the narrow permitted operation.
 */
export function watchToolDenial(runs: readonly (GenerationWatchRun | undefined)[], owner: string | null, name: string,
  raw: unknown): string | undefined {
  if (runs.length === 0) return
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return closed
  const a = raw as Record<string, unknown>
  for (const run of runs) {
    if (!run) return closed
    if (name === 'jubian_video' && (a.method === 'task' || a.method === 'subtasks')
      && run.packs.some(p => p.taskId && p.taskId === a.task_id)) continue
    const original = run.packs.find(p => p.key === a.idempotency_key)
    if (name === 'jubian_storyboard' && original && a.resubmit_basis === undefined
      && ((a.method === 'reconcile_video' && a.project_dir === dirname(dirname(original.previewPath)))
        || ((a.method === 'submit_video' || a.method === 'generate') && a.preview_path === original.previewPath))) continue
    const action = permittedContinuation(run)
    const grant = run.mandate
    if (!grant || grant.mode === 'submit_only' || action === 'report' || grant.userMessageId !== owner) return closed
    if (name === 'jubian_media' && a.method === 'download' && a.resume === true && a.media_kind === 'video'
      && typeof a.output_path === 'string' && isAbsolute(a.output_path) && inside(grant.project, a.output_path)
      && run.packs.some(p => p.outcome?.outputs?.some(o => o.video_url === a.media_url))) continue
    if (action === 'episode' && name === 'drama_render' && a.project === grant.project && a.episode === grant.episode
      && ['prepare', 'subtitles', 'verify', 'speech_coverage', 'subtitle_layout', 'render'].includes(String(a.method))
      && (a.method !== 'render' || a.resume === true)) continue
    return closed
  }
}

/**
 * Reopen the original typed previews and package list before a permitted production action.
 * @param run - The watch carrying the immutable Host decision.
 * @param signal - Cancellation of this dispatch.
 * @param output - Download path, when saving an original result.
 * @returns Whether the same project and package evidence still exist.
 */
export async function unchangedMandate(run: GenerationWatchRun, signal: AbortSignal, output?: string): Promise<boolean> {
  if (!run.binding || !run.mandate || run.mandate.mode === 'submit_only') return false
  const { answerId: _answer, userMessageId: _owner, mode, ...evidence } = run.mandate
  const live = await inspect(run.packs, run.binding.workingDirectory, mode, signal)
    .catch(() => { signal.throwIfAborted(); return undefined })
  if (!isDeepStrictEqual(live, evidence)) return false
  if (output === undefined) return true
  // A lexical child can still name an unrelated directory through a symlink.
  if (!inside(evidence.project, output)) return false
  let directory = dirname(output)
  while (inside(evidence.project, directory)) {
    try {
      if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) return false
      break
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) return false
      directory = dirname(directory)
    }
  }
  return true
}
