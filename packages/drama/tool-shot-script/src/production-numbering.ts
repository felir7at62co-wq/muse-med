/**
 * Card names and sort order for `muse_production` packages, chosen so a plan never takes the name of a card that
 * Muse did not save in this episode.
 *
 * @module
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ProductionNumbering } from './production-types.ts'

/** One storyboard row from the project inventory. */
type Board = Record<string, unknown>

const planIdentity = z.object({ script_id: z.number(), episode: z.number(),
  numbering: z.object({ prefix: z.string(), start_index: z.number(), sort_offset: z.number() }).optional() }).loose()
const receiptsSchema = z.record(z.string(), z.object({ storyboard_id: z.number() }).loose())

/** Cards earlier `muse_production` applies saved in one episode, and how the latest of those plans named them. */
export interface ProductionOwnCards {
  cards: Set<number>
  /** Numbering of the most recently applied plan; plans saved before numbering was recorded used `EP{nn}-P{index}` from 0. */
  numbering: ProductionNumbering | undefined
}

/**
 * Collect the cards earlier `muse_production` applies saved in one episode, from the receipts beside each saved plan.
 * @param root - Project folder holding `.muse/production`.
 * @param scriptId - 剧变 project of the plan.
 * @param episode - Display episode number.
 * @returns Storyboard IDs the receipts of plans for this project and episode name, and the latest such plan's numbering.
 */
export async function productionOwnCards(root: string, scriptId: number, episode: number): Promise<ProductionOwnCards> {
  const folder = join(root, '.muse', 'production'), cards = new Set<number>()
  let names: string[]
  try { names = await readdir(folder) } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { cards, numbering: undefined }
    throw error
  }
  let latest: { at: number; numbering: ProductionNumbering } | undefined
  for (const name of names.filter(entry => entry.endsWith('.receipts.json'))) {
    const plan = planIdentity.safeParse(await readJson(join(folder, name.replace(/\.receipts\.json$/u, '.json'))))
    if (!plan.success || plan.data.script_id !== scriptId || plan.data.episode !== episode) continue
    const receipts = receiptsSchema.safeParse(await readJson(join(folder, name)))
    if (!receipts.success || !Object.keys(receipts.data).length) continue
    for (const receipt of Object.values(receipts.data)) cards.add(receipt.storyboard_id)
    const at = (await stat(join(folder, name))).mtimeMs
    if (latest === undefined || at > latest.at) {
      latest = { at, numbering: plan.data.numbering ?? { prefix: `EP${String(episode).padStart(2, '0')}`, start_index: 1, sort_offset: 0 } }
    }
  }
  return { cards, numbering: latest?.numbering }
}

/**
 * Read one JSON file.
 * @param path - File to read.
 * @returns Its parsed value, or undefined when the file is absent or is not JSON.
 */
async function readJson(path: string): Promise<unknown> {
  let text: string
  try { text = await readFile(path, 'utf8') } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  try { return JSON.parse(text) } catch (error) {
    // A damaged plan or receipt file proves no card ownership; the card is then treated as another card.
    void error
    return undefined
  }
}

/**
 * Choose the card name prefix, first package number and sort offset for one episode's plan.
 * An explicit choice wins; otherwise the numbering of the plan being updated, or of the episode's latest applied plan, is
 * kept; otherwise numbering continues after the episode's other cards, so their names and positions stay theirs.
 * @param input - The episode, its other cards, any explicit choice and the plan being updated.
 * @returns Numbering for the plan's packages.
 */
export function productionNumbering(input: {
  episode: number
  others: readonly Board[]
  namePrefix: string | undefined
  startIndex: number | undefined
  /** Numbering of the plan being updated, or else of the episode's latest applied plan. */
  previous: ProductionNumbering | undefined
}): ProductionNumbering {
  const prefix = input.namePrefix ?? input.previous?.prefix ?? `EP${String(input.episode).padStart(2, '0')}`
  if (input.startIndex === undefined && input.namePrefix === undefined && input.previous !== undefined) return input.previous
  const numbers = input.others.flatMap((row) => {
    const name = typeof row.storyboardName === 'string' ? row.storyboardName : ''
    const number = name.startsWith(`${prefix}-P`) ? Number(name.slice(prefix.length + 2)) : Number.NaN
    return Number.isSafeInteger(number) && number > 0 ? [number] : []
  })
  const orders = input.others.flatMap(row => typeof row.sortOrder === 'number' && Number.isSafeInteger(row.sortOrder) ? [row.sortOrder] : [])
  const start = input.startIndex ?? Math.max(0, ...numbers) + 1
  return { prefix, start_index: start, sort_offset: orders.length ? Math.max(start - 1, Math.max(...orders) + 1) : start - 1 }
}

/**
 * Name one package under a numbering.
 * @param numbering - The plan's numbering.
 * @param index - Package ordinal in the plan, from 1.
 * @returns The card name and its sort order.
 */
export function packageCard(numbering: ProductionNumbering, index: number): { name: string; sort_order: number } {
  return { name: `${numbering.prefix}-P${numbering.start_index + index - 1}`, sort_order: numbering.sort_offset + index - 1 }
}
