/**
 * What each conversation last read of a storyboard card, so a write can tell that the card changed since.
 *
 * Only the content a person edits counts: the name, episode, order, model settings and bound materials. Generation progress,
 * audit fields and task lists change without anyone editing the card and are left out. The record lives in this Host's
 * memory; after a restart a conversation starts with no record, and its first write is checked against nothing.
 *
 * @module
 */
import { stableJson, stableSha256, wireText } from '@deepseek-ai/dsh-jubian-api'

type Row = Record<string, unknown>

/** The card fields a person edits. */
const EDITABLE = ['scriptId', 'episodeId', 'episodeCount', 'storyboardName', 'sortOrder', 'modelConfig', 'storyboardMaterialList'] as const
const MATERIAL_AUDIT = new Set(['id', 'updateTime', 'updateBy', 'createTime', 'createBy'])

/** Someone changed a card after this conversation last read it. */
export interface CardConflict {
  /** Who 剧变 says changed it last, or null when the card does not say. */
  readonly changed_by: string | null
  /** When 剧变 says it changed last, as 剧变 writes the time, or null. */
  readonly changed_at: string | null
  /** Each changed field; model settings are named one by one as `modelConfig.<field>`. */
  readonly changed_fields: readonly string[]
}

/** The card check one write applies to the cards it reads anyway: before writing, and after. */
export interface CardCheck {
  /**
   * @param storyboardId - The card about to be written.
   * @param board - The card as read just before the write.
   * @returns A refusal naming who changed the card, when and which fields, or nothing when the write may go ahead.
   */
  refusal(storyboardId: number, board: Row): Record<string, unknown> | undefined
  /**
   * @param storyboardId - The card just written.
   * @param board - The card as it stands after the write.
   */
  remember(storyboardId: number, board: Row): void
}

function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch (error) {
    // A field that is not JSON is compared as the text it is.
    void error
    return value
  }
}

/**
 * The editable content of one card, with JSON fields parsed and per-row audit fields removed.
 * @param board - The card as `GET /aigc/storyboard/{id}` returns it.
 * @returns The content a version is computed from.
 */
export function cardContent(board: Row): Row {
  const content: Row = {}
  for (const field of EDITABLE) content[field] = parsed(board[field]) ?? null
  const materials = content.storyboardMaterialList
  if (Array.isArray(materials)) {
    const rows: unknown[] = materials
    content.storyboardMaterialList = rows.map((row: unknown) => (row !== null && typeof row === 'object' && !Array.isArray(row)
      ? Object.fromEntries(Object.entries(row).filter(([field]) => !MATERIAL_AUDIT.has(field))) : row))
  }
  return content
}

function changedFields(before: Row, after: Row): string[] {
  const fields: string[] = []
  for (const field of EDITABLE) {
    if (stableJson(before[field] ?? null) === stableJson(after[field] ?? null)) continue
    const was = before[field], now = after[field]
    if (field === 'modelConfig' && was !== null && typeof was === 'object' && now !== null && typeof now === 'object') {
      const keys = new Set([...Object.keys(was), ...Object.keys(now)])
      for (const key of [...keys].sort()) {
        if (stableJson((was as Row)[key] ?? null) !== stableJson((now as Row)[key] ?? null)) fields.push(`modelConfig.${key}`)
      }
    } else fields.push(field)
  }
  return fields
}

/** Each conversation's last read of each card, held by the Host that runs the storyboard tool. */
export class CardReads {
  readonly #reads = new Map<string, { version: string; content: Row }>()

  /**
   * @param limit - Most cards remembered across all conversations; the oldest read is forgotten first.
   */
  constructor(private readonly limit: number) {}

  /**
   * Remember what a conversation now holds of a card.
   * @param reader - The conversation.
   * @param storyboardId - The card.
   * @param board - The card as read.
   */
  remember(reader: string, storyboardId: number, board: Row): void {
    const key = `${reader}\0${String(storyboardId)}`, content = cardContent(board)
    this.#reads.delete(key)
    this.#reads.set(key, { version: stableSha256(content), content })
    for (const oldest of this.#reads.keys()) {
      if (this.#reads.size <= this.limit) break
      this.#reads.delete(oldest)
    }
  }

  /**
   * Compare a card as read now with what the conversation last read.
   * @param reader - The conversation.
   * @param storyboardId - The card.
   * @param board - The card as read now.
   * @returns The conflict when the editable content differs; nothing when it is the same or the conversation never read it.
   */
  changed(reader: string, storyboardId: number, board: Row): CardConflict | undefined {
    const last = this.#reads.get(`${reader}\0${String(storyboardId)}`)
    const content = cardContent(board)
    if (last === undefined || last.version === stableSha256(content)) return undefined
    return { changed_by: wireText(board.updateBy), changed_at: wireText(board.updateTime),
      changed_fields: changedFields(last.content, content) }
  }
}
