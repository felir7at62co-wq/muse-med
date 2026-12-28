/** Local change inputs use project IDs and version IDs. Only the host can resolve a version to a provider URL. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { describeOfficialDraft, draftFields, draftSchemas, officialDraftNames, parseOfficialInput } from './official-draft.ts'

/** Explicit write allowlist. An advertised provider method cannot register itself. */
export const officialChangeNames = [...officialDraftNames, 'generate_image'] as const

type Name = typeof officialChangeNames[number]
const { id, title, prompt, ratio, style } = draftFields
const image = z.strictObject({
  scene: z.enum(['workflow', 'storyboard']),
  scriptId: id, standardId: id, prompt, ratio,
  resolution: z.enum(['1k', '1K', '1.5k', '1.5K', '2k', '2K', '4k', '4K']),
  assetName: title.optional(), assetType: z.literal([1, 2, 3]).optional(),
  storyboardId: id.optional(), episodeId: id.optional(),
  quality: z.enum(['low', 'medium', 'high']).optional(), style: style.optional(), genNum: id.max(15).optional(),
  referenceAssetMaterialIds: z.array(id).min(1).max(12).refine(ids => new Set(ids).size === ids.length).optional(),
}).refine(input => input.scene === 'workflow'
  ? !!input.assetName && !!input.assetType && !input.storyboardId && !input.episodeId
  : !!input.storyboardId && !input.assetName && !input.assetType)

const scoped = { scriptId: id }
const schemas = {
  ...draftSchemas,
  update_storyboard: draftSchemas.update_storyboard.safeExtend(scoped),
  batch_update_storyboard_model: draftSchemas.batch_update_storyboard_model.safeExtend(scoped),
  add_storyboard_materials: draftSchemas.add_storyboard_materials.safeExtend(scoped),
  generate_video: draftSchemas.generate_video.safeExtend(scoped),
  generate_image: image,
} satisfies Record<Name, z.ZodObject>

/** Each operation keeps its own validated arguments after a switch on the operation name. */
type ValidChange = {
  [N in Name]: { name: N; args: z.output<typeof schemas[N]>; paid: boolean; label: string }
}[Name]
type ChangeDescription = Pick<ValidChange, 'name' | 'label' | 'paid'> & Pick<ReturnType<typeof describeOfficialDraft>, 'fields' | 'constraints'>

const labels: Record<Name, string> = {
  create_workflow_project: '创建漫剧项目', create_storyboards: '新建分镜卡',
  update_storyboard: '修改分镜卡', batch_update_storyboard_model: '批量修改分镜模型',
  add_storyboard_materials: '追加项目已有素材', generate_video: '按已保存分镜生成视频', generate_image: '生成图片',
}

function invalid(): never {
  throw new HarnessError('Check the supported operation, project and fields with describe. Omit links and upload data.', 'INVALID_ARGS')
}

/**
 * Resolve the local operation without invoking a provider.
 * @param name - An exact operation name.
 * @returns The allowlisted name or a redacted INVALID_ARGS failure.
 */
export function changeName(name: string): Name {
  return officialChangeNames.find(value => value === name) ?? invalid()
}

function paid(name: Name): boolean {
  return name === 'generate_video' || name === 'generate_image'
}

/** The caller may inspect these private arguments locally. Never echo this object in a tool result. */
export interface OfficialChange {
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly paid: boolean
  readonly label: string
}

function proposal<N extends Name, T>(name: N, args: T) {
  return { name, args, paid: paid(name), label: labels[name] }
}

/**
 * Validate the host proposal from the permitted local fields, without consulting credentials or granting authority.
 * @param name - Exact operation to prepare.
 * @param args - User or model input, including scriptId even when only used for local verification.
 * @returns A fresh private proposal for the host's authorization and pricing checks.
 * @throws {HarnessError} INVALID_ARGS before account access for invalid or unsafe input.
 */
export function prepareOfficialChange(name: string, args: unknown): ValidChange {
  switch (name) {
    case 'create_workflow_project': {
      const item = proposal(name, parseOfficialInput(schemas[name], args))
      if (item.args.prompt?.includes('@[')) invalid()
      return item
    }
    case 'create_storyboards': {
      const item = proposal(name, parseOfficialInput(schemas[name], args))
      if (item.args.storyboards.some(card => card.modelConfig?.prompt.includes('@['))) invalid()
      return item
    }
    case 'update_storyboard': return proposal(name, parseOfficialInput(schemas[name], args))
    case 'batch_update_storyboard_model': return proposal(name, parseOfficialInput(schemas[name], args))
    case 'add_storyboard_materials': return proposal(name, parseOfficialInput(schemas[name], args))
    case 'generate_video': return proposal(name, parseOfficialInput(schemas[name], args))
    case 'generate_image': return proposal(name, parseOfficialInput(schemas[name], args))
    default: return invalid()
  }
}

/** Provider fields for catalogue comparison only. Conditional requirements belong to the local proposal. */
export const officialImageFields = {
  scene: { type: 'string', required: true }, standardId: { type: 'integer', required: true },
  prompt: { type: 'string', required: true }, scriptId: { type: 'integer', required: false },
  storyboardId: { type: 'integer', required: false }, episodeId: { type: 'integer', required: false },
  ratio: { type: 'string', required: false }, resolution: { type: 'string', required: false },
  assetName: { type: 'string', required: false }, assetType: { type: 'integer', required: false },
  imageUrls: { type: 'array', required: false }, quality: { type: 'string', required: false },
  style: { type: 'integer', required: false }, genNum: { type: 'integer', required: false },
}

function describeImage() {
  const { imageUrls, ...fields } = structuredClone(officialImageFields)
  return {
    fields: {
      ...fields,
      scene: { ...fields.scene, values: [...image.shape.scene.options] },
      ratio: { ...fields.ratio, required: true, values: [...ratio.options] },
      resolution: { ...fields.resolution, required: true, values: [...image.shape.resolution.options] },
      quality: { ...fields.quality, values: ['low', 'medium', 'high'] },
      style: { ...fields.style, values: [0, 1, 2, 3, 4, 5, 6] },
      assetType: { ...fields.assetType, values: [1, 2, 3] },
      referenceAssetMaterialIds: { ...imageUrls },
    },
    constraints: [
      'workflow 还需 assetName 和 assetType（1 角色、2 场景、3 道具）。storyboard 还需 storyboardId，可选 episodeId。两类字段不可混用。',
      '名称单行最多 128 字，提示词最多 4096 字。genNum 最多 15 张，使用所选模型支持的数量、清晰度和比例。',
      '纯提示词省略 referenceAssetMaterialIds。参考图按顺序填写 1 至 12 个本项目已获准使用的图片版本号，取自 list_assets 的 materials[].assetMaterialId。',
    ],
  }
}

/**
 * Describe the narrower local fields that may enter a new review. No user-supplied authorization flags are accepted.
 * @param name - Exact supported operation.
 * @returns Local requirements, effects, and checks still needed before execution.
 * @throws {HarnessError} INVALID_ARGS for an unknown operation.
 */
export function describeOfficialChange(name: string): ChangeDescription {
  const method = changeName(name)
  const description = method === 'generate_image' ? describeImage() : describeOfficialDraft(method)
  const constraints = method === 'generate_image' ? [...description.constraints] : description.constraints.slice(1)
  if (method === 'create_storyboards') constraints.push('storyboards 是对象数组。建卡后再追加素材，再按已存编号写入引用。')
  if (method === 'add_storyboard_materials') constraints.push('materials 是对象数组。素材和分镜必须属于同一项目。')
  if (method === 'generate_video') constraints.push('只传 scriptId 和正整数数组 storyboardIds。')
  if (method === 'update_storyboard') constraints.push('只改提示词时保留已存的模型配置，保存后回读核对素材编号。')
  const fields = { ...description.fields, ...(method === 'create_workflow_project' ? {} : { scriptId: { type: 'integer', required: true } }) }
  return {
    name: method, label: labels[method], paid: paid(method), fields,
    constraints: [
      ...constraints, 'ID 为正安全整数，列表不可重复，最多 50 项。禁止传入链接、上传内容、凭据和授权字段。',
      paid(method) ? '生成会产生费用。先核对项目、素材用途与报价，等待本人确认。' : '仅修改指定项目记录。先核对目标并等待本人确认，不生成媒体。',
      '准备不会提交。受理不明时只核对原单，不重发。',
    ],
  }
}
