/** Local, non-blocking reminders. Do not send prompts, configured terms or manifest entries back to the model. */
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { officialAssetReview } from './asset-reference-review.ts'
import { readEpisodeBytes } from './episode-delivery.ts'
import { type PromptRiskReviewOptions, promptTermPositions } from './prompt-risk.ts'
import { voiceContinuityReview } from './prompt-speech.ts'

type Prompt = { storyboardId?: number | undefined; prompt?: string | undefined }
type Proposal = Prompt & {
  scriptId?: number | undefined
  scriptName?: string
  storyboards?: readonly { modelConfig?: { prompt: string } | undefined }[]
  modelConfig?: { prompt: string } | undefined
  storyboardIds?: readonly number[]
}
/** Observed only during the initial quote. These fields never enter the persisted receipt or quoted request. */
export type ReviewedShot = {
  storyboardId: number
  prompt: string
  hasAudio: boolean
  episodeNumber?: number
}

type Position = { item: number; storyboard_id?: number; term_index: number; offset: number }
type PromptAdvice = {
  prompt_risk_review?: {
    mode: 'advisory'
    source: 'proposed' | 'saved'
    checked: number
    unchecked: number
    total_matches: number | null
    matches: Position[]
    truncated: boolean
    next: string
  }
}
type ShotAdvice = { storyboard_id: number } & (
  | { status: 'not_checked' }
  | {
    voice_continuity_review: ReturnType<typeof voiceContinuityReview>
    asset_reference_review: ReturnType<typeof officialAssetReview>
  }
)
type SavedAdvice = PromptAdvice & { storyboard_review: { mode: 'advisory'; cards: ShotAdvice[]; next: string } }

// Local input is capped at 4,096. Bound work for oversized remote records separately and report any omission.
const maxPromptLength = 16_384

/**
 * Return numeric positions in the original input order, including hits inside dialogue and negative instructions.
 * @param cards - Proposed or uniquely identified saved prompts.
 * @param source - Which side of the comparison was actually checked.
 * @param options - Local deployment terms, absent when screening is disabled.
 * @returns Counts and positions. An omitted prompt cannot establish zero matches.
 */
export function officialPromptReview(cards: readonly Prompt[], source: 'proposed' | 'saved',
  options?: PromptRiskReviewOptions): PromptAdvice {
  if (!options || !cards.length) return {}
  const matches: Position[] = []
  let checked = 0
  let total = 0
  for (const [i, card] of cards.entries()) {
    if (!card.prompt || card.prompt.length > maxPromptLength || !card.prompt.trim()) continue
    checked++
    for (const { termIndex, offset } of promptTermPositions(card.prompt, options.terms)) {
      total++
      if (matches.length < options.maxMatches) {
        matches.push({ item: i + 1, ...(card.storyboardId ? { storyboard_id: card.storyboardId } : {}), term_index: termIndex, offset })
      }
    }
  }
  return { prompt_risk_review: {
    mode: 'advisory', source, checked, unchecked: cards.length - checked,
    total_matches: checked === cards.length ? total : null, matches, truncated: total > matches.length,
    next: '按条目顺序和从零起算的 UTF-16 位置核对原词。原台词先保留，另核新增描述和否定句。仅作提醒，未命中或未检查都不代表审核通过。',
  } }
}

/**
 * Inspect only normalized input fields. A list of IDs cannot stand in for the saved script.
 * @param data - Validated draft or private preparation arguments.
 * @param options - Optional local term list.
 * @returns A local advisory for proposed text or an empty result for operations without prompts.
 */
export function proposedPromptReview(data: Proposal, options?: PromptRiskReviewOptions): PromptAdvice {
  if (data.storyboards) return officialPromptReview(data.storyboards.map(card => card.modelConfig ?? {}), 'proposed', options)
  const prompt = data.modelConfig?.prompt ?? data.prompt
  return prompt ? officialPromptReview([{ prompt, ...(data.storyboardId ? { storyboardId: data.storyboardId } : {}) }], 'proposed', options) : {}
}

/** A missing, linked, oversized or unreadable local file is an unavailable hint, never a reason to change the order. */
async function readManifest(root: string, signal: AbortSignal): Promise<unknown> {
  const path = join(root, 'assets_manifest.json')
  try {
    const original = await lstat(path)
    if (!original.isFile() || original.nlink !== 1) return undefined
    const bytes = await readEpisodeBytes(path, 1_048_576, signal)
    const current = await lstat(path)
    if (!bytes || current.nlink !== 1 || current.dev !== original.dev || current.ino !== original.ino) return undefined
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    signal.throwIfAborted()
    return undefined
  }
}

/**
 * Check voices and named references without extending a quote or opening a provider connection.
 * @param cards - Verified, saved prompts and audio presence from the same quote.
 * @param root - Host-granted project root for this preview only.
 * @param signal - Abort on cancellation or loss of authority.
 * @param options - Optional local term list.
 * @returns Only card IDs, bounded findings and fixed local guidance.
 */
export async function savedShotReview(cards: readonly ReviewedShot[], root: string, signal: AbortSignal,
  options?: PromptRiskReviewOptions): Promise<SavedAdvice> {
  signal.throwIfAborted()
  const manifest = await readManifest(root, signal)
  signal.throwIfAborted()
  return {
    ...officialPromptReview(cards, 'saved', options),
    storyboard_review: {
      mode: 'advisory',
      cards: cards.map(({ storyboardId, prompt, hasAudio, episodeNumber }): ShotAdvice => {
        if (prompt.length > maxPromptLength) return { storyboard_id: storyboardId, status: 'not_checked' }
        return {
          storyboard_id: storyboardId,
          voice_continuity_review: voiceContinuityReview(prompt, hasAudio),
          asset_reference_review: officialAssetReview(manifest, prompt, episodeNumber),
        }
      }),
      next: '核对漏挂的角色与场景、错集引用及说话人。编号标签不能证明素材身份。缺清单、集号或未检查时按原卡和实际绑定逐项核实。',
    },
  }
}
