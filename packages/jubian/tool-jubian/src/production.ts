/** Free production-plan publication through the existing storyboard write ledger. */
import { basename } from 'node:path'
import type { JubianClient } from '@deepseek-ai/dsh-jubian'
import { JubianError, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { readStoryboard, readVoiceSlot, referenceVideoModeCorrection,
  stableSha256, storyboardMaterials, trustedSubjectId } from '@deepseek-ai/dsh-jubian-api'
import { storyboardMethod } from './methods.ts'
import { corroborateAudioMetadata } from './audio-readback.ts'
import { getAudioAsset } from './audio-asset-read.ts'
import { productionRows } from './project-inventory.ts'
import { validateProjectBinding } from './native.ts'
import { readVideoSources, resolveVideoSourceOptions } from './video-sources.ts'
import { mismatchedProductionVoice, readVoiceCharacters, replacesOnlyDialogueVoice } from './video-voice-continuity.ts'
export { productionRows } from './project-inventory.ts'

type Row = Record<string, unknown>
const modelFields = ['modelId', 'platformId', 'standardId', 'modelGenerationTypeId', 'videoStandardId',
  'genType', 'ratio', 'resolution', 'duration', 'genNum']

function selectedImages(materials: Row[]) {
  return materials.filter(item => item.materialType === 'image').map(item => [Number(item.materialAssetId), String(item.materialKey)])
}

/** Complete live inventory, bounded by provider pagination rather than output truncation. */
export interface ProductionLibraryEntry {
  asset_id: number
  name: string
  kind: 'character' | 'scene' | 'prop' | 'voice'
  url: string | null
  material_id: string | null
  usable: boolean
  character_id?: string | undefined
  voice_period_id?: string | undefined
  duration_seconds?: number | undefined
}

function url(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try { const parsed = new URL(value); return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? value : null }
  catch (_error) { return null }
}

/** Read project image and voice candidates without generating or registering assets.
 * @param client - Authenticated transport.
 * @param scriptId - Bound remote project.
 * @param pageSize - Configured provider page size.
 * @param pageLimit - Configured maximum pages per inventory.
 * @param signal - Foreground cancellation.
 * @returns Live asset names, usable image references, and explicitly registered voice identities.
 */
export async function readProductionLibrary(client: JubianClient, scriptId: number, pageSize: number,
  pageLimit: number, signal: AbortSignal): Promise<ProductionLibraryEntry[]> {
  const assets = await productionRows(client, scriptId, 'asset', pageSize, pageLimit, signal)
  const materials = await productionRows(client, scriptId, 'material', pageSize, pageLimit, signal)
  const library: ProductionLibraryEntry[] = []
  for (const row of assets) {
    const kind = Number(row.assetType) === 1 ? 'character' : Number(row.assetType) === 2 ? 'scene' : Number(row.assetType) === 3 ? 'prop'
      : Number(row.assetType) === 4 ? 'voice' : null
    if (kind === null || typeof row.assetName !== 'string') continue
    const assetId = Number(row.id)
    const voiceDeletionUnclear = kind === 'voice' && row.deleted !== undefined
      && row.deleted !== 0 && row.deleted !== '0' && row.deleted !== false
    let active = String(row.delFlag) === '0' && !voiceDeletionUnclear
    const selected = materials.filter(item => Number(item.assetId) === assetId && Number(item.isUsed) === 1
      && String(item.hsAssetStatus).trim().toLowerCase() === 'active')
    const material = selected.length === 1 ? selected[0] : undefined
    let address = url(kind === 'voice' ? row.assetUrl : material?.assetUrl)
    const missingVoiceAddress = row.assetUrl == null || typeof row.assetUrl === 'string' && !row.assetUrl.trim()
    const possiblyActive = (active || row.delFlag == null) && !voiceDeletionUnclear
    if (kind === 'voice' && missingVoiceAddress && possiblyActive) {
      // The mixed asset list omits the source for some audio parents. The exact native detail
      // must corroborate the project, category, ID, name and active state before supplying a URL.
      signal.throwIfAborted()
      const detail = await getAudioAsset(client, scriptId, assetId, signal).catch((error: unknown) => {
        if (!(error instanceof JubianError)) throw error
        return null
      })
      signal.throwIfAborted()
      if (detail?.liveness === 'active' && detail.name === row.assetName) {
        address = url(detail.url)
        active = true
      }
    }
    const subjectId = material === undefined ? null : trustedSubjectId(material.hsAssetId)
    const materialId = subjectId === null ? null : String(subjectId)
    const voice = kind === 'voice' ? readVoiceSlot(row.assetName, scriptId) : undefined
    library.push({ asset_id: assetId, name: row.assetName, kind, url: address, material_id: materialId,
      usable: active && address !== null && (kind === 'voice' || materialId !== null),
      ...(voice === undefined ? {} : { character_id: voice.character_id, voice_period_id: voice.voice_period_id }),
    })
  }
  return library
}

/** One free card write; the caller supplies a complete reviewed package. */
export interface ProductionCardInput {
  project_dir: string
  script_id: number
  episode_id: number
  script_name: string
  episode: number
  name: string
  index: number
  prompt: string
  model: Row
  storyboard_id: number | null
  expected_snapshot_sha256: string | null
  images: { asset_id: number; material_key: string }[]
  /** Candidates for a card with no saved audio; shared character/period identities reach the binding verifier unchanged. */
  voices: ProductionLibraryEntry[]
  key: string
  page_size: number
  page_limit: number
}

interface ProductionCardReadback {
  card: ReturnType<typeof readStoryboard>
  sha256: string
}

/** Read the current card and its exact snapshot digest.
 * @param client - Authenticated transport.
 * @param storyboardId - Actual remote card ID.
 * @param voiceReview - Optional saved version, original order ledger and authored single-shot voice period to verify.
 * @returns Parsed card and digest of editable content, selectors and bindings, with an optional free recovery plan.
 */
export async function productionCard(client: JubianClient, storyboardId: number,
  voiceReview?: ProductionVoicePeriodOptions): Promise<ProductionCardReadback & { voicePeriodReview?: ProductionVoicePeriodReview }> {
  voiceReview?.signal.throwIfAborted()
  const current = await readProductionCard(client, storyboardId)
  if (!voiceReview) return current
  const review = await reviewProductionVoicePeriod(client, storyboardId, current, voiceReview)
  return review === undefined ? current : { ...current, voicePeriodReview: review }
}

async function readProductionCard(client: JubianClient, storyboardId: number): Promise<ProductionCardReadback> {
  const { data } = await client.request({ method: 'GET', path: `/aigc/storyboard/${storyboardId}` })
  const card = readStoryboard(data, storyboardId)
  const materialFields = ['materialAssetId', 'assetId', 'materialKey', 'materialType', 'materialUrl', 'fileName', 'sortOrder', 'audioDuration']
  const materials = storyboardMaterials(card.snapshot).materials.map(item => Object.fromEntries(materialFields
    .filter(key => item[key] !== undefined).map(key => [key, item[key]])))
  const config = { ...card.model_config }
  delete config.materialList
  return { card, sha256: stableSha256({ script_id: card.script_id, episode_id: card.snapshot.episodeId ?? null,
    episode_count: card.snapshot.episodeCount ?? null, name: card.name, sort_order: card.snapshot.sortOrder ?? null,
    model: config, materials }) }
}

function matchesAudioReferences(expected: Row[], materials: Row[]): boolean {
  const actual = materials.filter(row => row.materialType === 'audio')
  const fields = ['materialKey', 'materialUrl', 'fileName', 'materialName', 'assetId', 'materialAssetId', 'sortOrder', 'audioDuration']
  return actual.length === expected.length && expected.every((row, index) => fields.every(field =>
    row[field] === undefined || Object.is((actual[index] as Row)[field] ?? null, row[field])))
}

async function noOriginalVideoOrder(client: JubianClient, ledger: JubianLedger,
  original: { script_id: number; project_dir: string; storyboard_id: number }, card: Row, signal: AbortSignal) {
  const originalKnown = (await ledger.records()).some(record => record.method === 'storyboard_native_submit'
    && record.script_id === original.script_id && record.outcome !== 'not_sent'
    && (record.video_storyboard_id === original.storyboard_id
      || basename(record.video_preview_path ?? '').startsWith(`storyboard-${original.storyboard_id}-`)))
  if (originalKnown) return false
  const history = await readVideoSources(client, original, resolveVideoSourceOptions(), signal, undefined, card)
  return history.complete && history.status === 'none_found' && history.coverage.tasks_found === 0
}

interface ProductionVoicePeriodOptions {
  ledger: JubianLedger
  signal: AbortSignal
  project_dir: string
  script_id: number
  episode_id: number
  snapshot_sha256: string
  source_sha256: string
  shot: number
  character_id: string
  voice_period_id: string
  replacement: { asset_id: number; url: string; duration_seconds: number } | undefined
}

type ProductionVoicePeriodReview = { status: 'current_card_changed'; next: string } | {
  status: 'voice_period_rebind_required'
  voice_period_review: {
    shot: number
    character_id: string
    expected_period_id: string
    bound_period_id: string
    bound_asset_id: number
    bound_material_key: string
    source_sha256: string
    snapshot_sha256: string
    recovery: Row
  }
  next: string
}

async function reviewProductionVoicePeriod(client: JubianClient, storyboardId: number,
  current: ProductionCardReadback, target: ProductionVoicePeriodOptions): Promise<ProductionVoicePeriodReview | undefined> {
  const { project_dir, script_id, ledger, signal } = target
  const changed: ProductionVoicePeriodReview = { status: 'current_card_changed', next: '原卡回读后已变化，保留当前版本；免费刷新本镜制作方案。' }
  if (current.sha256 !== target.snapshot_sha256 || current.card.script_id !== script_id
    || current.card.snapshot.episodeId !== target.episode_id) return changed
  const { project_root } = await validateProjectBinding(project_dir, script_id)
  const config = current.card.model_config
  const mismatch = mismatchedProductionVoice({ payload: { ...current.card.snapshot, modelConfig: JSON.stringify(config) } },
    await readVoiceCharacters(project_root), target.character_id, target.voice_period_id)
  if (!mismatch) return
  const evidence = { shot: target.shot, character_id: target.character_id, expected_period_id: target.voice_period_id,
    bound_period_id: mismatch.period_id, bound_asset_id: mismatch.asset_id, bound_material_key: mismatch.material_key,
    source_sha256: target.source_sha256, snapshot_sha256: current.sha256 }
  const resolution = (recovery: Row, next: string): ProductionVoicePeriodReview => ({
    status: 'voice_period_rebind_required', voice_period_review: { ...evidence, recovery }, next,
  })
  const refresh = () => resolution({ status: 'refresh_required' },
    '本镜发声者已绑定另一时期；免费刷新本镜现有声线与原卡回读，只采用同一角色、所需时期的已登记样本。其他镜头继续。')
  const replacement = target.replacement
  if (!replacement || typeof config.prompt !== 'string') return refresh()
  const original = { project_dir, script_id, storyboard_id: storyboardId }
  if (!await noOriginalVideoOrder(client, ledger, original, current.card.snapshot, signal)) {
    return resolution({ status: 'reconcile_original', tool: 'jubian_storyboard', arguments: { ...original, method: 'sources' } },
      '本镜发声者已绑定另一时期；先按本卡原单、原键只读核对历史，不改绑或另发生成。其他镜头继续。')
  }
  signal.throwIfAborted()
  const materialKey = `voice_${replacement.asset_id}`
  const prompt = config.prompt.replaceAll(/@\[([^\]\n]+)\]\(([^()\s]+)\)/gu,
    (marker: string, _label: string, key: string) => key === mismatch.material_key ? `@[${mismatch.name}](${materialKey})` : marker)
  if (prompt === config.prompt) return refresh()
  try {
    const preview = await storyboardMethod(client, ledger, { ...original, method: 'audio_preview', prompt, audio_references: [{
      materialType: 'audio', materialKey, materialUrl: replacement.url, fileName: mismatch.name,
      sortOrder: 1, audioDuration: replacement.duration_seconds, audio_asset_id: replacement.asset_id,
      character_id: target.character_id, voice_period_id: target.voice_period_id,
    }] })
    signal.throwIfAborted()
    const afterPreview = await readProductionCard(client, storyboardId)
    if (afterPreview.sha256 !== current.sha256 || stableSha256(afterPreview.card.model_config) !== stableSha256(config)) return changed
    if (preview.status !== 'ready' || typeof preview.preview_path !== 'string' || typeof preview.fingerprint !== 'string') return refresh()
    return resolution({ status: 'ready', tool: 'jubian_storyboard', arguments: { ...original, method: 'audio_apply',
      preview_path: preview.preview_path, expected_fingerprint: preview.fingerprint, idempotency_key: preview.fingerprint } },
    '本镜发声者已绑定另一时期；按返回的动作免费改绑并核对回读。成功后重新准备此卡；需要来源清单时，用原卡 update 再 apply。')
  } catch (error) {
    if (!(error instanceof JubianError)) throw error
    return refresh()
  }
}

/** Save one production package without calling any paid generation method.
 * Missing storyboard audio display metadata requires exact corroboration from one saved model audio row.
 * @param client - Authenticated transport.
 * @param ledger - Existing account-local storyboard ledger.
 * @param input - Frozen package and original expected card version.
 * @param signal - Checked before each possible remote mutation.
 * @returns Actual card identity, readback and any unbound voice candidates. Unknown creation never retries with another key.
 */
export async function publishProductionCard(client: JubianClient, ledger: JubianLedger, input: ProductionCardInput,
  signal: AbortSignal): Promise<Row> {
  if (input.images.length > 0 && referenceVideoModeCorrection(input.model) !== undefined) {
    return { status: 'reference_video_mode_needs_update', paid_requests: 0,
      next: '旧方案包含图片，但冻结的是欢畅 Seedance 2.5 提示词模式。用 muse_production update 刷新方案并核对参考图模式，再发布。' }
  }
  let id = input.storyboard_id
  let prompt = input.prompt
  let oldAudio: Row[] = []
  const run = (args: Parameters<typeof storyboardMethod>[2]) => {
    signal.throwIfAborted()
    return storyboardMethod(client, ledger, args)
  }
  if (id === null) {
    const recorded = await ledger.find(`${input.key}-create`)
    const boards = await productionRows(client, input.script_id, 'storyboard', input.page_size, input.page_limit, signal)
    const existing = boards.filter(row => Number(row.episodeId) === input.episode_id && row.storyboardName === input.name)
    if (!recorded && existing.length) return { status: 'current_card_changed', paid_requests: 0,
      next: '预览后出现了同集同名卡；update回读实际原卡，不重复创建。' }
    const result = await run({ method: 'create', idempotency_key: `${input.key}-create`, body: {
      scriptId: input.script_id, episodeId: input.episode_id, episodeCount: input.episode,
      scriptName: input.script_name, storyboardName: input.name, sortOrder: input.index - 1,
      isGenerate: 0, modelConfig: JSON.stringify(input.model),
    } })
    const data = result.data
    const candidate = typeof data === 'number' ? data : data && typeof data === 'object' && !Array.isArray(data)
      ? Number((data as Row).id) : NaN
    if (Number.isSafeInteger(candidate) && candidate > 0) id = candidate
    const existingCard = existing[0]
    if (id === null && recorded && existing.length === 1 && existingCard !== undefined) {
      const current = await productionCard(client, Number(existingCard.id))
      if (current.card.model_config.prompt === input.prompt) id = current.card.storyboard_id
    }
    if (id === null) return { status: 'reconcile_required', name: input.name, original_key: `${input.key}-create`,
      paid_requests: 0, next: '创建回执没有唯一卡ID；只查询同项目、同集、同名卡核对，不换key重建。' }
  } else {
    const current = await productionCard(client, id)
    if (input.expected_snapshot_sha256 !== current.sha256) return { status: 'current_card_changed', storyboard_id: id,
      paid_requests: 0, current: current.card, next: '原卡在预览后发生变化；保留用户和协作者当前版本，重新预览差异后再修改。' }
    const materials = storyboardMaterials(current.card.snapshot).materials
    oldAudio = materials.filter(item => item.materialType === 'audio')
    const config = current.card.model_config
    const original = { script_id: input.script_id, project_dir: input.project_dir, storyboard_id: id }
    const sameSelection = oldAudio.length === 1 && !input.voices.length && current.card.script_id === input.script_id
      && current.card.snapshot.episodeId === input.episode_id && current.card.snapshot.episodeCount === input.episode
      && current.card.name === input.name && modelFields.every(field => String(config[field]) === String(input.model[field]))
      && JSON.stringify(selectedImages(materials)) === JSON.stringify(input.images.map(item => [item.asset_id, item.material_key]))
    const audioPayload = { ...current.card.snapshot, modelConfig: JSON.stringify(config) }
    if (sameSelection && await replacesOnlyDialogueVoice({ payload: audioPayload }, prompt,
      async () => readVoiceCharacters((await validateProjectBinding(input.project_dir, input.script_id)).project_root))) {
      if (!await noOriginalVideoOrder(client, ledger, original, current.card.snapshot, signal)) {
        return { status: 'voice_update_reconcile_required', storyboard_id: id, paid_requests: 0,
          next: '先按本卡原单、原键核对历史；已有或不明的生成只查证，不发送新的付费请求。' }
      }
      const preview = await run({ ...original, method: 'audio_preview', prompt, audio_references: [] })
      const unchanged = await productionCard(client, id)
      if (unchanged.sha256 !== current.sha256 || stableSha256(unchanged.card.model_config) !== stableSha256(config)) {
        return { status: 'current_card_changed', storyboard_id: id, paid_requests: 0,
          next: '原卡发生变化，保留当前版本；先免费核对本镜的原对白引用，不提交旧预览。' }
      }
      const applied = await run({ ...original, method: 'audio_apply', preview_path: String(preview.preview_path),
        expected_fingerprint: String(preview.fingerprint), idempotency_key: String(preview.fingerprint) })
      if (applied.status !== 'applied' || applied.verified_readback !== true) return { ...applied, storyboard_id: id }
      oldAudio = []
    } else {
      if (oldAudio.length) prompt += '\n声音参考：' + oldAudio.map(item => `@[${String(item.fileName ?? item.materialName)}](${String(item.materialKey)})`).join('、')
      const preview = await run({ ...original, method: 'edit_preview',
        changes: { prompt, duration: Number(input.model.duration), name: input.name, episode_id: input.episode_id,
          modelId: String(input.model.modelId), platformId: String(input.model.platformId),
          ratio: String(input.model.ratio), resolution: String(input.model.resolution), genType: Number(input.model.genType) } })
      const applied = await run({ ...original, method: 'edit_apply',
        preview_path: String(preview.preview_path), idempotency_key: String(preview.fingerprint) })
      if (!['applied', 'needs_reselect', 'replayed'].includes(String(applied.status))) return { ...applied, storyboard_id: id }
    }
  }
  const saved = await productionCard(client, id)
  if (saved.card.script_id !== input.script_id || saved.card.snapshot.episodeId !== input.episode_id
    || saved.card.model_config.prompt !== prompt || !matchesAudioReferences(oldAudio, storyboardMaterials(saved.card.snapshot).materials)) {
    return { status: 'readback_mismatch', storyboard_id: id, paid_requests: 0, verified_readback: saved.card }
  }
  const selection = await run({ method: 'select_assets', storyboard_id: id, selections: input.images,
    idempotency_key: `${input.key}-images` })
  if (!['applied', 'already_applied'].includes(String(selection.status))) return { ...selection, storyboard_id: id }
  const measured = input.voices.flatMap(voice => voice.usable && voice.url && voice.duration_seconds !== undefined
    ? [{ ...voice, url: voice.url, duration_seconds: voice.duration_seconds }] : [])
  let expectedAudio = oldAudio
  if (!oldAudio.length && measured.length) {
    prompt += '\n本包声音参考：' + measured.map(voice => `@[${voice.name}](voice_${voice.asset_id})`).join('、')
    expectedAudio = measured.map((voice, index) => ({ materialType: 'audio', materialKey: `voice_${voice.asset_id}`,
      materialUrl: voice.url, fileName: voice.name, sortOrder: index + 1, audioDuration: voice.duration_seconds,
      audio_asset_id: voice.asset_id,
      ...(voice.character_id === undefined ? {} : { character_id: voice.character_id }),
      ...(voice.voice_period_id === undefined ? {} : { voice_period_id: voice.voice_period_id }) }))
    const preview = await run({ method: 'audio_preview', script_id: input.script_id, project_dir: input.project_dir,
      storyboard_id: id, prompt, audio_references: expectedAudio })
    const applied = await run({ method: 'audio_apply', script_id: input.script_id, project_dir: input.project_dir,
      storyboard_id: id, preview_path: String(preview.preview_path), expected_fingerprint: String(preview.fingerprint),
      idempotency_key: String(preview.fingerprint) })
    if (applied.status !== 'applied' || applied.verified_readback !== true) return { ...applied, storyboard_id: id }
  }
  const after = await productionCard(client, id)
  const config = after.card.model_config
  const materials = storyboardMaterials(after.card.snapshot).materials
  const modelMaterials = storyboardMaterials({ storyboardMaterialList: config.materialList ?? [] }).materials
  const audio = materials.filter(item => item.materialType === 'audio')
    .map((row, index) => corroborateAudioMetadata(row, expectedAudio[index], modelMaterials))
  const imageIdentity = selectedImages(materials)
  if (config.prompt !== prompt || modelFields.some(field => String(config[field]) !== String(input.model[field]))
    || !matchesAudioReferences(expectedAudio, audio) || !matchesAudioReferences(expectedAudio, modelMaterials)
    || JSON.stringify(imageIdentity) !== JSON.stringify(input.images.map(item => [item.asset_id, item.material_key]))) {
    return { status: 'readback_mismatch', storyboard_id: id, paid_requests: 0, verified_readback: after.card,
      next: '最终原卡与本次模型、提示词、图片或音频绑定不一致；保留原回执核对。' }
  }
  const bound = new Set(measured.filter(voice => expectedAudio.some(row => row.materialKey === `voice_${voice.asset_id}`
    && row.materialUrl === voice.url && Number(row.audioDuration) === voice.duration_seconds)).map(voice => voice.asset_id))
  const unbound = input.voices.filter(voice => !bound.has(voice.asset_id)).map(voice => voice.asset_id)
  return { status: 'saved', storyboard_id: id, verified_readback: after.card, snapshot_sha256: after.sha256,
    paid_requests: 0, unbound_voice_ids: unbound,
    next: '卡片已保存并真实回读；这只证明写入结果。Muse对照本镜需求和实际图片／音频复检，再按任务授权prepare_video；未生成。'
      + (oldAudio.length && unbound.length
        ? ' 此原卡保留了原引用，unbound_voice_ids 不是已绑定声线。先查原单，按原稿逐镜核对同一角色及所需时期；仅在已确认应换且有同项目已采用参考时，对此原卡用 audio_preview/audio_apply 免费改绑并回读两列，再免费准备。时期不明不据候选或年龄文字换声。'
        : '') }
}
