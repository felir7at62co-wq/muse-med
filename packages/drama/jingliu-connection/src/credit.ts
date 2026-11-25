/** People and balances an administrator or group lead manages, and numbered credit transfers the studio applies once. */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { isRecord, JingliuHttpError } from './http.ts'
import type { JingliuSession } from './index.ts'
import type { StudioCredit, StudioCreditPerson, StudioCreditRequest, StudioCreditTransfer } from './types.ts'

/** Deepest group nesting read from the studio's organization tree. */
const MAX_DEPTH = 16

function invalid(): never {
  throw new HarnessError('镜流返回的积分数据格式已变更，请更新 Muse。', 'JINGLIU_INVALID_RESULT')
}

function whole(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : invalid()
}

function userIdOf(value: unknown): number {
  const id = whole(value)
  return id > 0 ? id : invalid()
}

function label(value: unknown): string {
  return typeof value === 'string' ? value : invalid()
}

function members(value: unknown, group: string, self: number, depth: number, found: Map<number, StudioCreditPerson>): void {
  if (!Array.isArray(value) || depth > MAX_DEPTH) return invalid()
  for (const row of value) {
    if (!isRecord(row)) return invalid()
    const userId = userIdOf(row.user_id)
    const name = label(row.name)
    if (!found.has(userId)) {
      found.set(userId, { userId, name, role: label(row.role), group, balanceFen: whole(row.balance_fen), account: true,
        active: row.active !== false, self: userId === self })
    }
    members(row.members, name, self, depth + 1, found)
  }
}

/**
 * Flatten the organization the signed-in administrator or group lead manages.
 * @param org - `/budget/org` response.
 * @param mine - `/budget/me` response.
 * @returns The caller's role and every person in scope with their balance.
 */
export function credit(org: unknown, mine: unknown): StudioCredit {
  if (!isRecord(org) || !isRecord(org.me) || !Array.isArray(org.ungrouped) || !isRecord(mine)) return invalid()
  const self = userIdOf(org.me.user_id)
  const found = new Map<number, StudioCreditPerson>()
  members(org.roots, '', self, 0, found)
  for (const row of org.ungrouped) {
    if (!isRecord(row)) return invalid()
    const userId = userIdOf(row.user_id)
    if (found.has(userId)) continue
    found.set(userId, { userId, name: label(row.name), role: '', group: '', balanceFen: whole(row.balance_fen), account: row.in_org === true,
      active: row.active !== false, self: userId === self })
  }
  return { role: label(org.me.role), unlimited: org.me.unlimited === true, availableFen: whole(mine.available_fen),
    enforced: typeof mine.enforced === 'boolean' ? mine.enforced : null, people: [...found.values()] }
}

function transfer(value: unknown): StudioCreditTransfer {
  if (!isRecord(value) || (value.kind !== 'grant' && value.kind !== 'revoke')) return invalid()
  return { requestId: label(value.request_id), kind: value.kind, userId: userIdOf(value.user_id), amountFen: whole(value.amount_fen),
    availableFen: whole(value.available_fen) }
}

/**
 * Credit operations of one verified studio user. Host code only: no Remote method reaches the transfer.
 * The caller obtains the owner's confirmation before `send`.
 */
export class JingliuCreditDesk {
  /**
   * @param session - Verified studio user every call runs as.
   * @param current - The session that is signed in now.
   */
  constructor(private readonly session: JingliuSession, private readonly current: () => Promise<JingliuSession>) {}

  /**
   * Read the people this user manages.
   * @param signal - Caller cancellation.
   * @returns Their role, balances and whether the studio charges at all.
   */
  async read(signal: AbortSignal): Promise<StudioCredit> {
    try {
      return credit(await this.session.request('/budget/org', { signal }), await this.session.request('/budget/me', { signal }))
    } catch (error) {
      if (error instanceof JingliuHttpError && error.status === 403) {
        throw new HarnessError('当前账号在镜流不是管理员或组长，不能查看和分配积分。', 'JINGLIU_CREDIT_NOT_MANAGER')
      }
      throw error
    }
  }

  /**
   * Look up whether a numbered transfer moved credit.
   * @param requestId - Number of the transfer.
   * @param signal - Caller cancellation.
   * @returns The applied transfer, or null when that number moved nothing.
   */
  async find(requestId: string, signal: AbortSignal): Promise<StudioCreditTransfer | null> {
    let value: unknown
    try {
      value = await this.session.request('/budget/transfers/' + requestId, { signal })
    } catch (error) {
      if (error instanceof JingliuHttpError && (error.status === 404 || error.status === 405)) {
        throw new HarnessError('镜流还没有更新到支持在 Muse 里分配积分的版本。', 'JINGLIU_CREDIT_UNSUPPORTED')
      }
      throw error
    }
    if (!isRecord(value) || typeof value.found !== 'boolean') return invalid()
    return value.found ? transfer(value.transfer) : null
  }

  /**
   * Move credit once. The studio applies a number at most once, so the same request may be sent again.
   * @param request - Number, direction, person and amount the owner confirmed.
   * @returns The transfer the studio applied.
   */
  async send(request: StudioCreditRequest): Promise<StudioCreditTransfer> {
    const applied = transfer(await this.session.request('/budget/transfers', { method: 'POST', body: {
      request_id: request.requestId, kind: request.kind, user_id: request.userId, amount_fen: request.amountFen,
    } }))
    if (applied.requestId !== request.requestId || applied.kind !== request.kind || applied.userId !== request.userId
      || applied.amountFen !== request.amountFen) return invalid()
    return applied
  }

  /**
   * Check that the confirmed user is still the one signed in.
   * @returns Whether the login is unchanged.
   */
  async unchanged(): Promise<boolean> {
    return await this.current() === this.session
  }
}

/** Statuses with which the studio refuses a transfer before moving anything. */
const REFUSED: ReadonlySet<number> = new Set([400, 401, 403, 404, 405, 409, 422])

/**
 * Tell a transfer the studio refused from one whose outcome is unknown.
 * @param error - Failure of `send`.
 * @returns The studio's explanation, or null when the credit may have moved.
 */
export function creditRefusal(error: unknown): string | null {
  return error instanceof JingliuHttpError && REFUSED.has(error.status) ? error.message : null
}
