/**
 * What a small console card shows: the few figures and rows of usage, quota or generation records, taken from the console's own
 * answers to the person's abilities (`usage.person`, `usage.overview`, `quota.view`, `records.list`). The card draws exactly this,
 * and it is the tool's result, so what the person sees is what the conversation records. The full page opens in the card's full
 * screen. Amounts are in fen.
 *
 * @module
 */

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const fieldsOf = (value: unknown): Fields => (isFields(value) ? value : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const maybe = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const text = (value: unknown): string => (typeof value === 'string' ? Array.from(value).slice(0, 60).join('') : '')

/** Days of the series a card draws, newest last. */
const SERIES_DAYS = 31
/** People, holders or rows a card lists. */
const ROWS = 8

/** One day of a usage series: generation spend in fen and chat tokens. */
export interface UsageDay {
  readonly day: number
  readonly fen: number
  readonly tokens: number
}

/** Usage totals: chat calls and tokens, images and videos with their spend in fen, and calls without a price. */
export interface UsageTotals {
  readonly chatCalls: number
  readonly tokens: number
  readonly images: number
  readonly imageFen: number
  readonly videos: number
  readonly videoFen: number
  readonly unpriced: number
}

/** The usage figures a card shows. */
export interface UsageCard {
  /** One account on every device, or everyone the console lets the person see. */
  readonly scope: 'person' | 'team'
  /** For `team`: whether the console counted the whole company rather than a lead and their members. */
  readonly everyone?: boolean | undefined
  readonly range: string
  readonly name?: string | undefined
  readonly account?: string | undefined
  readonly totals: UsageTotals
  readonly quota?: { readonly usedFen: number; readonly quotaFen: number | null } | undefined
  readonly series: readonly UsageDay[]
  readonly top?: ReadonlyArray<{ readonly name: string; readonly fen: number; readonly tokens: number }> | undefined
  /** Money the gateway's ledger settled over the range, chat included, in fen; absent when the console did not read the ledger. */
  readonly spend?: { readonly fen: number; readonly chatFen: number } | undefined
}

/**
 * The ledger's money for the answer's range, summed over its services.
 * @param raw - The answer's `ledger`, which a console without the money ledger leaves out.
 * @returns Total and chat fen, or undefined when there is no ledger, it could not be read, or it lists no service.
 */
function spendOf(raw: unknown): UsageCard['spend'] {
  const ledger = fieldsOf(raw), services = list(ledger['services']).map(fieldsOf)
  if (ledger['error'] !== null || services.length === 0) return undefined
  const sum = (rows: Fields[]): number => rows.reduce((total, row) => total + count(row['fen']), 0)
  return { fen: sum(services), chatFen: sum(services.filter(row => row['key'] === 'chat')) }
}

function totalsOf(raw: unknown): UsageCard['totals'] {
  const totals = fieldsOf(raw), tokens = fieldsOf(totals['tokens'])
  return { chatCalls: count(totals['chatCalls']), tokens: count(tokens['input']) + count(tokens['output']), images: count(totals['images']),
    imageFen: count(totals['imageFen']), videos: count(totals['videos']), videoFen: count(totals['videoFen']), unpriced: count(totals['unpriced']) }
}

function seriesOf(raw: unknown): UsageDay[] {
  return list(raw).map(fieldsOf).map(day => ({ day: count(day['dayStart']), fen: count(day['image']) + count(day['video']), tokens: count(day['tokens']) }))
    .slice(-SERIES_DAYS)
}

/**
 * One person's usage (`usage.person`).
 * @param raw - The console's answer.
 * @returns The card's figures.
 */
export function personUsageCard(raw: unknown): UsageCard {
  const answer = fieldsOf(raw), person = fieldsOf(answer['person']), status = fieldsOf(answer['status'])
  const spend = spendOf(answer['ledger'])
  return { scope: 'person', range: text(answer['range']), name: text(person['name']), account: text(person['id']), totals: totalsOf(answer['totals']),
    quota: { usedFen: count(status['usedFen']), quotaFen: maybe(status['quotaFen']) }, series: seriesOf(answer['series']),
    ...spend === undefined ? {} : { spend } }
}

/**
 * The usage of everyone the person may see (`usage.overview`).
 * @param raw - The console's answer.
 * @returns The card's figures, with the people who spent most.
 */
export function teamUsageCard(raw: unknown): UsageCard {
  const answer = fieldsOf(raw)
  const top = list(answer['people']).map(fieldsOf).map(row => ({ name: text(row['name']) || text(row['account']), fen: count(row['totalFen']), tokens: count(row['tokens']) }))
    .sort((left, right) => right.fen - left.fen || right.tokens - left.tokens).slice(0, ROWS)
  const spend = spendOf(answer['ledger'])
  return { scope: 'team', everyone: fieldsOf(answer['scope'])['everyone'] === true, range: text(answer['range']), totals: totalsOf(answer['totals']),
    series: seriesOf(answer['series']), top, ...spend === undefined ? {} : { spend } }
}

/** The quota figures a card shows. */
export interface QuotaCard {
  readonly monthFen: number
  /** Spend today; null for a lead, whose answer has none. */
  readonly todayFen: number | null
  readonly poolsFen: number
  readonly enforced: boolean
  readonly counts: { readonly near: number; readonly stop: number; readonly unset: number }
  readonly holders: ReadonlyArray<{ readonly name: string; readonly usedFen: number; readonly quotaFen: number | null }>
}

/**
 * This month's quota (`quota.view`).
 * @param raw - The console's answer.
 * @returns The card's figures, with the holders who used most.
 */
export function quotaCard(raw: unknown): QuotaCard {
  const answer = fieldsOf(raw)
  const holderOf = (row: Fields) => ({ name: text(row['name']) || text(row['account']), usedFen: count(row['usedFen']), quotaFen: maybe(row['quotaFen']),
    kind: text(row['kind']) })
  // A lead's answer is their group: its pool, what was used and each member; an administrator's has every group and everyone outside one.
  const lead = answer['view'] === 'lead'
  const people = (lead ? list(answer['rows']) : [...list(answer['groups']).flatMap(group => list(fieldsOf(group)['members'])), ...list(answer['others'])])
    .map(fieldsOf).map(holderOf)
  const counted = (kind: string): number => people.filter(person => person.kind === kind).length
  const counts = lead ? { near: counted('near'), stop: counted('stop'), unset: counted('unset') } : fieldsOf(answer['counts'])
  const holders = people.sort((left, right) => right.usedFen - left.usedFen).slice(0, ROWS)
    .map(({ name, usedFen, quotaFen }) => ({ name, usedFen, quotaFen }))
  return { monthFen: lead ? count(answer['usedFen']) : count(fieldsOf(answer['month'])['totalFen']),
    todayFen: lead ? null : count(fieldsOf(answer['today'])['totalFen']), poolsFen: lead ? count(answer['poolFen']) : count(answer['poolsFen']),
    enforced: answer['enforced'] === true, counts: { near: count(counts['near']), stop: count(counts['stop']), unset: count(counts['unset']) }, holders }
}

/** One generation job a card lists: who, the model, its state and cost, the project and episode, and when it started. */
export interface RecordsRow {
  readonly name: string
  readonly model: string
  readonly state: string
  readonly fen: number | null
  readonly project: string
  readonly episode: number | null
  readonly at: number
}

/** Jobs, failed, still running, their spend in fen, and jobs without a price. */
export interface RecordsTotals {
  readonly jobs: number
  readonly failed: number
  readonly active: number
  readonly fen: number
  readonly unpriced: number
}

/** The generation records a card shows. */
export interface RecordsCard {
  readonly kind: string
  readonly range: string
  readonly totals: RecordsTotals
  readonly rows: readonly RecordsRow[]
}

/**
 * The newest image or video jobs (`records.list` with `kind`).
 * @param raw - The console's answer.
 * @returns The card's totals and its newest rows.
 */
export function recordsCard(raw: unknown): RecordsCard {
  const answer = fieldsOf(raw), totals = fieldsOf(answer['totals'])
  return { kind: text(answer['kind']), range: text(answer['range']),
    totals: { jobs: count(totals['jobs']), failed: count(totals['failed']), active: count(totals['active']), fen: count(totals['fen']), unpriced: count(totals['unpriced']) },
    rows: list(answer['rows']).map(fieldsOf).slice(0, ROWS).map(row => ({ name: text(row['name']) || text(row['account']), model: text(row['model']),
      state: text(row['state']), fen: maybe(row['fen']), project: text(row['project']), episode: maybe(row['episode']), at: count(row['startedAt']) })) }
}
