/**
 * One batch of asset images: what its money question says, whether making an image of it again is covered by what the person
 * agreed to, and the notice that hands the finished images to the conversation to look at.
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { AssetBatch, AssetCard, AssetCategory, AssetItem, AssetVersion } from './asset-card.ts'
import { sessionNotifier } from './session-notice.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * A finished batch of asset images, told to the conversation that asked for it; readers keep it as ordinary context.
     * @persistenceAttribution
     */
    'muse-asset-batch': { readonly kind: 'muse-asset-batch'; readonly form: 'notice'; readonly summary: string }
  }
}

/** The line a batch's first notice ends with when it made a character; taking it up is the agent's and the person's choice. */
export const FUSION_HINT = '如需调整主角造型，可在 muse_asset_manifest 的 files 中指定项目内的定妆图和造型参考图，保留现有版本。'
/** Characters of an asset's prompt a notice quotes; the manifest file holds the whole prompt. */
const PROMPT_SHOWN = 60
const WORDS: Readonly<Record<AssetCategory, string>> = { character: '角色', scene: '场景', prop: '道具', poster: '海报' }

const yuan = (fen: number): string => `¥${(fen / 100).toFixed(2)}`

/**
 * The money question's text for a batch.
 * @param title - The drama's title, when the manifest has one.
 * @param count - Images asked for.
 * @param fen - What the first round costs; null when the gateway gave no price.
 * @param redos - Times each image may be made again without another question.
 * @returns The sentence, with the most the batch can cost when images may be made again.
 */
export function batchApprovalText(title: string | undefined, count: number, fen: number | null, redos: number): string {
  const head = `资产清单生图${title === undefined ? '' : `「${title}」`}，共 ${count} 张`
  if (redos === 0) return `${head}，报价 ${fen === null ? '未定价' : yuan(fen)}。`
  return `${head}，首轮 ${fen === null ? '未定价' : yuan(fen)}。出完 Muse 自己看，不行的会重出（每张最多 ${redos} 次），`
    + `算上重出最多 ${fen === null ? '未定价' : yuan(fen * (1 + redos))}。`
}

/**
 * Whether a version was submitted under a request key: the key itself, or one that extends it for an item, a part or a wait.
 * @param requestId - The request key.
 * @param version - The version.
 * @returns True when the version is one of that request's.
 */
export function madeUnder(requestId: string, version: AssetVersion): boolean {
  return version.request_id === requestId || version.request_id?.startsWith(`${requestId}-`) === true
}

/**
 * The newest made image of an asset.
 * @param item - The asset.
 * @returns That version, or nothing.
 */
export function newestImage(item: AssetItem): AssetVersion | undefined {
  return item.versions.filter(version => version.state === 'done' && version.file !== undefined).sort((a, b) => b.n - a.n)[0]
}

/** The versions a batch made of one asset, oldest first. */
function versionsIn(batch: AssetBatch, item: AssetItem): AssetVersion[] {
  return item.versions.filter(version => version.batch === batch.request_id).sort((a, b) => a.n - b.n)
}

/** What a batch has cost or may still cost: each of its versions that was not lost, leaving out those of one request. */
function batchFen(card: AssetCard, batch: AssetBatch, except?: string): number {
  return card.items.flatMap(item => versionsIn(batch, item))
    .filter(version => version.state !== 'failed' && (except === undefined || !madeUnder(except, version)))
    .reduce((sum, version) => sum + (version.cost_fen ?? version.quote_fen ?? 0), 0)
}

/** Times a batch has made an asset again: its images beyond the first, leaving out any that was not made. */
function redoneIn(batch: AssetBatch, item: AssetItem, except?: string): number {
  const made = versionsIn(batch, item).filter(version => version.state !== 'failed' && (except === undefined || !madeUnder(except, version)))
  return Math.max(0, made.length - 1)
}

/**
 * Why making these assets again is not covered by what the person agreed to for a batch.
 * @param card - The saved manifest.
 * @param batch - The batch they were made in.
 * @param again - Each asset to make again with its price now, in fen.
 * @param redos - Times each asset may be made again.
 * @param requestId - The call's request key; a repeat of the call does not count against itself.
 * @returns The reason, or nothing when it is covered.
 */
export function redoRefusal(card: AssetCard, batch: AssetBatch, again: readonly { readonly item: AssetItem; readonly fen: number | null }[],
  redos: number, requestId: string): string | undefined {
  const outside = again.find(row => !batch.ids.includes(row.item.id))
  if (outside !== undefined) return `${outside.item.name} 不在那一批里`
  const used = again.find(row => redoneIn(batch, row.item, requestId) >= redos)
  if (used !== undefined) return `${used.item.name} 在那一批里已经重出过 ${redos} 次`
  const fen = again.reduce<number | null>((sum, row) => (sum === null || row.fen === null ? null : sum + row.fen), 0)
  if (batch.limit_fen === null || fen === null) return '没有报价'
  return batchFen(card, batch, requestId) + fen > batch.limit_fen ? `超过了那一批同意的 ${yuan(batch.limit_fen)}` : undefined
}

/** What the conversation is told about a batch, and the versions it will then have been told about. */
export interface AssetBatchNotice {
  readonly text: string
  /** One line for the person. */
  readonly summary: string
  readonly told: Readonly<Record<string, number>>
}

/**
 * The notice of a batch whose images have all ended: each new image with where it is and what it was to show, for the agent to
 * look at, how to make one again, and what was not made.
 * @param card - The saved manifest.
 * @param batch - The batch.
 * @param redos - Times each asset may be made again without another question.
 * @returns The notice, or nothing while an image of the batch is being made or when there is nothing new to tell.
 */
export function batchNotice(card: AssetCard, batch: AssetBatch, redos: number): AssetBatchNotice | undefined {
  const rows = card.items.filter(item => batch.ids.includes(item.id)).flatMap((item) => {
    const versions = versionsIn(batch, item)
    const last = versions.at(-1)
    return last === undefined ? [] : [{ item, versions, last }]
  })
  if (rows.some(row => row.versions.some(version => version.state === 'making'))) return undefined
  const fresh = rows.filter(row => row.last.n > (batch.told?.[row.item.id] ?? 0))
  if (fresh.length === 0) return undefined
  const made = fresh.filter(row => row.last.state === 'done')
  const missing = fresh.filter(row => row.last.state === 'failed')
  const shown = (text: string): string => {
    const line = Array.from(text.replace(/\s+/gu, ' ').trim())
    return line.length > PROMPT_SHOWN ? `${line.slice(0, PROMPT_SHOWN).join('')}…` : line.join('')
  }
  const left = (item: AssetItem): string => {
    const times = Math.max(0, redos - redoneIn(batch, item))
    return times === redos ? '' : times === 0 ? '（重出次数用完了）' : `（还能重出 ${times} 次）`
  }
  const text = [
    `资产清单${card.title === undefined ? '' : `「${card.title}」`}这批图出完了（批次号 ${batch.request_id}）：`
      + `${made.length} 张出好${missing.length === 0 ? '' : `，${missing.length} 张没出成`}，这批到现在花了 ${yuan(batchFen(card, batch))}。`,
    ...(made.length === 0 ? [] : [
      '出好的图要你自己看过再给用户：用 read_image 看保存的文件，图多时一次看十来张、记下结论再看下一组，也可以分给子代理看。看什么见 muse-asset-design；完整提示词在 assets/asset-card.json。',
      ...made.map(row => `- ${row.item.name}（${row.item.id}，${WORDS[row.item.category]}）${row.last.file ?? ''}｜要的是：${shown(row.item.prompt)}${left(row.item)}`),
    ]),
    ...(missing.length === 0 ? [] : ['没出成的（没扣钱）：',
      ...missing.map(row => `- ${row.item.name}（${row.item.id}）：${row.last.reason ?? '没出成'}`)]),
    ...(redos === 0 || batch.limit_fen === null ? [] : [
      `哪张不行，先用 muse_asset_manifest 改它的提示词，再调 muse_asset_generate：ids 写要重出的、redo_of_batch 写 ${batch.request_id}、request_id 换个新的。`
        + `每张最多重出 ${redos} 次，在用户同意过的 ${yuan(batch.limit_fen)} 内不用再问。`,
    ]),
    '看完、该重出的重出完，再把结果告诉用户，只说需要用户拿主意的。',
    ...(batch.told === undefined && made.some(row => row.item.category === 'character') ? [FUSION_HINT] : []),
  ].join('\n')
  return { text, summary: `资产图出完：${made.length} 张${missing.length === 0 ? '' : `，${missing.length} 张没出成`}`,
    told: { ...batch.told, ...Object.fromEntries(fresh.map(row => [row.item.id, row.last.n])) } }
}

/**
 * Build the delivery of an asset batch notice through {@link sessionNotifier}.
 * @param ctx - Plugin scope; `agents` and `sessionController` are read when a notice is sent.
 * @returns The delivery, resolving whether the conversation received the notice.
 */
export function assetBatchNotifier(ctx: Context): (sessionId: string, text: string, summary: string) => Promise<boolean> {
  return sessionNotifier(ctx, (text, summary) => createUserMessage({ content: [{ type: 'text', text }],
    source: { kind: 'muse-asset-batch', form: 'notice', summary: boundContextSummary(summary) } }))
}
