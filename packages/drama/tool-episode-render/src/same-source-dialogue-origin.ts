/** Verify an issued same-source trial's original, native edit and current pronunciation without approving listening. */
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { VideoSourceQaVerifier } from '@deepseek-ai/dsh-tool-video-inspect/source-qa'
import { z } from 'zod'
import { fileSha256 } from './cache.ts'
import type { LocalClipRepairVerifier } from './local-clip-evidence.ts'
import { measuredPronunciationCovers, type OfflinePronunciationVerifier } from './offline-pronunciation-evidence.ts'
import type { SameSourceDialogueTrialReader } from './same-source-dialogue-evidence.ts'
import { sameSourceDialogueTrialSchema, type SameSourceDialogueTrial } from './same-source-dialogue-trial.ts'

type Session = Parameters<VideoSourceQaVerifier>[0]
const id = z.number().int().positive()
const path = z.string().min(1).max(32767).refine(isAbsolute)
const sha = z.hash('sha256')
const originalSchema = z.strictObject({ task_id: id, subtask_id: id, first_result_id: id,
  path, sha256: sha, receiptPath: path, urlSha256: sha })
const bindingSchema = z.strictObject({ project: path, episode: z.string().regex(/^\d{2,}$/u), output: path, sha256: sha,
  trial: sameSourceDialogueTrialSchema, scriptId: id, episodeId: id, storyboardId: id, original: originalSchema,
  pronunciationEvidenceIds: z.array(z.uuidv4()).min(1).max(24).refine(ids => new Set(ids).size === ids.length),
})
const sourceReceipt = originalSchema.pick({ path: true, sha256: true, receiptPath: true, urlSha256: true })

/** Immutable selected-source inputs for a native same-source pronunciation derivative. */
export interface SameSourceDialogueSourceBinding {
  /** Current authorized project and selected episode. */
  readonly project: string
  readonly episode: string
  /** Exact native trial output selected for both picture and original sound. */
  readonly output: string
  readonly sha256: string
  /** Complete pending trial receipt; it grants neither review nor listening approval. */
  readonly trial: SameSourceDialogueTrial
  /** Real project, episode and original card resolved by source history. */
  readonly scriptId: number
  readonly episodeId: number
  readonly storyboardId: number
  /** Original provider result that precedes the native reorder and same-source edit. */
  readonly original: {
    readonly task_id: number
    readonly subtask_id: number
    readonly first_result_id: number
    readonly path: string
    readonly sha256: string
    readonly receiptPath: string
    readonly urlSha256: string
  }
  /** Distinct native post-edit checks of one consistent phrase on the exact selected output. */
  readonly pronunciationEvidenceIds: readonly string[]
}

/** Verify local source identity and strong post-edit pronunciation; independent QA and listening remain separate. */
export type SameSourceDialogueSourceVerifier = (session: Session, binding: SameSourceDialogueSourceBinding,
  signal: AbortSignal) => Promise<void>

type HistoricalSourceReader = (session: NonNullable<Session>, request: {
  projectDir: string
  sourcePath: string
  scriptId: number
  episodeId: number
  storyboardId: number
  taskId: number
  subtaskId: number
  firstResultId: number
}, signal: AbortSignal) => Promise<unknown>

function samePath(left: string, right: string): boolean {
  const first = resolve(left), second = resolve(right)
  return process.platform === 'win32' ? first.toLowerCase() === second.toLowerCase() : first === second
}

function fail(detail: string): never { throw new Error(`SOURCE_SAME_SOURCE_DIALOGUE: ${detail}`) }

/**
 * Bind a selected same-source derivative to native issuance, the real original card and post-edit sound checks.
 * @param ctx - Owner providing the existing read-only native historical-source verifier.
 * @param readTrial - Reader for actual ordinary tool results, including current physical workspace ownership.
 * @param verifyClip - Reader for the exact native complete reorder and its measured matching picture clock.
 * @param readPronunciation - Reader for actual native pronunciation results, never caller-written pass flags.
 * @returns An asynchronous verifier; it rechecks source bytes and evidence after asynchronous work without granting approval.
 * @throws Error for missing or changed native issuance, another project/episode/card, weak or unrelated pronunciation,
 * cancellation, owner disposal or changed files. Callers must still verify independent source QA and same-version listening
 * and retain the existing publication lease; this verifier does not acquire one or sign either approval.
 */
export function createSameSourceDialogueSourceVerifier(ctx: Context, readTrial: SameSourceDialogueTrialReader,
  verifyClip: LocalClipRepairVerifier, readPronunciation: OfflinePronunciationVerifier): SameSourceDialogueSourceVerifier {
  return async (session, binding, signal) => {
    signal.throwIfAborted()
    ctx.fiber.assertActive()
    if (session === undefined || session.header.origin === 'subagent') fail('需要当前普通 Muse 会话核验同源修音。')
    const parsed = bindingSchema.safeParse(binding)
    if (!parsed.success) fail('选源身份、原始下载或不同的原生读音检查编号不完整。')
    const selected = parsed.data
    const native = readTrial(session, selected.trial, signal)
    const { fingerprint: trialFingerprint, issuerSessionId, callId } = native
    const trial = native.trial, reordered = trial.reordered, original = selected.original
    if (!samePath(selected.project, trial.project) || selected.episode !== trial.episode
      || !samePath(selected.output, trial.output.path) || selected.sha256 !== trial.output.sha256
      || !samePath(original.path, reordered.original.path) || original.sha256 !== reordered.original.sha256) {
      fail('当前选片、项目、集号或原始下载与实际同源修音回执不符。')
    }
    verifyClip(session, reordered, signal, { matchingReorder: true })
    const readChecks = () => selected.pronunciationEvidenceIds.map(evidenceId => readPronunciation(session, evidenceId, signal))
    const checks = readChecks(), pronunciationSnapshot = JSON.stringify(checks)
    const phrases = new Set(checks.map(check => JSON.stringify(check.tokens.map(token => token.trim().toLowerCase()))))
    if (phrases.size !== 1 || checks.some((check, index) => check.evidence_id !== selected.pronunciationEvidenceIds[index]
      || check.status !== 'matching_in_windows' || !samePath(check.project, selected.project)
      || !samePath(check.source.path, selected.output) || check.source.sha256 !== selected.sha256
      || check.tokens[check.target_index]?.trim().toLowerCase() !== check.expected.trim().toLowerCase())) {
      fail('修音后同一句话须在当前输出路径和摘要上取得实际匹配的原生读音证据。')
    }
    const startMs = trial.recipe.target.startSample * 1000 / trial.audio.sampleRate
    const durationMs = (trial.recipe.target.endSample - trial.recipe.target.startSample) * 1000 / trial.audio.sampleRate
    if (!checks.some(check => measuredPronunciationCovers(check, check.expected, startMs, durationMs))) {
      fail('至少一项原生读音检查须有两次可靠测量覆盖本次真实替换音节。')
    }
    const verifyFiles = async () => {
      for (const file of [original, reordered.output, trial.output]) {
        if (await fileSha256(file.path, signal) !== file.sha256) fail('原片、换序片或修音后选片的实际字节已变化。')
      }
    }
    await verifyFiles()
    const verifyOriginal = ctx.get('jubianHistoricalVideoSource') as HistoricalSourceReader | undefined
    if (typeof verifyOriginal !== 'function') fail('当前 Muse 缺少真实原片历史及下载核验服务。')
    const verified = sourceReceipt.safeParse(await verifyOriginal(session, {
      projectDir: selected.project, sourcePath: original.path, scriptId: selected.scriptId,
      episodeId: selected.episodeId, storyboardId: selected.storyboardId, taskId: original.task_id,
      subtaskId: original.subtask_id, firstResultId: original.first_result_id,
    }, signal))
    if (!verified.success || !samePath(verified.data.path, original.path) || verified.data.sha256 !== original.sha256
      || !samePath(verified.data.receiptPath, original.receiptPath) || verified.data.urlSha256 !== original.urlSha256) {
      fail('实际同卡原始生成和下载回执与本次同源修音原片不符。')
    }
    await verifyFiles()
    verifyClip(session, reordered, signal, { matchingReorder: true })
    const current = readTrial(session, selected.trial, signal)
    if (current.fingerprint !== trialFingerprint || current.issuerSessionId !== issuerSessionId
      || current.callId !== callId || JSON.stringify(readChecks()) !== pronunciationSnapshot) {
      fail('核验期间原生修音回执或读音证据变化。')
    }
    signal.throwIfAborted()
    ctx.fiber.assertActive()
  }
}
