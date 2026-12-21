/** Reduce the Console's account-filtered answers to the fields visible in a chat card. */

import { z } from 'zod'
import type { MuseConsoleBoard, MuseConsoleTaskRow } from './types.ts'

const text = z.string().max(8192)
const label = z.string().trim().min(1).max(8192)
const number = z.number().int().nonnegative()
const id = number.positive()
const detail = text.nullish()
const due = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)

/** Task identity, current version and the page's exact capability. Older services leave `canEdit` absent. */
const task = z.object({ id, version: id, title: text, rename: detail, stage: z.object({ name: text }),
  note: detail, due: due.nullable(), canEdit: z.boolean().optional() })

/** Maximum number of preview rows. Opening the Console shows the complete page. */
export const CONSOLE_PREVIEW_ROWS = 5

/**
 * Read and validate task rows supplied by the Console. Unavailable capabilities render read-only.
 * @param raw - The result returned by tasks.list.
 * @returns Visible task rows, most recently added first.
 */
export function consoleTaskRows(raw: unknown): (MuseConsoleTaskRow & { readonly rename?: string })[] {
  return z.object({ rows: z.array(task) }).parse(raw).rows.map(row => ({
    id: row.id, version: row.version, title: row.title, stage: row.stage.name, ...(row.rename ? { rename: row.rename } : {}),
    note: row.note ?? '', due: row.due, canEdit: row.canEdit === true,
  })).sort((left, right) => right.id - left.id)
}

const entry = z.object({ title: label, status: detail })
const holder = z.object({ name: label, usedFen: number, quotaFen: number.nullable().optional() })
const memberQuotas = z.object({ view: z.literal('lead'), rows: z.array(holder) })
const adminQuotas = z.object({ groups: z.array(z.object({ members: z.array(holder) })), others: z.array(holder) })
const balanceQuotas = z.object({ people: z.array(z.object({
  name: label, leftFen: z.number().int().nullable(), receivedFen: number.nullable(), label: detail,
})) })

type Item = { label: string; detail?: string }

function item(label: string, detail?: string | null): Item {
  return { label, ...(detail ? { detail } : {}) }
}

const yuan = (fen: number): string => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(fen / 100)

/**
 * Extract the small preview from a read-only Console page response.
 * @param board - A Console page other than the task table.
 * @param raw - Authorized result from that page's registered read ability.
 * @returns Preview items in page order; the caller applies its row limit and filter.
 */
export function consolePageItems(board: Exclude<MuseConsoleBoard, 'tasks'>, raw: unknown): Item[] {
  switch (board) {
    case 'candidates': {
      const { lines } = z.object({ lines: z.record(z.string(), z.array(entry)) }).parse(raw)
      return Object.entries(lines).flatMap(([line, rows]) => rows.map(row => item(row.title, line)))
    }
    case 'scripts': return z.object({ rows: z.array(entry) }).parse(raw).rows.map(row => item(row.title, row.status))
    case 'projects': return z.object({ projects: z.array(z.object({ name: label, fen: number.optional() })) })
      .parse(raw).projects.map(row => item(row.name, row.fen === undefined ? undefined : yuan(row.fen)))
    case 'records': return z.object({ rows: z.array(z.object({ model: label, project: detail, state: detail })) })
      .parse(raw).rows.map(row => item(row.project ? `${row.project} · ${row.model}` : row.model, row.state))
    case 'feedback': return z.object({ items: z.array(entry) }).parse(raw).items.map(row => item(row.title, row.status))
    case 'quota': {
      const answer = z.union([memberQuotas, adminQuotas, balanceQuotas]).parse(raw)
      if ('people' in answer) return answer.people.map(row => item(row.name, row.leftFen === null || row.receivedFen === null
        ? row.label
        : `${yuan(row.leftFen)} / ${yuan(row.receivedFen)}`))
      const holders = 'view' in answer ? answer.rows : [...answer.groups.flatMap(group => group.members), ...answer.others]
      return holders.map(row => item(row.name, row.quotaFen == null ? yuan(row.usedFen) : `${yuan(row.usedFen)} / ${yuan(row.quotaFen)}`))
    }
    case 'usage': {
      const { person, totals, status, ledger } = z.object({ person: z.object({ name: label }),
        totals: z.object({ fen: number.optional(), costFen: number.optional() }).optional(),
        status: z.object({ usedFen: number.nullish() }).optional(),
        ledger: z.object({ error: z.unknown(), services: z.array(z.object({ label, fen: number.nullish() })) }).optional() }).parse(raw)
      if (ledger?.error === null && ledger.services.length > 0) {
        return ledger.services.map(service => item(service.label, service.fen == null ? undefined : yuan(service.fen)))
      }
      const amount = status?.usedFen ?? totals?.fen ?? totals?.costFen
      return [item(person.name, amount === undefined ? undefined : yuan(amount))]
    }
  }
}
