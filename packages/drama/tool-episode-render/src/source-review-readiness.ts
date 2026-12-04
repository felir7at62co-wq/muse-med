/** Inventory evidence work for every compiled package before handing off listening. */
import { createHash } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { sourceContentChecks } from './approved-sources.ts'
import { episodeNumberOf, episodePaths } from './paths.ts'
import { scopedBytes } from './stage-candidate-review.ts'

const metadataLimit = 8 * 1024 * 1024
const id = z.number().int().positive()
const digest = z.hash('sha256')
const record = z.record(z.string(), z.unknown())
const file = z.string().refine(value => value.trim() !== '')
const artifact = z.object({ path: file, sha256: digest })
const sourceEvidence = z.object({ media_path: file, media_sha256: digest,
  ocr: z.union([artifact, z.array(artifact).min(1)]), inspection: artifact.extend({ session_id: file, review_id: file }) })
const packagePlan = z.object({ episode: z.string(), video_tasks: z.array(z.object({ shots: z.array(id).min(1) })).min(1).max(500) })
const reviewStatus = z.enum(['approved', 'pending', 'unverified', 'rejected'])
const selectionDocument = z.object({ shots: z.array(z.unknown()) })
const sourceRow = z.object({ shot: id, package: id, video: file, audio: file.optional(),
  sha256: z.unknown().optional(), audio_sha256: z.unknown().optional() })

function parseJson(bytes: Buffer | undefined): unknown {
  if (bytes === undefined) return undefined
  try { return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')) }
  catch (error) { if (error instanceof SyntaxError) return undefined; throw error }
}

/** Register a read-only source evidence inventory with the renderer's tools.
 * @param ctx - Renderer registry scope.
 */
export function registerSourceReviewReadiness(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'drama_source_review_readiness',
    description: '只读列出本集全部已编译分包的选源与审看片证据。先完成各包 automatable_evidence_missing 内可独立补齐的材料和待核画面。'
      + 'listening_pending 仅列出明确记录为 awaiting_human_listening 的说话人或音画同步。'
      + '返回的是声明清单，正式源片、人工试听和交付各自仍需实际复验。',
    parameters: {
      project: { type: 'string', required: true, description: '项目根目录。仅读取项目内分包、选源和审核 JSON。' },
      episode: { type: 'integer', required: true, description: '正整数集号。' },
      shots: { type: 'string', description: '可选的当前选源清单（相对 project 或绝对路径）。省略时读取 editing/<集>-sources.json。' },
    },
    output: { schema: { type: 'json' }, render: (_args, result): ContentBlock[] => [{ type: 'text', text: JSON.stringify(result) }] },
    async execute({ project, episode, shots }, { agent, signal }) {
      const session = agent?.session
      if (session === undefined) throw new Error('请在当前 Muse 制作会话中盘点源片。')
      const fs = ctx.get('fs'), sandbox = ctx.get('sandboxPolicy')
      if (fs === undefined || sandbox === undefined) throw new Error('当前会话缺少工作区读取服务。')
      if (!Number.isSafeInteger(episode) || episode < 1) throw new Error('episode 必须是正整数。')
      signal.throwIfAborted()
      const policy = sandbox.resolve({ session })
      const [workspace, target] = await Promise.all([
        fs.resolve(policy.workspaceRoot, { signal }), fs.resolve(project, { cwd: policy.workspaceRoot, signal }),
      ])
      const projectPath = fs.processPath(target)
      if (!isAbsolute(projectPath) || !fs.contains(workspace, target) || (await fs.stat(target, signal))?.type !== 'directory') {
        throw new Error('项目必须位于当前授权工作区内。')
      }
      const paths = episodePaths(projectPath, episodeNumberOf(episode))
      const selectionTarget = await fs.resolve(shots ?? paths.sources, { cwd: projectPath, signal })
      const selectionPath = fs.processPath(selectionTarget)
      if (!isAbsolute(selectionPath) || !fs.contains(target, selectionTarget)) throw new Error('选源清单必须位于当前项目内。')
      const [planByte, selectionByte] = await Promise.all([
        scopedBytes(paths.project, resolve(paths.project, 'episode_packages', paths.episode, 'package.json'), metadataLimit),
        scopedBytes(paths.project, selectionPath, metadataLimit),
      ])
      const plan = packagePlan.safeParse(parseJson(planByte)).data
      if (plan === undefined || planByte === undefined || plan.episode !== paths.episode) throw new Error('无法读取本集当前编译分包清单。')
      if (shots !== undefined && selectionByte === undefined) throw new Error('无法读取指定的项目内选源清单。')
      const selection = selectionDocument.safeParse(parseJson(selectionByte)).data
      const selected = new Map<number, z.infer<typeof sourceRow>[]>()
      for (const entry of selection?.shots ?? []) {
        const row = sourceRow.safeParse(entry).data
        if (row === undefined) continue
        const group = selected.get(row.package) ?? []
        group.push(row)
        selected.set(row.package, group)
      }
      const packageSha = createHash('sha256').update(planByte).digest('hex')
      const packages = []
      for (const [index, task] of plan.video_tasks.entries()) {
        signal.throwIfAborted()
        const pack = index + 1
        const selections = (selected.get(pack) ?? []).filter(shot => task.shots.includes(shot.shot)).map(shot => ({ ...shot,
          video: resolve(paths.project, shot.video), audio: resolve(paths.project, shot.audio ?? shot.video) }))
        const selectionComplete = selections.length === task.shots.length
          && new Set(selections.map(shot => shot.shot)).size === task.shots.length
        const reviewPath = resolve(paths.project, 'reviews', `ep${paths.episode}-p${String(pack).padStart(2, '0')}.json`)
        const review = record.safeParse(parseJson(await scopedBytes(paths.project, reviewPath, metadataLimit))).data
        const missing: string[] = []
        const listeningPending: string[] = []
        const assessmentsPending: string[] = []
        if (!selectionComplete) missing.push('selected_source')
        if (review === undefined) missing.push('review_record', 'review_frames', 'source_qa.selected')
        else {
          const videoPath = typeof review.video_path === 'string' ? resolve(paths.project, review.video_path) : undefined
          const audioPath = typeof review.audio_path === 'string' ? resolve(paths.project, review.audio_path) : videoPath
          const current = review.package === pack && (review.episode === paths.episode || review.episode === episode)
            && review.package_sha256 === packageSha && digest.safeParse(review.video_sha256).success
            && selections.every(shot => shot.video === videoPath && shot.audio === audioPath
              && (shot.sha256 === undefined || shot.sha256 === review.video_sha256)
              && (shot.audio_sha256 === undefined || shot.audio_sha256 === (review.audio_sha256 ?? review.video_sha256)))
          if (!current) missing.push('current_source_binding')
          if (!z.array(file).min(1).safeParse(review.review_frames).success) missing.push('review_frames')
          if (review.local_dialogue_patch === undefined && !file.safeParse(review.original_download_receipt_path).success) {
            missing.push('original_download_receipt_path')
          }
          const qa = record.safeParse(review.source_qa).data
          const selectedQa = sourceEvidence.safeParse(qa?.selected).data
          if (!current || qa?.version !== 1 || selectedQa === undefined || resolve(paths.project, selectedQa.media_path) !== videoPath
            || selectedQa.media_sha256 !== review.video_sha256) missing.push('source_qa.selected')
          const localRepair = record.safeParse(review.local_clip_repair).data
          if (review.subtitle_cleanup === 'clean' || localRepair !== undefined) {
            const originalQa = sourceEvidence.safeParse(qa?.original).data
            const originalPath = localRepair === undefined ? audioPath : localRepair.original_path
            const originalSha = localRepair === undefined ? review.audio_sha256 : localRepair.original_sha256
            if (originalQa === undefined || typeof originalPath !== 'string'
              || resolve(paths.project, originalQa.media_path) !== resolve(paths.project, originalPath)
              || originalQa.media_sha256 !== originalSha) missing.push('source_qa.original')
          }
          const content = record.safeParse(review.content_review).data
          for (const assessment of [...sourceContentChecks, 'embedded_subtitles'] as const) {
            const status = content?.[assessment]
            if (status === (assessment === 'embedded_subtitles' ? 'absent' : 'pass')) continue
            if (current && selectionComplete && status === 'awaiting_human_listening'
              && (assessment === 'voice_and_speaker' || assessment === 'av_sync')) listeningPending.push(assessment)
            else assessmentsPending.push(assessment)
          }
        }
        packages.push({ package: pack, shots: task.shots,
          selected_sources: selections.map(({ shot, video, audio }) => ({ shot, video, audio })), review_path: reviewPath,
          review_status: reviewStatus.safeParse(review?.status).data ?? 'missing_or_invalid',
          automatable_evidence_missing: missing, listening_pending: listeningPending, assessments_pending: assessmentsPending })
      }
      signal.throwIfAborted()
      return { status: 'inventory_only', project: paths.project, episode: paths.episode, selected_manifest: selectionPath, packages }
    },
  }))
}
