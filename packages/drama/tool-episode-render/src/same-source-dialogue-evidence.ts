/** Native execution identity for pending same-source dialogue trials, never source or listening approval. */
import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { VideoSourceQaVerifier } from '@deepseek-ai/dsh-tool-video-inspect/source-qa'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import { mirrorIssuedReceipts, type IssuedReceiptLedger } from './issued-receipts.ts'
import { episodeNumberOf } from './paths.ts'
import { sameSourceDialogueTrialSchema, type SameSourceDialogueTrial } from './same-source-dialogue-trial.ts'

type Session = Parameters<VideoSourceQaVerifier>[0]
const tool = 'drama_trial_same_source_dialogue'
const family = 'episodeSameSourceDialogueTrial'
const limit = 128
const window = z.strictObject({ start_sample: z.number().int().nonnegative(), end_sample: z.number().int().positive() })
const call = z.strictObject({
  project: z.string().min(1).max(32767), episode: z.number().int().positive(),
  reorder_receipt: sameSourceDialogueTrialSchema.shape.reordered,
  target: window, donor: window, ambience: window.optional(), gain: z.number(), fade_samples: z.number().int(),
})
const issued = z.strictObject({
  project: z.string().refine(isAbsolute), fingerprint: z.hash('sha256'),
  issuerSessionId: z.string().min(1), callId: z.string().min(1), trial: sameSourceDialogueTrialSchema,
})
const stateSchema = z.object({
  inheritedEventCount: z.number().int().nonnegative(), issuerSessionId: z.string(), eligible: z.boolean(),
  pending: z.record(z.string(), z.union([call, z.literal(false)])),
  issued: z.record(z.string(), z.union([issued, z.literal(false)])),
})
type State = z.infer<typeof stateSchema>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { episodeSameSourceDialogueTrial: State }
}

/** Exact identity of a technical candidate issued by the ordinary native tool. */
export interface IssuedSameSourceDialogueTrial {
  /** Independent parsed copy; its pending/source/listening flags remain unchanged. */
  readonly trial: SameSourceDialogueTrial
  /** SHA-256 of the full schema-normalized source receipt, recipe, output and technical measurements. */
  readonly fingerprint: string
  /** Actual Session that committed the successful native invocation. */
  readonly issuerSessionId: string
  /** Actual successful native tool call. */
  readonly callId: string
}

/** Read current native candidate identity, without approving media contents or acquiring a publication lease. */
export type SameSourceDialogueTrialReader = (session: Session, trial: SameSourceDialogueTrial,
  signal: AbortSignal) => IssuedSameSourceDialogueTrial

function key(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function within(root: string, path: string): boolean {
  const child = relative(root, path)
  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

function fingerprint(trial: SameSourceDialogueTrial): string {
  return createHash('sha256').update(JSON.stringify(trial)).digest('hex')
}

function recent<T>(rows: Readonly<Record<string, T>>, name: string, value: T): Record<string, T> {
  return { ...Object.fromEntries(Object.entries(rows).slice(1 - limit)), [name]: value }
}

function readCall(raw: string): z.infer<typeof call> | undefined {
  let value: unknown
  try { value = JSON.parse(raw) } catch { return undefined }
  const parsed = call.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

function matchesCall(args: z.infer<typeof call>, trial: SameSourceDialogueTrial): boolean {
  const toWindow = (value: z.infer<typeof window>) => ({ startSample: value.start_sample, endSample: value.end_sample })
  const recipe = { target: toWindow(args.target), donor: toWindow(args.donor),
    ...(args.ambience === undefined ? {} : { ambience: toWindow(args.ambience) }), gain: args.gain, fadeSamples: args.fade_samples }
  const project = trial.project, source = trial.reordered
  const paths = [source.original.path, source.output.path, trial.output.path]
  const parts = relative(project, trial.output.path).split(sep)
  return isAbsolute(project) && (!isAbsolute(args.project) || key(args.project) === key(project))
    && trial.episode === episodeNumberOf(args.episode) && source.episode === trial.episode
    && key(source.project) === key(project) && paths.every(path => isAbsolute(path) && within(project, path))
    && parts.length === 3 && parts[0] === 'editing' && parts[2] === 'clip.mp4'
    && new RegExp(`^same-source-dialogue-trial-${trial.episode}-[a-z0-9]{6}$`, 'iu').test(parts[1] ?? '')
    && new Set(paths.map(key)).size === paths.length
    && new Set([source.original.sha256, source.output.sha256, trial.output.sha256]).size === 3
    && isDeepStrictEqual(args.reorder_receipt, source) && isDeepStrictEqual(recipe, trial.recipe)
    && trial.video.frames === source.frameOrder.sourceFrameCount && trial.audio.samples === source.frameOrder.audioSampleCount
}

function denied(): Error {
  return new Error('SOURCE_SAME_SOURCE_DIALOGUE: 需要当前授权工作区内由普通 Muse 会话实际发行、内容未变的同源试听回执。')
}

/**
 * Install native invocation projection and optional Host ledger mirroring for pending same-source trials.
 * @param ctx - Owner with Session projections and the current Session sandbox policy.
 * @param ledger - Existing Host-owned receipt storage; absence retains ordinary Session-local identity only.
 * @returns A synchronous reader requiring an ordinary Session, current physical workspace ownership and an exact issued receipt.
 * @throws Error when the reader is used after disposal, with another workspace, a subagent, missing paths, or altered/unissued evidence.
 * The reader checks path ownership at read time, not a lease or current media digests. Formal callers must separately verify
 * the original source, input/output bytes, pronunciation, independent review and listening, then hold their existing publication lease.
 */
export async function createSameSourceDialogueTrialReader(ctx: Context,
  ledger?: IssuedReceiptLedger): Promise<SameSourceDialogueTrialReader> {
  const projection = await ctx.sessionProjections.register({
    key: family, stateVersion: 1, stateSchema,
    init: (header, inheritedEventCount) => ({ inheritedEventCount, issuerSessionId: header.id,
      eligible: header.origin !== 'subagent', pending: {}, issued: {} }),
    apply: (state, event) => {
      if (!state.eligible || event.seq < state.inheritedEventCount) return state
      if (event.type === 'tool/call') {
        const id = JSON.stringify([event.data.turn, event.data.step, event.data.callId])
        const args = event.data.name === tool ? readCall(event.data.arguments) : undefined
        if (args === undefined) return Object.hasOwn(state.pending, id)
          ? { ...state, pending: recent<State['pending'][string]>(state.pending, id, false) } : state
        return { ...state, pending: recent(state.pending, id,
          Object.hasOwn(state.pending, id) ? false as const : args) }
      }
      if (event.type !== 'tool/result') return state
      const { turn, step, message, meta } = event.data
      const id = JSON.stringify([turn, step, message.toolCallId]), args = state.pending[id]
      if (!args) return state
      const next = { ...state, pending: recent<State['pending'][string]>(state.pending, id, false) }
      if (message.isError !== false || typeof meta !== 'object' || meta === null || Array.isArray(meta)) return next
      const parsed = sameSourceDialogueTrialSchema.safeParse(Reflect.get(meta, TOOL_BODY_META_KEY))
      if (!parsed.success || !matchesCall(args, parsed.data)) return next
      const trial = parsed.data, output = key(trial.output.path)
      const value = Object.hasOwn(state.issued, output) ? false as const
        : { project: trial.project, fingerprint: fingerprint(trial), issuerSessionId: state.issuerSessionId,
          callId: message.toolCallId, trial }
      return { ...next, issued: recent<State['issued'][string]>(state.issued, output, value) }
    },
  })
  mirrorIssuedReceipts(ctx, ledger, family, session => projection.stateOf(session).issued)
  return (session, candidate, signal) => {
    signal.throwIfAborted()
    ctx.fiber.assertActive()
    if (session === undefined || session.header.origin === 'subagent') throw denied()
    const parsed = sameSourceDialogueTrialSchema.safeParse(candidate)
    if (!parsed.success) throw denied()
    const trial = parsed.data
    try {
      const workspace = realpathSync.native(ctx.sandboxPolicy.resolve({ session }).workspaceRoot)
      const project = realpathSync.native(trial.project)
      if (!isAbsolute(trial.project) || !statSync(project).isDirectory()
        || key(project) !== key(trial.project) || !within(workspace, project)) throw denied()
      for (const path of [trial.reordered.original.path, trial.reordered.output.path, trial.output.path]) {
        const physical = realpathSync.native(path)
        if (!isAbsolute(path) || key(physical) !== key(path) || !within(project, physical) || !statSync(physical).isFile()) throw denied()
      }
    } catch { throw denied() }
    const output = key(trial.output.path)
    const local = projection.stateOf(session).issued[output]
    const stored = local ?? ledger?.read(session, family, output, issued)
    if (!stored || stored.project !== trial.project || stored.fingerprint !== fingerprint(trial)) throw denied()
    const copy = issued.parse(stored)
    if (copy.fingerprint !== fingerprint(copy.trial)) throw denied()
    signal.throwIfAborted()
    return { trial: copy.trial, fingerprint: copy.fingerprint, issuerSessionId: copy.issuerSessionId, callId: copy.callId }
  }
}
