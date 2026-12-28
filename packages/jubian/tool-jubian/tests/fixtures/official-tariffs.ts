/** Synthetic, unwrapped official catalogues for keyless quote and dispatch checks. */
import { MEDIA_ALLOWED_ORIGINS } from '@deepseek-ai/dsh-jubian-api'

type Request = { name: string; args: Readonly<Record<string, unknown>> }

/**
 * Create fresh project, card, attachment, tariff, specification and balance rows.
 * @returns Mutable per-test replies and a read-only callback. Video and image rows are selected by the requested kind.
 */
export function officialTariffs() {
  const location = { scriptId: 11, episodeId: 77, storyboardId: 22 }
  const video = { name: 'generate_video', args: { scriptId: 11, storyboardIds: ['22'] } }
  const fields = { standardId: 9, ratio: '9:16', resolution: '2K', prompt: '窗边的一盏灯', genNum: 1 }
  const image = { name: 'generate_image', args: { ...fields, scriptId: 11, scene: 'workflow', assetName: '台灯', assetType: 3 } }
  const fusion = { name: 'generate_image', args: { ...fields, ...location, scene: 'storyboard' } }
  const config = { modelId: 'doubao-seedance-2.0', platformId: 'DEMO', standardId: 7, videoStandardId: 8,
    genType: 1, ratio: '9:16', resolution: '720p', duration: 4, genNum: 1, prompt: '窗外的光逐渐亮起来。' }
  const bound = { materialType: 'image', assetId: 4, assetMaterialId: 5, storyboardMaterialId: 6, sortOrder: 1 }
  const replies = {
    get_script_detail: { projectId: 11, scriptStyle: 0 },
    get_balance: { userId: 71, availableAmount: '12.00', remainingAmount: '15.00', withholdAmount: '3.00' },
    list_storyboards: { total: 1, storyboards: [{ ...location, modelConfig: config, materials: [{ assetId: 4 }] }] },
    list_storyboard_materials: { ...location, total: 1, materials: [bound] },
    list_assets: { source: 'script', total: 1, assets: [{ scriptId: 11, assetId: 4, assetType: 3, materials: [
      { assetMaterialId: 5, materialType: 'image', assetUrl: MEDIA_ALLOWED_ORIGINS[0] + '/lamp.png' },
    ] }] },
    list_charge_standards: { total: 1, models: [{ modelId: config.modelId, standardId: 7, platformId: 'DEMO',
      platformName: '示例平台', modelTypeDesc: '视频', unitPrice: '0.224', unit: '元/条', unitDivisor: 1 }] },
    list_video_standards: { total: 1, standards: [{ modelId: config.modelId, videoStandardId: 8, ratio: config.ratio,
      resolution: config.resolution, width: 720, height: 1280, frames: 24 }] },
  }
  const imageReplies = {
    list_charge_standards: { total: 1, models: [{ modelId: 'doubao-seedream-5-5-261028', standardId: 9, platformName: '示例平台',
      modelTypeDesc: '图片', unitPrice: '0.18', unit: '元/张', unitDivisor: 1 }] },
    list_video_standards: { total: 1, standards: [{ modelId: 'doubao-seedream-5-5-261028', videoStandardId: 10,
      ratio: fields.ratio, resolution: fields.resolution }] },
  }
  const read = async ({ name, args }: Request): Promise<unknown> => {
    if (name === 'list_charge_standards' && args.modelType === 2) return imageReplies.list_charge_standards
    if (name === 'list_video_standards' && args.standardId === 9) return imageReplies.list_video_standards
    if (!Object.hasOwn(replies, name)) throw new Error('Unexpected official quote request: ' + name)
    return replies[name as keyof typeof replies]
  }
  return { video, image, fusion, replies, imageReplies, read }
}
