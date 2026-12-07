/**
 * Read-only account money shown to the Agent and the user before paid work, and the 剧变 account the stored sign-in
 * belongs to; reading them never refuses, reserves or charges.
 */
import { JubianError, type JubianClient } from '@deepseek-ai/dsh-jubian'
import type { MuseCreditMe } from '@deepseek-ai/dsh-muse-account'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

/** The current 剧变 account's money in yuan; `available_cny` is the remaining amount minus amounts withheld by running tasks. */
export interface JubianAccountBalance {
  readonly status: 'read'
  /** `quota-row` read the account quota row; `available-only` read the single available amount because the row was not readable. */
  readonly source: 'quota-row' | 'available-only'
  readonly available_cny: number
  readonly remaining_cny: number | null
  readonly withheld_cny: number | null
  readonly total_cny: number | null
}

/** The 剧变 account the stored sign-in belongs to, as `/getInfo` names it; the token is never part of it. */
export interface JubianAccountIdentity {
  readonly status: 'read'
  readonly user_id: number
  /** The account's sign-in name. */
  readonly user_name: string
  /** The account's nickname; null when it has none. */
  readonly nick_name: string | null
}

/** The signed-in person's Muse ledger money in yuan. */
export interface MuseAccountQuota {
  readonly status: 'read'
  /** `off` keeps no ledger, `record` charges without refusing, `enforce` refuses Muse-routed paid calls when nothing is left. */
  readonly mode: MuseCreditMe['mode']
  readonly left_cny: number
  readonly used_cny: number
  readonly total_cny: number
  readonly week_cny: number
  /** Days the rest lasts at the last 7 days' pace; null without recent spending. */
  readonly days_left: number | null
  /** The group lead who adds money, when there is one. */
  readonly lead_name: string | null
}

/** One account whose money could not be read, with a fixed code and a short Chinese reason. */
export interface FundsUnavailable {
  readonly status: 'unavailable'
  readonly code: string
  readonly reason: string
}

/** Each part read independently; one failing does not hide another. */
export interface AccountFunds {
  /** Who the stored 剧变 sign-in belongs to, read with the same request that finds the balance's account. */
  readonly jubian_account: JubianAccountIdentity | FundsUnavailable
  readonly jubian: JubianAccountBalance | FundsUnavailable
  readonly muse: MuseAccountQuota | FundsUnavailable
}

/** The 剧变 request capability the read needs. */
export type FundsClient = Pick<JubianClient, 'request'>

const MUSE_NOT_INSTALLED = '当前环境没有 Muse 账号服务'
const MUSE_REASONS: Readonly<Record<string, string>> = {
  'sign-in-required': '需要先登录 Muse',
  'not-configured': 'Muse 额度账本未开启',
  'rate-limited': 'Muse 请求过频，稍后再读',
  'invalid-response': 'Muse 返回的额度无法识别',
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function positiveId(value: unknown): number | undefined {
  const parsed = typeof value === 'string' && /^[1-9]\d*$/u.test(value) ? Number(value) : value
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

/** Provider amounts are yuan as numbers or decimal strings; keep 1/10000 yuan exactly so subtraction does not drift. */
function tenThousandths(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value
    : typeof value === 'string' && /^-?\d{1,15}(?:\.\d{1,8})?$/u.test(value.trim()) ? Number(value) : undefined
  return parsed !== undefined && Number.isFinite(parsed) ? Math.round(parsed * 10000) : undefined
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function yuan(units: number): number {
  return Math.round(units / 100) / 100
}

function contractChanged(detail: string): never {
  throw new JubianError('CONTRACT_CHANGED', detail)
}

async function data(client: FundsClient, path: string, signal: AbortSignal | undefined): Promise<unknown> {
  return (await client.request({ method: 'GET', path, ...(signal === undefined ? {} : { signal }) })).data
}

/** Why one 剧变 read failed, for the part named by `subject`; an unlisted code means the response was not recognized. */
function jubianReason(code: string, subject: '余额' | '账号信息'): string {
  switch (code) {
    case 'AUTHENTICATION_REQUIRED': return '剧变未登录或登录已失效'
    case 'PERMISSION_DENIED': return `当前剧变账号无权读取${subject}`
    case 'RATE_LIMITED': return '剧变请求过频，稍后再读'
    case 'NETWORK_ERROR': return '剧变暂时连不上'
    default: return `剧变返回的${subject}无法识别`
  }
}

function jubianUnavailable(subject: '余额' | '账号信息', signal: AbortSignal | undefined): (error: unknown) => FundsUnavailable {
  return (error) => {
    signal?.throwIfAborted()
    const code = error instanceof JubianError ? error.code : 'NETWORK_ERROR'
    return { status: 'unavailable', code, reason: jubianReason(code, subject) }
  }
}

function readIdentity(user: Record<string, unknown> | undefined): JubianAccountIdentity {
  const userId = positiveId(user?.userId), userName = text(user?.userName)
  if (userId === undefined || userName === null) return contractChanged('getInfo did not name the current account')
  return { status: 'read', user_id: userId, user_name: userName, nick_name: text(user?.nickName) }
}

async function readJubian(client: FundsClient, user: Record<string, unknown> | undefined,
  signal: AbortSignal | undefined): Promise<JubianAccountBalance> {
  const userId = positiveId(user?.userId)
  if (userId === undefined) return contractChanged('getInfo did not identify the current account')
  try {
    const rows = record(await data(client, `/quota/account/listUser?userId=${userId}&pageNum=1&pageSize=10`, signal))?.rows
    const row = Array.isArray(rows) ? rows.map(record).find(item => positiveId(item?.userId) === userId) : undefined
    const remaining = tenThousandths(row?.remainingAmount)
    if (row !== undefined && remaining !== undefined) {
      const withheld = tenThousandths(row.withholdAmount), total = tenThousandths(row.totalAmount)
      return { status: 'read', source: 'quota-row', available_cny: yuan(remaining - (withheld ?? 0)), remaining_cny: yuan(remaining),
        withheld_cny: withheld === undefined ? null : yuan(withheld), total_cny: total === undefined ? null : yuan(total) }
    }
  } catch (error) {
    // Any refusal of the quota row other than a lapsed login falls back to the single available amount, as the quota page does.
    if (!(error instanceof JubianError) || error.code === 'AUTHENTICATION_REQUIRED') throw error
  }
  const available = tenThousandths(await data(client, `/quota/account/userAvailable?userId=${userId}`, signal))
  if (available === undefined) return contractChanged('userAvailable did not return an amount')
  return { status: 'read', source: 'available-only', available_cny: yuan(available), remaining_cny: null, withheld_cny: null, total_cny: null }
}

async function readMuse(credit: (() => Promise<MuseCreditMe>) | undefined): Promise<MuseAccountQuota | FundsUnavailable> {
  if (credit === undefined) return { status: 'unavailable', code: 'not-installed', reason: MUSE_NOT_INSTALLED }
  let me: MuseCreditMe
  try { me = await credit() }
  catch (error) {
    const remote: unknown = error instanceof RemoteError ? error.code : undefined
    const code = typeof remote === 'string' && remote.startsWith('muse-credit/') ? remote.slice('muse-credit/'.length) : 'unavailable'
    return { status: 'unavailable', code, reason: MUSE_REASONS[code] ?? 'Muse 额度暂时读不到' }
  }
  return { status: 'read', mode: me.mode, left_cny: me.left_fen / 100, used_cny: me.used_fen / 100, total_cny: me.total_fen / 100,
    week_cny: me.week_fen / 100, days_left: me.days_left, lead_name: me.lead_name }
}

/**
 * Read who the stored 剧变 sign-in belongs to, that account's balance and the signed-in person's Muse ledger money,
 * each independently; the 剧变 identity and balance share one `/getInfo` read.
 * @param client - 剧变 client carrying the stored 剧变 sign-in; only fixed read-only GETs are sent.
 * @param credit - Muse ledger read of the signed-in person, absent when the composition has no Muse account service.
 * @param signal - Caller cancellation; an abort is rethrown instead of being reported as an unavailable part.
 * @returns Each part, or why that part could not be read.
 */
export async function readAccountFunds(client: FundsClient, credit: (() => Promise<MuseCreditMe>) | undefined,
  signal?: AbortSignal): Promise<AccountFunds> {
  const user = data(client, '/getInfo', signal).then(info => record(record(info)?.user))
  const account = user.then(readIdentity).catch(jubianUnavailable('账号信息', signal))
  const jubian = user.then(async found => await readJubian(client, found, signal)).catch(jubianUnavailable('余额', signal))
  const [jubianAccount, jubianFunds, museFunds] = await Promise.all([account, jubian, readMuse(credit)])
  signal?.throwIfAborted()
  return { jubian_account: jubianAccount, jubian: jubianFunds, muse: museFunds }
}
