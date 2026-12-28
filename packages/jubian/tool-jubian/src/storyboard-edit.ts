/** Frozen previews and free in-place edits of existing Jubian storyboard cards. */
import { join } from 'node:path'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import type { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { audioMarkerName, isAudioMaterial, markerLabel, normalizedPrompt, promptMarkerOccurrences, promptMarkers,
  resolveVideoModel, stableJson, stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { atomicWriteJson, positiveInteger, validateProjectBinding } from './native.ts'
import type { ImageBatchOptions, MethodArgs } from './methods.ts'
import { bodyHash, need, requireKey, writeUnderLedger } from './write.ts'
import { markReselection } from './reselection.ts'
import { readPreparedJson } from './prepared-file.ts'
import { promptRiskReview } from './prompt-risk.ts'
import type { PromptRiskReviewOptions } from './prompt-risk.ts'

/** Prompt-write guidance returned before free edits, without approval state or an additional tool step. */
export const STORYBOARD_WRITE_REMINDER = '写入前请按系统提示词中的固定自检清单自主核对本次修改。'

type Row = Record<string, unknown>
const MODEL_KEYS = ['modelId', 'platformId', 'ratio', 'resolution', 'genType', 'duration', 'genNum'] as const
const BOARD_FIELDS = { name: 'storyboardName', episode_id: 'episodeId', sort_order: 'sortOrder' } as const
const AUDIT_KEYS = ['updateTime', 'updateBy', 'createTime', 'createBy'] as const
interface Edit { storyboard_id: number; changes: Row }
interface Target {
  storyboard_id: number
  before_hash: string
  expected_hash: string
  request_hash: string
  before: Row
  after: Row
  selection_status: 'unchanged' | 'needs_reselect'
  prompt_keys: string[]
  selected_keys: unknown[]
}
interface Plan {
  version: 1 | 2
  operation: 'storyboard_edit'
  script_id: number
  edits: Edit[]
  targets: Target[]
  fingerprint: string
}
function invalid(detail: string): never { throw new JubianError('INVALID_ARGUMENT', detail) }
function fail(detail: string): never { throw new JubianError('CONTRACT_CHANGED', detail) }
function object(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('Expected a JSON object')
  return value as Row
}
function changesOf(value: unknown): Row {
  const changes = object(value)
  const allowed = [...MODEL_KEYS, 'prompt', ...Object.keys(BOARD_FIELDS)]
  if (!Object.keys(changes).length || Object.keys(changes).some(key => !allowed.includes(key))) {
    invalid('changes accepts only prompt/modelId/platformId/ratio/resolution/genType/duration/genNum/name/episode_id/sort_order')
  }
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'sort_order') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid('sort_order must be a nonnegative integer')
    } else if (['genType', 'duration', 'genNum', 'episode_id'].includes(key)) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid(`${key} must be a positive integer`)
    } else if (typeof value !== 'string' || !value.trim()) invalid(`${key} must be nonempty text`)
  }
  return structuredClone(changes)
}
function editsOf(value: unknown, limits: ImageBatchOptions): Edit[] {
  if (!Array.isArray(value) || !value.length || value.length > limits.maxItems) {
    invalid(`edits must contain 1..${limits.maxItems} items`)
  }
  const edits = value.map((raw) => {
    const item = object(raw)
    if (Object.keys(item).some(key => key !== 'storyboard_id' && key !== 'changes')) invalid('Unknown edit item field')
    return { storyboard_id: positiveInteger(item.storyboard_id), changes: changesOf(item.changes) }
  }).sort((a, b) => a.storyboard_id - b.storyboard_id)
  if (new Set(edits.map(item => item.storyboard_id)).size !== edits.length) invalid('Duplicate storyboard_id')
  return edits
}
function configOf(board: Row): Row {
  const raw = board.modelConfig
  if (raw === null || raw === undefined || raw === '') return {}
  if (typeof raw !== 'string') return object(raw)
  try { return object(JSON.parse(raw)) }
  catch (error) { return fail(error instanceof JubianError ? error.message : 'Invalid modelConfig JSON') }
}
function materialsOf(board: Row): unknown[] {
  const raw = board.storyboardMaterialList
  if (raw === null || raw === undefined || raw === '') return []
  let rows: unknown = raw
  if (typeof raw === 'string') {
    try { rows = JSON.parse(raw) }
    catch { return fail('Invalid storyboardMaterialList JSON') }
  }
  if (!Array.isArray(rows)) return fail('Invalid storyboardMaterialList')
  return rows
}
function snapshot(board: Row): Row {
  const { isGenerate: _generate, ...rest } = board
  return { ...rest, modelConfig: configOf(board), storyboardMaterialList: materialsOf(board) }
}
function comparable(board: Row, version: Plan['version']): Row {
  const state = snapshot(board)
  const config = { ...configOf(board) }
  if (config.duration !== undefined) {
    try { config.duration = positiveInteger(config.duration) }
    catch (error) {
      if (!(error instanceof JubianError)) throw error
      // Prompt-only repairs retain malformed durations without changing their meaning.
    }
  }
  state.modelConfig = config
  state.storyboardMaterialList = materialsOf(board).map(row => Object.fromEntries(Object.entries(object(row))
    // Jubian can assign the saving operator to the rebuilt material relation.
    .filter(([field]) => field !== 'id' && !(version === 2 && field === 'userId')
      && !(AUDIT_KEYS as readonly string[]).includes(field))))
  return Object.fromEntries(Object.entries(state).filter(([key]) => !(AUDIT_KEYS as readonly string[]).includes(key)))
}
function view(board: Row): Row {
  const config = configOf(board)
  const result: Row = {}
  for (const [key, field] of Object.entries(BOARD_FIELDS)) result[key] = board[field] ?? null
  for (const key of ['prompt', ...MODEL_KEYS, 'standardId', 'modelGenerationTypeId', 'videoStandardId']) {
    result[key] = config[key] ?? null
  }
  return result
}
function markers(value: unknown): { name: string; key: string }[] {
  if (typeof value !== 'string') return []
  return promptMarkers(normalizedPrompt(value))
}

/** Project material rows requested by the advisory review's single read. */
const MARKER_REVIEW_PAGE_SIZE = 1000
/** Unreadable references one card's review lists. */
const MARKER_REVIEW_ENTRY_LIMIT = 20
/** Unreadable references all cards of one review list together. */
const MARKER_REVIEW_TOTAL_LIMIT = 40

/** Why one prompt marker could not be confirmed against this project's materials. */
export type UnreadableReferenceReason = 'unresolved' | 'other_project' | 'type_mismatch'

/** One prompt marker the advisory review could not confirm. */
export interface UnreadableReference {
  /** The material key, bounded for tool output. */
  key: string
  /** The marker display name, bounded for tool output. */
  name: string
  /** The slot the marker occupies: audio by its name or project asset, image otherwise. */
  slot: 'image' | 'audio'
  reason: UnreadableReferenceReason
}

/** One card's advisory marker review; nothing here blocks a save. */
export interface SubjectMarkerReviewCard {
  storyboard_id: number
  status: 'ok' | 'image_marker_missing' | 'unreadable_references' | 'image_marker_missing_and_unreadable_references'
  image_markers: number
  audio_markers: number
  unreadable_references: UnreadableReference[]
  /** Entries the bounded list left out; they still count toward the status. */
  omitted_unreadable_references: number
}

/** The read-only `@[display](key)` review attached to an edit preview or save. */
export interface SubjectMarkerReview {
  status: 'ok' | 'needs_attention' | 'unavailable'
  cards: SubjectMarkerReviewCard[]
  /** One sentence for the caller, or an empty string when nothing needs attention. */
  next: string
}

/** One saved card material the review can link a prompt key to. */
interface SavedMarkerMaterial {
  /** The prompt key the saved row binds. */
  key: string
  /** The trusted identity a project row must carry, when the saved row states one. */
  identity: string | null
  /** Whether the saved row is an uploaded audio reference. */
  audio: boolean
}

/** One card's saved prompt and the materials it already binds. */
interface MarkerReviewCard { storyboard_id: number; prompt: string; savedMaterials: SavedMarkerMaterial[] }

/** One project material row reduced to what a prompt key can be checked against. */
interface ReviewMaterial { scriptId: number | null; audio: boolean }

/** Identity strings one provider row exposes for a prompt key. */
function reviewIdentities(row: Row): string[] {
  return ['materialKey', 'hsAssetId'].flatMap((field) => {
    const text = reviewText(row[field])
    return text ? [text] : []
  })
}

/** Read one provider identity as bounded text, or null when it is absent. */
function reviewText(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim()
    : typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : ''
  return text ? text : null
}

/** Read one page of used project materials and state whether it is the whole inventory. */
async function projectMaterialRows(client: JubianClient, scriptId: number): Promise<{ rows: Row[]; complete: boolean }> {
  const { data } = await client.request({ method: 'GET',
    path: `/aigc/material/list?scriptId=${scriptId}&isUsed=1&pageNum=1&pageSize=${MARKER_REVIEW_PAGE_SIZE}` })
  const envelope = Array.isArray(data) ? { rows: data } : object(data)
  const rows = envelope.rows ?? envelope.list
  if (!Array.isArray(rows)) fail('Unreadable project material list')
  const parsed = rows.map(object)
  const total = envelope.total
  if (total !== undefined && total !== null
    && (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0)) fail('Invalid project material total')
  return { rows: parsed, complete: typeof total === 'number' ? parsed.length >= total : parsed.length < MARKER_REVIEW_PAGE_SIZE }
}

/** Index the used project materials by every identity a prompt key may name. */
function reviewMaterialIndex(rows: Row[]): Map<string, ReviewMaterial[]> {
  const index = new Map<string, ReviewMaterial[]>()
  for (const row of rows) {
    const script = row.scriptId
    const scriptId = typeof script === 'number' && Number.isSafeInteger(script) ? script
      : typeof script === 'string' && /^[0-9]+$/.test(script.trim()) ? Number(script.trim()) : null
    const entry = { scriptId, audio: isAudioMaterial(row) }
    for (const identity of reviewIdentities(row)) {
      index.set(identity, [...(index.get(identity) ?? []), entry])
    }
  }
  return index
}

/** Resolve one card's markers against the index and the materials its own rows bind. */
function reviewCard(card: MarkerReviewCard, index: Map<string, ReviewMaterial[]>, scriptId: number,
  complete: boolean, entries: UnreadableReference[]): { imageMarkers: number; audioMarkers: number } {
  const prompt = normalizedPrompt(card.prompt)
  const savedByKey = new Map(card.savedMaterials.map(material => [material.key, material]))
  const savedAudioKeys = new Set(card.savedMaterials.filter(material => material.audio).map(material => material.key))
  const audioNames = new Map<string, string>()
  for (const occurrence of promptMarkerOccurrences(prompt)) {
    const audio = audioMarkerName(occurrence.name) || savedAudioKeys.has(occurrence.key)
      || (index.get(occurrence.key) ?? []).some(material => material.audio)
    if (!audio || audioNames.has(occurrence.key)) continue
    audioNames.set(occurrence.key, occurrence.name)
  }
  let imageMarkers = 0
  for (const marker of promptMarkers(prompt)) {
    const saved = savedByKey.get(marker.key)
    const slot: 'image' | 'audio' = audioNames.has(marker.key) || saved?.audio === true ? 'audio' : 'image'
    if (slot === 'image') imageMarkers += 1
    // A saved row proves which project identity the key names; a new key can
    // still be checked when the provider lists it under the key itself.
    const candidates = [saved?.identity ?? marker.key, marker.key]
      .flatMap(identity => index.get(identity) ?? [])
    const own = candidates.filter(material => material.scriptId === null || material.scriptId === scriptId)
    const foreign = candidates.filter(material => material.scriptId !== null && material.scriptId !== scriptId)
    const name = slot === 'audio' ? audioNames.get(marker.key) ?? marker.name : marker.name
    const entry = (reason: UnreadableReferenceReason): void => {
      entries.push({ key: markerLabel(marker.key), name: markerLabel(name), slot, reason })
    }
    if (own.length > 0) {
      if (own.some(material => material.audio !== (slot === 'audio'))) entry('type_mismatch')
    } else if (foreign.length > 0) entry('other_project')
    // Uploaded audio files need no project material row, so a saved audio key is bound.
    else if (slot === 'audio' && saved?.audio === true) continue
    else if (complete) entry('unresolved')
  }
  return { imageMarkers, audioMarkers: audioNames.size }
}

/**
 * Compare every prompt marker with one read of this project's used materials.
 *
 * The review is advisory: a failed read, an unknown key or a type conflict is
 * reported and never stops the edit. Keys, names and reasons are bounded, and
 * no material URL is copied into the result.
 * @param client - Transport for the single project material read.
 * @param scriptId - The project every card belongs to.
 * @param cards - Each saved prompt and the materials its own rows bind.
 * @returns Per-card counts, unreadable references and one summary sentence.
 */
async function subjectMarkerReview(client: JubianClient, scriptId: number,
  cards: MarkerReviewCard[]): Promise<SubjectMarkerReview> {
  let page: { rows: Row[]; complete: boolean }
  try { page = await projectMaterialRows(client, scriptId) }
  catch (error) {
    if (!(error instanceof JubianError)) throw error
    return { status: 'unavailable', cards: [],
      next: '项目素材核对读取失败；本次保存不受影响，但提示词引用未核对。' }
  }
  const index = reviewMaterialIndex(page.rows)
  const reviewed: SubjectMarkerReviewCard[] = []
  let remaining = MARKER_REVIEW_TOTAL_LIMIT
  for (const card of cards) {
    const entries: UnreadableReference[] = []
    const { imageMarkers, audioMarkers } = reviewCard(card, index, scriptId, page.complete, entries)
    const shown = entries.slice(0, Math.min(MARKER_REVIEW_ENTRY_LIMIT, Math.max(remaining, 0)))
    remaining -= shown.length
    const omitted = entries.length - shown.length
    const unreadable = entries.length > 0
    const missing = imageMarkers === 0
    reviewed.push({ storyboard_id: card.storyboard_id,
      status: missing
        ? (unreadable ? 'image_marker_missing_and_unreadable_references' : 'image_marker_missing')
        : (unreadable ? 'unreadable_references' : 'ok'),
      image_markers: imageMarkers, audio_markers: audioMarkers,
      unreadable_references: shown, omitted_unreadable_references: omitted })
  }
  const missingCards = reviewed.filter(card => card.image_markers === 0).length
  const unreadableTotal = reviewed.reduce((sum, card) => sum + card.unreadable_references.length
    + card.omitted_unreadable_references, 0)
  const sentences: string[] = []
  if (missingCards > 0) {
    sentences.push(`${missingCards} 张卡的提示词没有图片主体标记；prepare_video/select_assets 会拒绝，保存本身不受影响`)
  }
  if (unreadableTotal > 0) {
    sentences.push(`${unreadableTotal} 个引用未通过项目素材核对（unresolved/other_project/type_mismatch 见 unreadable_references）`)
  }
  return { status: sentences.length > 0 ? 'needs_attention' : 'ok', cards: reviewed,
    next: sentences.length > 0 ? sentences.join('；') + '。仅提示，不阻断本次保存。'
      : (page.complete ? '' : '项目素材列表超过一页，未出现的 key 可能只是未读到；本次保存不受影响。') }
}
async function readBoard(client: JubianClient, scriptId: number, storyboardId: number): Promise<Row> {
  const board = object((await client.request({ method: 'GET', path: `/aigc/storyboard/${storyboardId}` })).data)
  if (positiveInteger(board.id) !== storyboardId || positiveInteger(board.scriptId) !== scriptId) fail('Storyboard identity mismatch')
  return board
}
async function episodeIds(client: JubianClient, scriptId: number): Promise<Set<number>> {
  const ids = new Set<number>()
  let total: number | undefined
  for (let page = 1; page <= 40; page++) {
    const data = (await client.request({ method: 'GET',
      path: `/aigc/episode/list?scriptId=${scriptId}&pageNum=${page}&pageSize=100` })).data
    const envelope = Array.isArray(data) ? { rows: data } : object(data)
    const rows = envelope.rows ?? envelope.list
    if (!Array.isArray(rows)) fail('Unreadable episode catalogue')
    if (envelope.total !== undefined) {
      const count = envelope.total
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0
        || (total !== undefined && count !== total)) fail('Episode catalogue total drift')
      total = count
    }
    for (const raw of rows) {
      const row = object(raw); const id = positiveInteger(row.id)
      if (ids.has(id) || (row.scriptId !== undefined && positiveInteger(row.scriptId) !== scriptId)) fail('Episode catalogue identity mismatch')
      ids.add(id)
    }
    if (total !== undefined && ids.size > total) fail('Episode catalogue total mismatch')
    if (total === ids.size || (total === undefined && rows.length < 100)) return ids
    if (rows.length < 100) fail('Incomplete episode catalogue')
  }
  return fail('Episode catalogue exceeds 40 pages')
}
function patched(board: Row, changes: Row, catalogue?: unknown): Row {
  const config = { ...configOf(board) }
  for (const key of ['prompt', ...MODEL_KEYS]) if (changes[key] !== undefined) config[key] = changes[key]
  if (MODEL_KEYS.some(key => changes[key] !== undefined)) {
    if (changes.modelId !== undefined && changes.modelId !== configOf(board).modelId && changes.platformId === undefined) {
      delete config.platformId
    }
    Object.assign(config, resolveVideoModel(catalogue, config))
  }
  // Jubian expects a JSON string on first save. Preserve objects only for cards already using that format.
  const modelConfig = board.modelConfig !== null && typeof board.modelConfig === 'object' ? config : JSON.stringify(config)
  const next: Row = { ...board, isGenerate: 0, modelConfig }
  for (const [key, field] of Object.entries(BOARD_FIELDS)) if (changes[key] !== undefined) next[field] = changes[key]
  return next
}
function targetOf(board: Row, next: Row, version: Plan['version']): Target {
  const oldMarkers = markers(configOf(board).prompt)
  const newMarkers = markers(configOf(next).prompt)
  const selected = materialsOf(board).map(object)
  const selectedKeys = selected.map(row => row.materialKey ?? null)
  const promptKeys = newMarkers.map(marker => marker.key)
  const audioKeys = new Set(selected.filter(row => row.materialType === 'audio').map(row => row.materialKey))
  const order = (keys: readonly unknown[]) => [keys.filter(key => !audioKeys.has(key)), keys.filter(key => audioKeys.has(key))]
  const needsReselect = (version === 1 ? stableJson(promptKeys) !== stableJson(selectedKeys)
    : stableJson(order(promptKeys)) !== stableJson(order(selectedKeys)))
    || (selectedKeys.length > 0 && stableJson(oldMarkers) !== stableJson(newMarkers))
  return { storyboard_id: positiveInteger(board.id), before_hash: stableSha256(snapshot(board)),
    expected_hash: stableSha256(comparable(next, version)), request_hash: bodyHash(next), before: view(board), after: view(next),
    selection_status: needsReselect ? 'needs_reselect' : 'unchanged', prompt_keys: promptKeys, selected_keys: selectedKeys }
}
/** Link each saved card material to the prompt key it binds. */
function savedMarkerMaterials(board: Row): SavedMarkerMaterial[] {
  return materialsOf(board).map(object).flatMap((material) => {
    const key = reviewText(material.materialKey)
    if (key === null) return []
    const identity = ['assetId', 'hsAssetId'].map(field => reviewText(material[field]))
      .find(value => value !== null) ?? null
    return [{ key, identity, audio: isAudioMaterial(material) }]
  })
}
async function build(client: JubianClient, scriptId: number, edits: Edit[], version: Plan['version'] = 2):
Promise<{ plan: Plan; review: SubjectMarkerReview; catalogue: unknown }> {
  const catalogue = edits.some(edit => MODEL_KEYS.some(key => edit.changes[key] !== undefined))
    ? (await client.request({ method: 'GET', path: '/model/charge/getSelectList?taskType=1' })).data : undefined
  const episodes = edits.some(edit => edit.changes.episode_id !== undefined) ? await episodeIds(client, scriptId) : new Set<number>()
  const targets: Target[] = []
  const reviewCards: MarkerReviewCard[] = []
  for (const edit of edits) {
    if (edit.changes.episode_id !== undefined && !episodes.has(Number(edit.changes.episode_id))) {
      invalid(`episode_id ${JSON.stringify(edit.changes.episode_id)} is absent from this project's episode catalogue`)
    }
    const board = await readBoard(client, scriptId, edit.storyboard_id)
    const target = targetOf(board, patched(board, edit.changes, catalogue), version)
    targets.push(target)
    reviewCards.push({ storyboard_id: edit.storyboard_id,
      prompt: typeof target.after.prompt === 'string' ? target.after.prompt : '',
      savedMaterials: savedMarkerMaterials(board) })
  }
  const plan = { version, operation: 'storyboard_edit', script_id: scriptId, edits, targets } as const
  return { plan: { ...plan, fingerprint: stableSha256(plan) },
    review: await subjectMarkerReview(client, scriptId, reviewCards), catalogue }
}
function destination(root: string, key: string): string { return join(root, 'video_tasks', `${key}.storyboard-edit.prepared.json`) }
function parsePlan(value: unknown, limits: ImageBatchOptions): Plan {
  const row = object(value)
  if ((row.version !== 1 && row.version !== 2) || row.operation !== 'storyboard_edit' || !Array.isArray(row.targets)) fail('Invalid storyboard edit preview')
  const edits = editsOf(row.edits, limits)
  const targets = row.targets.map((raw): Target => {
    const target = object(raw)
    if (typeof target.before_hash !== 'string' || !/^[a-f0-9]{64}$/.test(target.before_hash)
      || typeof target.expected_hash !== 'string' || !/^[a-f0-9]{64}$/.test(target.expected_hash)
      || typeof target.request_hash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(target.request_hash)
      || !Array.isArray(target.prompt_keys) || !Array.isArray(target.selected_keys)
      || (target.selection_status !== 'unchanged' && target.selection_status !== 'needs_reselect')) fail('Invalid target snapshot')
    const promptKeys = target.prompt_keys.map((key): string => typeof key === 'string' ? key : fail('Invalid prompt key'))
    return { storyboard_id: positiveInteger(target.storyboard_id), before_hash: target.before_hash,
      expected_hash: target.expected_hash, request_hash: target.request_hash, before: object(target.before), after: object(target.after),
      selection_status: target.selection_status, prompt_keys: promptKeys, selected_keys: target.selected_keys }
  })
  const plan = { version: row.version, operation: 'storyboard_edit', script_id: positiveInteger(row.script_id), edits, targets } as const
  const result = { ...plan, fingerprint: stableSha256(plan) }
  if (row.fingerprint !== result.fingerprint || stableJson(row) !== stableJson(result)
    || stableJson(edits.map(edit => edit.storyboard_id)) !== stableJson(targets.map(target => target.storyboard_id))) fail('Preview fingerprint mismatch')
  return result
}
function verifyClaim(record: { method: string; request_sha256: string; script_id: number | null }, scriptId: number, hash: string): void {
  if (record.method !== 'storyboard_save' || record.script_id !== scriptId || record.request_sha256 !== hash) {
    fail('Idempotency key belongs to a different write')
  }
}
/** One failed save or readback as its item reports it: the category, and the message when a Jubian call raised it. */
function failureOf(error: unknown, otherwise: string): Row {
  return error instanceof JubianError ? { error: error.code, error_detail: error.message } : { error: otherwise }
}
/** The requested fields whose saved value differs from the edit, so a readback mismatch names what did not save. */
function unsavedFields(board: Row, changes: object, after: Row): Row {
  const saved = view(board)
  const fields = Object.keys(changes).filter(key => String(saved[key]) !== String(after[key]))
  return fields.length === 0 ? {} : { mismatched_fields: fields }
}
async function apply(client: JubianClient, ledger: JubianLedger, args: MethodArgs, limits: ImageBatchOptions): Promise<Row> {
  const key = requireKey(args.idempotency_key)
  const scriptId = positiveInteger(need(args.script_id, 'script_id'))
  const binding = await validateProjectBinding(need(args.project_dir, 'project_dir'), scriptId)
  const raw = await readPreparedJson(binding.project_root, key, need(args.preview_path, 'preview_path'), 'storyboard-edit')
  const plan = parsePlan(raw, limits)
  if (key !== plan.fingerprint || scriptId !== plan.script_id) fail('Preview project/path/key mismatch')
  const prior = await ledger.find(key)
  if (prior !== undefined) {
    verifyClaim(prior, scriptId, `sha256:${key}`)
    const items: Row[] = []
    for (const [index, target] of plan.targets.entries()) {
      const recorded = await ledger.find(`${key}:${target.storyboard_id}`)
      let status = 'not_attempted'; let verifiedReadback = false; let mismatch: Row = {}
      if (recorded !== undefined) {
        verifyClaim(recorded, scriptId, target.request_hash)
        try {
          const board = await readBoard(client, scriptId, target.storyboard_id)
          verifiedReadback = stableSha256(comparable(board, plan.version)) === target.expected_hash
          status = verifiedReadback ? (target.selection_status === 'needs_reselect' ? 'needs_reselect' : 'applied') : 'readback_mismatch'
          if (!verifiedReadback) mismatch = unsavedFields(board, need(plan.edits[index]).changes, target.after)
        } catch (error) {
          status = 'unknown'
          items.push({ storyboard_id: target.storyboard_id, status, verified_readback: false, ...failureOf(error, 'READBACK_FAILED') })
          continue
        }
      }
      items.push({ storyboard_id: target.storyboard_id, status, verified_readback: verifiedReadback, ...mismatch })
    }
    return { status: 'replayed', replayed: true, paid_requests: 0, items,
      next: '没有重复保存。unknown 先 get 对账；needs_reselect 先 select_assets；原计划不会继续发送。' }
  }
  const live = await build(client, scriptId, plan.edits, plan.version)
  if (live.plan.fingerprint !== key) fail('Stale storyboard, episode catalogue or model selectors; preview again')
  const claim = await ledger.begin({ idempotencyKey: key, method: 'storyboard_save', scriptId, requestSha256: `sha256:${key}` })
  if (claim.replayed) return apply(client, ledger, args, limits)
  const items: Row[] = plan.targets.map(target => ({ storyboard_id: target.storyboard_id, status: 'not_attempted', verified_readback: false }))
  let cursor = 0
  const state = { stopped: false }
  const worker = async (): Promise<void> => {
    while (!state.stopped) {
      const index = cursor++; const target = plan.targets[index]; const edit = plan.edits[index]
      if (!target || !edit) return
      const item = need(items[index]); const send = { started: false }
      try {
        const board = await readBoard(client, scriptId, target.storyboard_id)
        if (stableSha256(snapshot(board)) !== target.before_hash) { item.status = 'stale'; state.stopped = true; return }
        const body = patched(board, edit.changes, live.catalogue)
        if (bodyHash(body) !== target.request_hash) fail('Preview request differs from the approved edit')
        if (target.selection_status === 'needs_reselect') {
          await markReselection(ledger, scriptId, target.storyboard_id, configOf(body).prompt)
        }
        const result = await writeUnderLedger(client, ledger, `${key}:${target.storyboard_id}`, 'storyboard_save', () => body,
          (payload) => { send.started = true; return client.request({ method: 'PUT', path: '/aigc/storyboard', body: need(payload) }) },
          undefined, { scriptId })
        if (result.replayed || result.outcome !== 'accepted') { item.status = 'unknown'; state.stopped = true; return }
        const verified = await readBoard(client, scriptId, target.storyboard_id)
        item.verified_readback = stableSha256(comparable(verified, plan.version)) === target.expected_hash
        item.status = item.verified_readback ? (target.selection_status === 'needs_reselect' ? 'needs_reselect' : 'applied') : 'readback_mismatch'
        if (!item.verified_readback) Object.assign(item, unsavedFields(verified, edit.changes, target.after))
      } catch (error) {
        item.status = send.started ? 'unknown' : 'stale'; state.stopped = true
        Object.assign(item, failureOf(error, 'REQUEST_OR_READBACK_FAILED'))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limits.concurrency, items.length) }, () => worker()))
  const verified = items.every(item => item.verified_readback === true)
  return { status: !verified ? 'partial' : items.some(item => item.status === 'needs_reselect') ? 'needs_reselect' : 'applied',
    replayed: false, paid_requests: 0, items, subject_marker_review: live.review,
    next: '卡片原地保存，不生成。只要求修改、要求先检查或叫停时，回读后报告并停下。整集或整剧制作按原范围继续核对，提交前另核本次付费授权和总费用。needs_reselect 表示保留的素材与新提示词标记不匹配，先 select_assets 再 prepare_video。unknown 先 get 对账，保留原 key。'
      + live.review.next }
}

/**
 * Preview one card or a bounded batch, or apply their approved frozen edit without generation.
 * @param client - Transport for current snapshots, catalogues and free storyboard PUTs.
 * @param ledger - Claimed previews and target writes; a replay never resends.
 * @param args - Explicit card changes for preview, or project-bound preview path and fingerprint for apply.
 * @param limits - Deployment bounds shared with free storyboard creation.
 * @param review - Resolved optional literal-term review settings.
 * @returns Changed fields with advisory prompt findings, selection diagnostics or verified per-card save outcomes.
 */
export async function storyboardEditMethod(client: JubianClient, ledger: JubianLedger, args: MethodArgs,
  limits: ImageBatchOptions, review?: PromptRiskReviewOptions): Promise<Row> {
  if (args.method === 'edit_apply') return apply(client, ledger, args, limits)
  if (args.method !== 'edit_preview' && args.method !== 'edit_batch_preview') invalid('Unknown storyboard edit method')
  if (args.method === 'edit_batch_preview' && (args.storyboard_id !== undefined || args.changes !== undefined)) {
    invalid('edit_batch_preview: put storyboard_id and changes inside each edits item, not at the top level')
  }
  if (args.method === 'edit_preview' && args.edits !== undefined) invalid('Use edit_batch_preview for edits')
  const edits = editsOf(args.method === 'edit_preview'
    ? [{ storyboard_id: need(args.storyboard_id, 'storyboard_id'), changes: need(args.changes, 'changes') }]
    : need(args.edits, 'edits'), limits)
  const scriptId = positiveInteger(need(args.script_id, 'script_id'))
  const binding = await validateProjectBinding(need(args.project_dir, 'project_dir'), scriptId)
  const { plan, review: markerReview } = await build(client, scriptId, edits)
  const path = destination(binding.project_root, plan.fingerprint)
  await atomicWriteJson(path, plan)
  return { ...plan, status: plan.targets.some(target => target.selection_status === 'needs_reselect') ? 'needs_reselect' : 'ready',
    preview_path: path, paid_requests: 0, subject_marker_review: markerReview,
    ...promptRiskReview(plan.targets.map(target => ({ storyboard_id: target.storyboard_id,
      card_name: typeof target.after.name === 'string' ? target.after.name : null,
      prompt: typeof target.after.prompt === 'string' ? target.after.prompt : '' })), review),
    next: STORYBOARD_WRITE_REMINDER
      + '默认写入本分集已有视频卡。自主检查后，edit_apply 使用本 preview_path 和 idempotency_key=fingerprint。'
      + '预览未改远端；needs_reselect 保存后必须重新 select_assets。'
      + markerReview.next }
}
