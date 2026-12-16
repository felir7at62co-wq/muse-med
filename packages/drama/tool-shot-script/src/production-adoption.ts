/** Register accepted native submissions without rewriting cards or treating source facts as media approval. */
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { nativeEpisodeScope, storyboardMaterials } from '@deepseek-ai/dsh-jubian-api'
import { readAcceptedProductionVideos } from '@deepseek-ai/dsh-tool-jubian'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { productionHash } from './production-plan.ts'
import { publishProductionManifestDocument } from './production-manifest.ts'
import type { ProductionManifestResult } from './production-manifest.ts'
import { parseShotScript } from './script.ts'

/** One explicitly mapped original package; neither filenames nor task order supply authored shot membership. */
export const existingProductionPackageSchema = z.object({
  index: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  shots: z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).min(1),
  storyboard_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  task_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  preview_path: z.string().min(1), idempotency_key: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict()

/** Explicit complete mapping supplied by the production Agent, independently verified against native receipts. */
export type ExistingProductionPackage = z.infer<typeof existingProductionPackageSchema>

function contains(root: string, target: string): boolean {
  const path = relative(root, target)
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
}

/**
 * Adopt an entire explicitly mapped episode using only frozen originals and accepted native receipts.
 * @param input - Current workspace, project, full authored source and ordered original packages.
 * @param limits - Existing deployment bounds and parser settings; no model selection or compilation occurs.
 * @param client - Native provider read transport.
 * @param ledger - Account-local original submission ledger.
 * @param signal - Cancellation before the local atomic publication.
 * @returns A complete local source manifest or refusal; existing different manifests and media reviews are preserved.
 */
export async function adoptExistingProduction(input: {
  workspace: string
  project_dir: string
  script: string
  episode: number
  packages: readonly ExistingProductionPackage[]
},
limits: { maxSourceBytes: number; maxShots: number; maxPackages: number; actionShotSeconds: number },
client: JubianClient, ledger: JubianLedger, signal: AbortSignal): Promise<ProductionManifestResult> {
  signal.throwIfAborted()
  const workspace = await realpath(input.workspace), root = await realpath(input.project_dir)
  const script = await realpath(resolve(root, input.script))
  if (!contains(workspace, root) || !contains(root, script)) throw new Error('既有来源登记须使用当前工作区内的项目和完整镜头脚本。')
  const sourceInfo = await lstat(script)
  if (!sourceInfo.isFile() || sourceInfo.size > limits.maxSourceBytes) throw new Error('完整镜头脚本不是受支持大小的普通文件。')
  const source = await readFile(script, { signal })
  if (source.byteLength > limits.maxSourceBytes) throw new Error('完整镜头脚本超过部署大小上限。')
  const authored = parseShotScript(new TextDecoder('utf-8', { fatal: true }).decode(source),
    { actionShotSeconds: limits.actionShotSeconds }).shots.map(shot => shot.shot)
  const declared = input.packages.flatMap(pack => pack.shots)
  if (authored.length === 0 || authored.length > limits.maxShots || new Set(authored).size !== authored.length
    || input.packages.length === 0 || input.packages.length > limits.maxPackages
    || input.packages.some((pack, index) => pack.index !== index + 1)
    || JSON.stringify(declared) !== JSON.stringify(authored)) {
    throw new Error('既有来源登记需要按原文顺序完整覆盖全部创作镜号的分包映射；不能用文件名、任务顺序或包号代替镜号。')
  }
  const configPath = join(root, 'project_config.json'), config = await readFile(configPath, { signal })
  const sourceHash = productionHash(source), configHash = productionHash(config)
  const checkInputs = async (): Promise<string | undefined> => {
    if (await realpath(resolve(root, input.script)) !== script || productionHash(await readFile(script, { signal })) !== sourceHash) return 'source_changed'
    if (productionHash(await readFile(configPath, { signal })) !== configHash) return 'project_binding_changed'
    return undefined
  }
  const target = { project_dir: root, episode: input.episode }
  const metadata = join(root, '.muse'), directory = join(metadata, 'production')
  for (const path of [metadata, directory]) {
    const entry = await lstat(path).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
      throw error
    })
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw new Error('制作登记目录必须是项目内的普通目录。')
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (await realpath(directory) !== directory) throw new Error('制作登记目录在读取期间变化。')
  return withFileLock(join(directory, `episode-${input.episode}.apply`), () =>
    publishProductionManifestDocument(target, async () => {
      const accepted = await readAcceptedProductionVideos(client, ledger, root, input.episode, input.packages, signal)
      const episodeIds = new Set(accepted.map(item => nativeEpisodeScope(item.preview.payload).episodeId))
      if (episodeIds.size !== 1) return { reason: 'episode_identity_conflict' }
      const tasks = accepted.map((item, index) => {
        const mapping = input.packages[index] as ExistingProductionPackage
        const model = z.record(z.string(), z.unknown()).parse(JSON.parse(String(item.preview.payload.modelConfig)))
        return { index: mapping.index, name: `P${mapping.index}`, shots: mapping.shots,
          storyboard_id: item.storyboard_id, task_id: item.task_id, preview_path: item.preview_path,
          idempotency_key: item.idempotency_key, submitted_request_sha256: item.request_sha256,
          accepted_response_sha256: item.response_sha256, ledger_record_id: item.ledger_record_id,
          prompt: model.prompt, requested_duration: model.duration,
          material_bindings: storyboardMaterials(item.preview.payload).materials }
      })
      return { document: { version: 1, operation: 'muse_production', method: 'adopt_existing', mode: 'advisory',
        media_acceptance: false, episode: String(input.episode).padStart(2, '0'), script_id: accepted[0].preview.scriptId,
        episode_id: [...episodeIds][0], source_path: script, source_sha256: sourceHash, video_tasks: tasks } }
    }, checkInputs, signal, true), { signal })
}
