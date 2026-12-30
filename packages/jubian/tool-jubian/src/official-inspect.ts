/**
 * Compare one proposed shot with the current official records. No mutation, quote,
 * authorization or provider-controlled strings are produced by these checks.
 */
import { stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { officialPromptReview } from './official-advisory.ts'
import { previewOfficialDraft } from './official-draft.ts'
import { prepareOfficialRead, rejectedOfficialRow, summarizeOfficialRead } from './official-read.ts'
import type { PromptRiskReviewOptions } from './prompt-risk.ts'

const id = z.int().positive()
const card = z.strictObject({
  scriptId: id, episodeId: id, storyboardId: id, standardId: id, modelId: z.string(), videoStandardId: id,
  genType: id, resolution: z.string(), ratio: z.string(), duration: id, genNum: id, prompt: z.string(),
  assetMaterialIds: z.array(id).max(12).refine(ids => ids.length === new Set(ids).size),
})
type Plan = z.infer<typeof card>
type Row = Record<string, unknown>
type Read = ReturnType<typeof prepareOfficialRead>
type Issue = { different: string[]; incomplete: string[] }
type Inspection = Issue & ReturnType<typeof officialPromptReview> & Pick<Plan, 'scriptId' | 'episodeId' | 'storyboardId'> & {
  name: 'inspect_video'
  proposalDigest: string
  status: 'different' | 'incomplete' | 'compared_fields_match'
  checked: string[]
  submitted: false
  spendingAuthorized: false
  pricing: 'catalog_only'
  settlement: 'unverified'
  outstanding: string[]
}
const locations = ['scriptId', 'episodeId', 'storyboardId'] as const
const configIds = ['standardId', 'videoStandardId', 'duration'] as const
const settings = ['modelId', 'genType', 'resolution', 'ratio', 'genNum', 'prompt'] as const
const materialTypes = ['image', 'video', 'audio'] as const

/** Describe the local comparison inputs. No prompt or asset content is sent to the provider. */
export const inspectionFields = {
  name: 'inspect_video',
  required: Object.keys(card.shape),
  constraints: [
    'One shot. Use the expected IDs, saved model settings, duration in seconds, quantity, exact prompt and ordered assetMaterialIds.',
    `Group assetMaterialIds by type (${materialTypes.join(', ')}). Within each group follow consecutive sortOrder values starting at 1.`,
    'Use [] only for a shot without materials. Compare up to 12 distinct existing versions. Do not include any URLs, keys or files.',
    'Reads the card, referenced versions, model tariff and video specification in order. Stops at the first incomplete or different group.',
    'Only the requested fields are compared. No submission, price approval, proof of rights or payment.',
  ],
}

function row(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sameId(actual: unknown, expected: unknown): boolean {
  const decimal = (value: unknown) => typeof value === 'string' && /^[1-9]\d{0,39}$/u.test(value) ? value
    : typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
  const parsed = decimal(actual)
  return parsed !== undefined && parsed === decimal(expected)
}

function outsideShot(entries: Row[], plan: Plan): boolean {
  return entries.some(item => (item.projectId !== undefined && !sameId(item.projectId, plan.scriptId))
    || locations.some(key => item[key] !== undefined && !sameId(item[key], plan[key])))
}

function compare(issues: Issue, key: string, actual: unknown, expected: string | number, decimal = false): void {
  if (decimal && typeof actual === 'string' && /^[1-9][0-9]*$/u.test(actual)) {
    if (actual !== String(expected)) issues.different.push(key)
  } else if (typeof actual !== typeof expected || (decimal && (!Number.isSafeInteger(actual) || Number(actual) < 1))) {
    issues.incomplete.push(key)
  } else if (actual !== expected) issues.different.push(key)
}

function configOf(value: unknown): Row | undefined {
  if (typeof value === 'string' && value.length <= 65_536) {
    try { value = JSON.parse(value) }
    catch { return undefined }
  }
  return row(value) ? value : undefined
}

/** Reject truncated, ambiguous and unrecognized envelopes before comparing any fields. */
function records(data: unknown, request: Read, field: string): Row[] | undefined {
  if (!row(data)) return undefined
  const rows = data[field]
  if (!Array.isArray(rows) || !rows.every(row) || data.total !== rows.length
    || (data.pages !== undefined && data.pages !== 1 && !(field === 'materials' && data.pages === 0 && !rows.length))
    || (data.pageNum !== undefined && data.pageNum !== 1)) return undefined
  if (field === 'models' || field === 'standards') {
    // The display summary can truncate a valid catalogue. Check every row against the original filters and envelope.
    for (const item of rows) {
      const checked = summarizeOfficialRead(request.name, { ...data, [field]: [item], total: 1 }, request.args)
      if (!('state' in checked) || checked.state !== 'observed') return undefined
    }
    return rows
  }
  const summary = summarizeOfficialRead(request.name, data, request.args)
  if (!('state' in summary) || typeof summary.state !== 'string'
    || !['observed', 'empty', 'partial'].includes(summary.state)
    || !('rows' in summary) || !Array.isArray(summary.rows) || summary.rows.length !== rows.length) return undefined
  if (summary.state === 'partial' && request.name !== 'list_storyboards') return undefined
  return rows
}

/** Other rows can describe the same model. The saved tariff and specification IDs must each resolve uniquely. */
function compareCatalogue(issues: Issue, plan: Plan, field: 'models' | 'standards', data: Row, entries: Row[]): void {
  const key = field === 'models' ? 'standardId' : 'videoStandardId'
  if (!entries.length || new Set(entries.map(item => String(item[key]))).size !== entries.length
    || (data.standardId !== undefined && !sameId(data.standardId, plan.standardId))
    || (data.videoStandardId !== undefined && !sameId(data.videoStandardId, plan.videoStandardId))
    || (data.modelId !== undefined && data.modelId !== plan.modelId)
    || entries.some(item => item.modelId !== plan.modelId)
    || (field === 'models' && [data, ...entries].some(item => item.modelTypeDesc !== undefined && item.modelTypeDesc !== '视频'))) {
    issues.incomplete.push(field)
    return
  }
  const selected = entries.find(item => sameId(item[key], plan[key]))
  if (!selected) {
    issues.different.push(key)
    return
  }
  for (const setting of ['resolution', 'ratio', 'genType'] as const) {
    if (selected[setting] !== undefined) compare(issues, setting, selected[setting], plan[setting])
  }
}

function compareCard(issues: Issue, plan: Plan, entries: Row[]): string | undefined {
  const entry = entries[0]
  if (entries.length !== 1 || !entry) {
    issues.incomplete.push('storyboard')
    return
  }
  for (const key of locations) compare(issues, key, entry[key], plan[key], true)
  if (entry.projectId !== undefined) compare(issues, 'projectId', entry.projectId, plan.scriptId, true)
  const inScope = !rejectedOfficialRow(entry) && !outsideShot([entry], plan) && locations.every(key => sameId(entry[key], plan[key]))
  let saved: string | undefined
  const config = configOf(entry.modelConfig)
  if (!config || rejectedOfficialRow(config) || outsideShot([config], plan)) issues.incomplete.push('modelConfig')
  else {
    if (inScope && typeof config.prompt === 'string') saved = config.prompt
    for (const key of configIds) compare(issues, key, config[key], plan[key], true)
    for (const key of settings) compare(issues, key, config[key], plan[key])
    if (config.backupModelList !== undefined && (!Array.isArray(config.backupModelList) || config.backupModelList.length)) {
      issues.incomplete.push('backupModelList')
    }
  }
  const embedded = entry.materials
  if (!Array.isArray(embedded) || !embedded.every(row) || embedded.some(rejectedOfficialRow)) issues.incomplete.push('cardMaterials')
  else if (embedded.length !== plan.assetMaterialIds.length) issues.different.push('cardMaterialCount')
  else if (outsideShot(embedded, plan)) {
    issues.different.push('cardMaterialScope')
  }
  return saved
}

function compareVersions(issues: Issue, plan: Plan, data: Row, entries: Row[], cardMaterials: Row[]): void {
  compare(issues, 'materialScriptId', data.scriptId, plan.scriptId, true)
  compare(issues, 'materialStoryboardId', data.storyboardId, plan.storyboardId, true)
  if (entries.length !== plan.assetMaterialIds.length) {
    issues.different.push('materialCount')
    return
  }
  const shape = z.object({
    storyboardMaterialId: z.union([id, z.string().regex(/^[1-9]\d*$/u)]),
    materialType: z.enum(materialTypes), sortOrder: id,
    assetMaterialId: z.union([id, z.string().regex(/^[1-9]\d*$/u)]),
  })
  const parsed = z.array(shape).safeParse(entries)
  if (!parsed.success || new Set(parsed.data.map(item => String(item.storyboardMaterialId))).size !== entries.length) {
    issues.incomplete.push('materialVersionOrOrder')
    return
  }
  // As in the official quote, each media type has its own sequence. Attachment IDs remain unique across groups.
  const groups = materialTypes.map(type => parsed.data.filter(item => item.materialType === type)
    .sort((a, b) => a.sortOrder - b.sortOrder))
  if (groups.some(group => group.some((item, index) => item.sortOrder !== index + 1))) {
    issues.incomplete.push('materialVersionOrOrder')
    return
  }
  const versions = groups.flat()
  if (versions.some((entry, index) => String(entry.assetMaterialId) !== String(plan.assetMaterialIds[index]))) {
    issues.different.push('assetMaterialIds')
  }
  if (outsideShot(entries, plan)) {
    issues.different.push('materialScope')
  }
  // Require explicit image evidence for image-based modes. The official snapshot does
  // not define a numeric material-type map or prove which frames the provider will use.
  const requiredImages = plan.genType === 2 ? 2 : plan.genType === 4 ? 0 : 1
  if (entries.filter(item => item.materialType === 'image').length < requiredImages) {
    issues.incomplete.push('inputImages')
  }
  // The card can contain only asset IDs. Require a matching row in the second view for each one.
  const used = new Set<number>()
  for (const item of cardMaterials) {
    const shared = ['storyboardMaterialId', 'assetMaterialId', 'assetId'] as const
    const keys = shared.filter(key => item[key] !== undefined)
    if (!keys.length) { issues.incomplete.push('materialLink'); return }
    const matches = entries.flatMap((other, i) => keys.every(key => sameId(item[key], other[key])) ? [i] : [])
    const index = matches[0]
    if (matches.length !== 1 || index === undefined || used.has(index)) { issues.incomplete.push('materialLink'); return }
    used.add(index)
    const linked = entries[index]
    if (!linked) { issues.incomplete.push('materialLink'); return }
    if (item.materialId !== undefined && linked.materialId !== undefined && !sameId(item.materialId, linked.materialId)) {
      issues.different.push('materialId')
      return
    }
    if (item.materialType !== undefined && linked.materialType !== undefined && item.materialType !== linked.materialType) {
      issues.different.push('materialType')
      return
    }
    if (item.sortOrder !== undefined && item.sortOrder !== linked.sortOrder) {
      issues.different.push('cardSortOrder')
      return
    }
  }
}

/**
 * Validate a single proposed shot and prepare only fixed, read-only lookups. The
 * caller rechecks consent between requests. Errors and incomplete groups end the sequence.
 * @param input - Proposed identifiers and exact fields to compare.
 * @param options - Local advisory terms. Findings do not affect the submitted fields or approvals.
 * @returns A comparison function for the proposed fields. Results contain field names, never the original text.
 * @throws {HarnessError} INVALID_ARGS before accessing an account if the plan is invalid.
 */
export function prepareVideoInspection(input: unknown, options?: PromptRiskReviewOptions):
(read: (request: Read) => Promise<unknown>) => Promise<Inspection> {
  const validation = card.safeParse(input)
  if (!validation.success) throw new HarnessError('Use describe with inspect_video to check one shot.', 'INVALID_ARGS')
  const plan = validation.data
  const { scriptId, episodeId, storyboardId, standardId, modelId, resolution, ratio, duration, genType, genNum, prompt } = plan
  previewOfficialDraft('batch_update_storyboard_model', { storyboardIds: [storyboardId], standardId, genType, resolution, ratio, duration, genNum })
  previewOfficialDraft('update_storyboard', { storyboardId, scriptId, modelConfig: { prompt } })
  const requests = [
    [prepareOfficialRead('list_storyboards', { scriptId, storyboardId }), 'storyboards'],
    [prepareOfficialRead('list_storyboard_materials', { storyboardId }), 'materials'],
    [prepareOfficialRead('list_charge_standards', { modelId, modelType: 1 }), 'models'],
    [prepareOfficialRead('list_video_standards', { standardId, resolution, ratio }), 'standards'],
  ] as const
  return async (read: (request: Read) => Promise<unknown>) => {
    const issues: Issue = { different: [], incomplete: [] }
    const checked: string[] = []
    let materials: Row[] = []
    let saved: string | undefined
    for (const [request, field] of requests) {
      const data = await read(request)
      checked.push(request.name)
      const entries = records(data, request, field)
      if (!entries || !row(data) || outsideShot([data], plan)
        || (field !== 'storyboards' && outsideShot(entries, plan))) issues.incomplete.push(field)
      else if (field === 'storyboards') {
        saved = compareCard(issues, plan, entries)
        const bound = entries[0]?.materials
        if (Array.isArray(bound) && bound.every(row)) materials = bound
      } else if (field === 'materials') compareVersions(issues, plan, data, entries, materials)
      else compareCatalogue(issues, plan, field, data, entries)
      if (issues.different.length || issues.incomplete.length) break
    }
    return {
      name: 'inspect_video', scriptId, episodeId, storyboardId, proposalDigest: 'sha256:' + stableSha256(plan),
      status: issues.different.length ? 'different' : issues.incomplete.length ? 'incomplete' : 'compared_fields_match',
      ...(saved ? officialPromptReview([{ storyboardId, prompt: saved }], 'saved', options) : {}),
      checked, ...issues, submitted: false, spendingAuthorized: false, pricing: 'catalog_only', settlement: 'unverified',
      outstanding: ['frame_roles', 'model_limits', 'account_rights', 'order_quote', 'actual_output'],
    }
  }
}
