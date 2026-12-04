/** Select one local visual review from the exact native inventory read in a reporting turn. */
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { z } from 'zod'

const positive = z.number().int().positive()
const input = z.object({ project: z.string().min(1), episode: positive, shots: z.string().min(1).optional() })
const inventory = z.object({ status: z.literal('inventory_only'), project: z.string().min(1), episode: z.string().regex(/^\d+$/u),
  packages: z.array(z.object({ package: positive, automatable_evidence_missing: z.array(z.string()),
    selected_sources: z.array(z.object({ video: z.string().min(1) })) })).max(500) })
const maximumInventoryChars = 1_000_000
const reviewTools = new Set(['video_source_review', 'video_inspect'])
const reviewProgress = z.object({ episode: z.string().regex(/^\d+$/u), package: positive, file_path: z.string(),
  status: z.enum(['scan_saved', 'unavailable']), pending_packages: z.array(positive).max(500) })
const priorIntake = z.object({ local_source_review: reviewProgress })

/** Outcome of a single native scan, independent from the worker's delivery report. */
export type SourceReviewProgress = z.infer<typeof reviewProgress>

/** One selected visual intake and the outstanding package numbers evidenced by the same inventory. */
export interface SourceReviewNextStep {
  readonly episode: string
  readonly package: number
  readonly video: string
  readonly pendingPackages: readonly number[]
}

function json(value: string): unknown {
  if (value.length > maximumInventoryChars) return undefined
  try { return JSON.parse(value) }
  catch (error) { if (error instanceof SyntaxError) return undefined; throw error }
}

/**
 * Read only outcomes linked to an actual native coordinator report in the given log window.
 * @param events - Durable worker history in sequence order.
 * @param after - Exclusive lower bound for linked calls.
 * @param before - Exclusive upper bound for linked results.
 * @returns Structured recovery outcomes in their recorded order.
 */
export function sourceReviewProgress(events: readonly SessionEvent[], after: number, before: number): SourceReviewProgress[] {
  const reports = new Map(events.flatMap(event => event.seq > after && event.seq < before && event.type === 'tool/call'
    && event.data.name === 'coordinator_report' ? [[event.seq, event.data.callId] as const] : []))
  return events.flatMap((event) => {
    if (event.seq <= after || event.seq >= before || event.type !== 'tool/result' || event.data.message.isError === true
      || event.sourceEventSeqs?.length !== 1
      || !event.sourceEventSeqs.some(seq => reports.get(seq) === event.data.message.toolCallId)) return []
    const [content] = event.data.message.content
    const progress = content?.type === 'text' ? priorIntake.safeParse(json(content.text)).data?.local_source_review : undefined
    return progress === undefined ? [] : [progress]
  })
}

/**
 * Record what can continue independently without claiming the source has passed review.
 * @param progress - One native scan result and the inventory's visual evidence backlog.
 * @returns The status message shown with the worker's blocked receipt.
 */
export function sourceReviewProgressNote(progress: SourceReviewProgress): string {
  return `EP${progress.episode} 当前选源仍缺画面审看：${progress.pending_packages.map(pack => `P${pack}`).join('、')}。`
    + (progress.status === 'scan_saved' ? `P${progress.package} 已保存审看入口，仍需查看并记录画面。`
      : `P${progress.package} 本次未能保存审看入口，可继续处理其余可做项。`)
}

function inside(project: string, source: string): boolean {
  const path = relative(project, source)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

function explicitEpisode(request: UserMessage): number | undefined {
  if (request.source.kind !== 'user' || 'principal' in request.source) return
  const episodes = new Set<number>()
  for (const block of request.content) {
    if (block.type !== 'text') continue
    for (const clause of block.text.split(/[。；;\n，,！？!?]/u)) {
      for (const match of clause.matchAll(/\bEP\s*(\d{1,5})\b|第\s*(\d{1,5})\s*集/giu)) {
        if (/(?:不(?:要|用|必)?|别|停止|跳过|排除)(?:再|继续|自动)?(?:做|处理|审看|复核|核对)?\s*$/u.test(clause.slice(0, match.index))) return
        episodes.add(Number(match[1] ?? match[2]))
      }
    }
  }
  return episodes.size === 1 ? [...episodes][0] : undefined
}

/**
 * Resolve one still-unattempted local source from a successful native inventory in the current report's turn.
 * @param events - Durable history for the exact reporting worker.
 * @param briefSeq - Sequence of the current consumed assignment brief.
 * @param callId - Invocation ID of the active native coordinator report.
 * @param cwd - The current assignment's working directory and expected project root.
 * @param request - The current assignment's verified original user input.
 * @returns The next visual review step when its call, result, project and source can be verified, otherwise undefined.
 */
export async function sourceReviewNextStep(events: readonly SessionEvent[], briefSeq: number,
  callId: ToolCallId, cwd: string, request: UserMessage): Promise<SourceReviewNextStep | undefined> {
  const report = events.find(event => event.seq > briefSeq && event.type === 'tool/call'
    && event.data.name === 'coordinator_report' && event.data.callId === callId)
  if (report?.type !== 'tool/call') return
  const call = events.findLast(event => event.type === 'tool/call' && event.seq > briefSeq && event.seq < report.seq
    && event.data.turn === report.data.turn && event.data.name === 'drama_source_review_readiness')
  if (call?.type !== 'tool/call') return
  const result = events.find(event => event.type === 'tool/result' && event.seq > call.seq && event.seq < report.seq
    && event.data.turn === call.data.turn && event.data.step === call.data.step && event.data.message.toolCallId === call.data.callId
    && event.sourceEventSeqs?.length === 1 && event.sourceEventSeqs[0] === call.seq)
  if (result?.type !== 'tool/result' || result.data.message.isError === true || result.data.message.content.length !== 1) return
  const [body] = result.data.message.content
  if (body?.type !== 'text') return
  const args = input.safeParse(json(call.data.arguments)).data, readback = inventory.safeParse(json(body.text)).data
  if (args === undefined || args.shots !== undefined || readback === undefined || explicitEpisode(request) !== args.episode
    || readback.episode !== String(args.episode).padStart(2, '0')
    || !isAbsolute(readback.project) || !isAbsolute(cwd)) return
  let project: string
  try {
    project = await realpath(cwd)
    if (await realpath(readback.project) !== project || await realpath(resolve(cwd, args.project)) !== project) return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== undefined) return
    throw error
  }
  const attempted = new Set(sourceReviewProgress(events, -1, briefSeq).map(progress => progress.file_path))
  for (const event of events) {
    if (event.type !== 'tool/call' || event.seq <= result.seq || event.seq >= report.seq || !reviewTools.has(event.data.name)) continue
    const selected = z.object({ file_path: z.string().min(1) }).safeParse(json(event.data.arguments)).data
    // A review-id-only action may already concern the package. Do not duplicate it from the older inventory.
    if (selected === undefined) return
    try { attempted.add(await realpath(resolve(project, selected.file_path))) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== undefined) return; throw error }
  }
  const pending = readback.packages.filter(pack => pack.automatable_evidence_missing.includes('review_frames'))
  const pendingPackages = [...new Set(pending.map(pack => pack.package))].sort((a, b) => a - b)
  for (const pack of pending) {
    for (const { video } of pack.selected_sources) {
      if (!isAbsolute(video) || !inside(project, video)) continue
      try {
        const path = await realpath(video)
        if (inside(project, path) && !attempted.has(path) && (await stat(path)).isFile()) {
          return { episode: readback.episode, package: pack.package, video: path, pendingPackages }
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code === undefined) throw error }
    }
  }
}
