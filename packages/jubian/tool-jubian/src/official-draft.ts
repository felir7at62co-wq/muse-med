/** Local Jubian parameter previews. No preview returns a dispatchable request or grants permission to spend. */
import { stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { proposedPromptReview } from './official-advisory.ts'
import type { PromptRiskReviewOptions } from './prompt-risk.ts'

/** Official operation names whose arguments can be reviewed offline. */
export const officialDraftNames = [
  'create_workflow_project', 'create_storyboards', 'update_storyboard',
  'batch_update_storyboard_model', 'add_storyboard_materials', 'generate_video',
] as const

type DraftName = typeof officialDraftNames[number]
type Field = { type: string; required: boolean; values?: (number | string)[] }
type DraftDescription = { name: string; localOnly: true; fields: Record<string, Field>; constraints: string[] }
type DraftPreview = ReturnType<typeof proposedPromptReview> & {
  name: DraftName
  localOnly: true
  submitted: false
  spendingAuthorized: false
  remoteCompared: false
  requestDigest: string
  summary: ReturnType<typeof summarize>
  unverified: string
}

const id = z.int().positive()
const count = z.int().nonnegative()
const genType = z.literal([1, 2, 3, 4])
const ratio = z.enum(['1:1', '1:2', '3:4', '4:3', '16:9', '9:16', '3:2', '2:3', '21:9', 'adaptive'])
const resolution = z.enum(['480p', '720p', '1080p', '1k', '2k', '4k'])

// Only create_storyboards declares a 50-card limit. Apply the same local review bound to the other lists.
const limit = 50
const payload = /:\/\/|www\.|(?:https?|file|data|ftp|blob|javascript):|base64|[a-z0-9+/=_-]{96,}/iu
const credential = /bearer\s|(?:api[-_ ]?key|authorization|token|password|secret|密钥|密码|口令|凭据)\s*[:=]|\bsk-[a-z0-9_-]+/iu
const address = /(?:\/\/|\\\\|%2f%2f|[a-z]:\\|\/(?:Users|home|private|tmp|etc)\/)/iu
const domain = /\b[a-z0-9-]+\.(?:com|cn|net|org|io|dev|app|ai|invalid|example)\b/iu

function safeText(value: string): boolean {
  const normalized = value.normalize('NFKC')
  return !!value.trim() && value.isWellFormed() && !payload.test(normalized) && !credential.test(normalized)
    && !address.test(normalized) && !domain.test(normalized) && !/[\p{Cc}\p{Cf}]/u.test(value.replace(/[\r\n]/gu, ''))
}

const title = z.string().max(128).trim().refine(value => safeText(value) && !/[\r\n]/u.test(value))
const prompt = z.string().max(4096).refine(safeText)
const edit = {
  storyboardName: title.optional(),
  sortOrder: count.optional(),
  modelConfig: z.strictObject({ prompt }).optional(),
}
const card = z.strictObject(edit).refine(data => Object.keys(data).length > 0)
const lengths = { duration: id.optional(), genNum: id.optional() }

function unique(items: readonly (string | number | undefined)[]): boolean {
  const supplied = items.filter(item => item !== undefined)
  return new Set(supplied).size === supplied.length
}

const storyboardIds = z.array(id).min(1).max(limit).refine(unique)
/** Shared validators for the local preview and the host's separately authorized request. */
export const draftFields = { id, title, prompt, ratio, genType, resolution, style: z.literal([0, 1, 2, 3, 4, 5, 6]) }

/** Preserve the provider's unconditional requirements when preparing a local-only preview. */
export const draftSchemas = {
  create_workflow_project: z.strictObject({
    scriptName: title, scriptStyle: draftFields.style, episodeCount: count, storyboardCountPerEpisode: count,
    standardId: id.optional(), genType: genType.optional(), ratio: ratio.optional(), resolution: resolution.optional(),
    ...lengths, prompt: prompt.optional(),
  }).refine(data => Number.isSafeInteger(data.episodeCount * data.storyboardCountPerEpisode)
    && (data.episodeCount > 0 || data.storyboardCountPerEpisode === 0))
    .describe('名称限单行 128 字。空项目的集数和每集分镜数均填 0。未填的模型配置不补默认值。'),
  create_storyboards: z.strictObject({
    scriptId: id, episodeId: id,
    storyboards: z.array(card).min(1).max(limit).refine(items =>
      unique(items.map(item => item.sortOrder)) && unique(items.map(item => item.storyboardName))
      && unique(items.map(item => stableSha256(item)))),
  }).describe('每批 1 至 50 张。每张至少给 storyboardName、sortOrder 或 modelConfig 中一项。名称和排序号各自不能重复。'),
  update_storyboard: z.strictObject({ storyboardId: id, scriptId: id.optional(), ...edit })
    .refine(data => data.storyboardName !== undefined || data.sortOrder !== undefined || data.modelConfig !== undefined)
    .describe('至少给 storyboardName、sortOrder 或 modelConfig 中一项。'),
  batch_update_storyboard_model: z.strictObject({ storyboardIds, standardId: id, genType, resolution, ratio, ...lengths })
    .describe('分镜须同项目。standardId 来自视频价目。时长和份数省略时保留各卡原值。'),
  add_storyboard_materials: z.strictObject({
    storyboardId: id,
    materials: z.array(z.strictObject({ assetMaterialId: id })).min(1).max(limit)
      .refine(items => unique(items.map(item => item.assetMaterialId))),
  }).describe('每项仅接受一个已有版本的 assetMaterialId，不接受文件、链接或上传内容。'),
  generate_video: z.strictObject({ storyboardIds, scriptId: id.optional() })
    .describe('仅准备同项目分镜 ID。模型、时长、份数、提示词和素材均取决于平台实际保存的配置。'),
} satisfies Record<DraftName, z.ZodObject>

function invalid(): never {
  throw new HarnessError('Check the local draft fields and limits with describe. Omit secrets, links and upload data.', 'INVALID_ARGS')
}

function operation(name: string): DraftName {
  return officialDraftNames.find(value => value === name) ?? invalid()
}

/**
 * Describe the official top-level arguments and the narrower rules for an offline draft.
 * @param name - Exact operation to inspect.
 * @returns Field types, unconditional requirements, enumerated values and local restrictions.
 * @throws {HarnessError} INVALID_ARGS for an unsupported operation.
 */
export function describeOfficialDraft(name: string): DraftDescription {
  const schema = z.toJSONSchema(draftSchemas[operation(name)], { io: 'input' })
  const fields: Record<string, Field> = {}
  const constraints = ['仅本地预览。ID、时长和份数为正安全整数。数组在本地限 1 至 50 项，ID 不得重复。']
  if (schema.description) constraints.push(schema.description)
  if (name === 'create_workflow_project') {
    constraints.push('scriptStyle 取值为 0 真人写实、1 3D 动漫、2 3D 赛博、3 3D 写实、4 3D 国风、5 厚涂、6 真人古风。')
  }
  if (name === 'create_workflow_project' || name === 'batch_update_storyboard_model') {
    constraints.push('genType 取值为 1 首帧、2 首尾帧、3 参考图、4 提示词。duration 以秒为单位，具体规格需向平台核对。')
  }
  if (name === 'create_storyboards' || name === 'update_storyboard') {
    constraints.push('分镜名称限单行 128 字，sortOrder 为非负整数。modelConfig 仅接受含 prompt 的对象，模型规格另用批量配置。')
  }
  if (name === 'create_workflow_project' || name === 'create_storyboards' || name === 'update_storyboard') {
    constraints.push('提示词最多 4096 字。请勿填写密钥、链接和上传内容。')
  }
  for (const [key, field] of Object.entries(schema.properties ?? {})) {
    if (typeof field === 'boolean' || typeof field.type !== 'string') invalid()
    const values = field.enum?.filter(value => typeof value === 'string' || typeof value === 'number')
    const type = field.type === 'number' && values?.every(Number.isSafeInteger) ? 'integer' : field.type
    fields[key] = { type, required: schema.required?.includes(key) ?? false, ...(values ? { values } : {}) }
  }
  return { name, localOnly: true, fields, constraints }
}

/** Bound the JSON before array validation. The deepest field is storyboards[i].modelConfig.prompt. */
function bounded(value: unknown, depth = 0): boolean {
  if (depth > 4) return false
  if (typeof value === 'string') return value.length <= 4096
  if (typeof value === 'number') return Number.isSafeInteger(value)
  if (Array.isArray(value)) {
    if (value.length > limit || Reflect.ownKeys(value).length !== value.length + 1) return false
    for (let i = 0; i < value.length; i++) {
      const item = Object.getOwnPropertyDescriptor(value, i)
      if (!item || !('value' in item) || !bounded(item.value, depth + 1)) return false
    }
    return true
  }
  if (value === null || typeof value !== 'object') return false
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  const keys = Reflect.ownKeys(value)
  return keys.length <= 14 && keys.every((key) => {
    const item = Object.getOwnPropertyDescriptor(value, key)
    return typeof key === 'string' && key !== '__proto__' && !!item?.enumerable && 'value' in item && bounded(item.value, depth + 1)
  })
}

/**
 * Decode bounded local JSON before account lookup. Errors omit input values and foreign diagnostics.
 * @param schema - The host-selected schema for one exact operation.
 * @param args - Untrusted operation arguments.
 * @returns Freshly parsed fields with the selected schema's normalization.
 * @throws {HarnessError} INVALID_ARGS for unsupported or malformed input.
 */
export function parseOfficialInput<T extends z.ZodType>(schema: T, args: unknown): z.output<T> {
  try {
    if (bounded(args)) {
      const result = schema.safeParse(args)
      if (result.success) return result.data
    }
  } catch {
    // Input accessors and exotic objects must not put their messages in a Session error.
    invalid()
  }
  invalid()
}

type Draft = z.output<typeof draftSchemas[DraftName]>

function summarize(data: Draft) {
  if ('scriptName' in data) {
    return {
      scriptStyle: data.scriptStyle, episodeCount: data.episodeCount, storyboardCountPerEpisode: data.storyboardCountPerEpisode,
      prebuiltCards: data.episodeCount * data.storyboardCountPerEpisode,
      standardId: data.standardId ?? null, genType: data.genType ?? null, ratio: data.ratio ?? null,
      resolution: data.resolution ?? null, duration: data.duration ?? null, genNum: data.genNum ?? null,
      hasPrompt: data.prompt !== undefined,
    }
  }
  if ('storyboards' in data) {
    return {
      scriptId: data.scriptId, episodeId: data.episodeId, cardCount: data.storyboards.length,
      cardsWithPrompt: data.storyboards.filter(item => item.modelConfig !== undefined).length,
      explicitOrder: data.storyboards.map(item => item.sortOrder ?? null),
    }
  }
  if ('materials' in data) {
    return { storyboardId: data.storyboardId, assetMaterialIds: data.materials.map(item => item.assetMaterialId) }
  }
  if ('storyboardId' in data) {
    return { scriptId: data.scriptId ?? null, storyboardId: data.storyboardId, sortOrder: data.sortOrder ?? null,
      edits: Object.keys(data).filter(key => key !== 'scriptId' && key !== 'storyboardId') }
  }
  if ('standardId' in data) {
    return { storyboardIds: data.storyboardIds, standardId: data.standardId, genType: data.genType,
      resolution: data.resolution, ratio: data.ratio, duration: data.duration ?? null, genNum: data.genNum ?? null }
  }
  return { scriptId: data.scriptId ?? null, storyboardIds: data.storyboardIds, cardCount: data.storyboardIds.length }
}

const unverified: Record<DraftName, string> = {
  create_workflow_project: '项目名是否已占用、项目权限及模型可用性',
  create_storyboards: '剧集归属、现有分镜和继承配置',
  update_storyboard: '分镜归属、保存内容及提示词和引用的对应关系',
  batch_update_storyboard_model: '同一项目归属、原配置、模型支持的方式和时长、唯一匹配的规格',
  add_storyboard_materials: '素材版本、可见权限、当前引用与追加后的排序',
  generate_video: '分镜是否同项目、已保存的配置与素材、报价、授权及已有任务',
}

/**
 * Summarize the proposed operation without resolving a login, submitting work or returning free text.
 * The digest covers the method and normalized inputs. It never identifies a provider task or authorizes payment.
 * @param name - Exact draft operation.
 * @param args - Untrusted local input. Outer whitespace is trimmed from names. Prompt text and array order are preserved.
 * @param options - Local advisory terms. Findings do not affect the submitted fields or approvals.
 * @returns A redacted, local-only preview and the outstanding remote checks.
 * @throws {HarnessError} INVALID_ARGS for unknown operations, invalid arguments or unsupported payloads.
 */
export function previewOfficialDraft(name: string, args: unknown, options?: PromptRiskReviewOptions): DraftPreview {
  const method = operation(name)
  const data = parseOfficialInput(draftSchemas[method], args)
  return {
    name: method, localOnly: true, submitted: false, spendingAuthorized: false, remoteCompared: false,
    requestDigest: 'sha256:' + stableSha256({ name: method, args: data }),
    summary: summarize(data), unverified: unverified[method], ...proposedPromptReview(data, options),
  }
}
