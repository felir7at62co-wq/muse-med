/** Verify an explicitly unattended render's existing music decision before media encoding. */
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { parse, resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { requireProjectAudioFile } from './audio.ts'
import { checkMusicDecision } from './bgm.ts'
import { fileSha256 } from './cache.ts'
import type { RenderResumeFile } from './render-resume.ts'
import type { DeliveryRenderInputs } from './source-record.ts'

/**
 * Explain how to repair failed music evidence with the native composer.
 * @param reason - Cause of the failed evidence check.
 * @returns The render error with recovery guidance for the current music decision.
 */
export function renderMusicEvidenceError(reason: unknown): HarnessError {
  const detail = reason instanceof Error ? reason.message : String(reason)
  return new HarnessError(`严格配乐预检未通过：${detail}。采用配乐时请保留当前选曲和时间线，使用本地 drama_bgm compose 得到同源 WAV 和收据后续跑。明确不加配乐时请使用 no_bgm 和本集空段计划。`,
    'RENDER_BGM_EVIDENCE_REQUIRED', { cause: reason })
}

/** Hash the same bytes that are passed to the decision validator. */
async function capturedText(project: string, path: string, receipt: boolean) {
  const actual = await requireProjectAudioFile(project, path)
  if (receipt) {
    const file = await lstat(path)
    if (!file.isFile() || file.size > 2_097_152) throw new Error('配乐合成收据必须是普通文件且不能超过 2 MiB')
  }
  const bytes = await readFile(actual)
  return { text: bytes.toString('utf8'), file: { path, sha256: createHash('sha256').update(bytes).digest('hex') } }
}

/**
 * Reuse the explicit receipt or the native composer sidecar next to the selected WAV.
 * @param input - Actual render inputs after lifetime, mix profile and project policy resolution.
 * @returns The existing decision's binding and the bytes that must match the resumable render.
 */
export async function preflightRenderMusicDecision(input: {
  readonly project: string
  readonly episode: string
  readonly bodyEnd: number
  readonly timelinePath: string
  readonly mode: 'music' | 'none'
  readonly gain: number
  readonly plan?: string
  readonly bed?: string
  readonly generation?: string
}): Promise<{ binding: NonNullable<DeliveryRenderInputs['music']>; files: readonly RenderResumeFile[] }> {
  try {
    if (input.plan === undefined) throw new Error('缺少本集配乐计划 bgm_plan')
    const planPath = resolve(input.project, input.plan)
    const plan = await capturedText(input.project, planPath, false)
    const decision = { project: input.project, episode: input.episode, bodyEnd: input.bodyEnd,
      timelinePath: input.timelinePath, mode: input.mode, gain: input.gain, planPath, planText: plan.text }
    const binding = { mode: input.mode, gain: input.gain, plan_path: planPath }
    if (input.mode === 'none') {
      checkMusicDecision(decision)
      return { binding, files: [plan.file] }
    }
    if (input.bed === undefined) throw new Error('缺少实际采用的 BGM')
    const bedPath = resolve(input.project, input.bed)
    const wav = parse(bedPath)
    const generationPath = input.generation === undefined
      ? (wav.ext.toLowerCase() === '.wav' ? resolve(wav.dir, `${wav.name}.generation.json`) : undefined)
      : resolve(input.project, input.generation)
    if (generationPath === undefined) throw new Error('缺少所用 BGM 的合成收据 bgm_generation')
    const generation = await capturedText(input.project, generationPath, true)
    const bedSha = await fileSha256(await requireProjectAudioFile(input.project, bedPath))
    checkMusicDecision({ ...decision, bedPath, bedSha, generationText: generation.text })
    return { binding: { ...binding, bed_path: bedPath, generation_path: generationPath },
      files: [plan.file, { path: bedPath, sha256: bedSha }, generation.file] }
  } catch (error) {
    throw renderMusicEvidenceError(error)
  }
}
