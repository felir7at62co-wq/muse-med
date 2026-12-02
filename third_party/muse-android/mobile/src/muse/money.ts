// Muse: a card that spends money (the computer's approval.requestMoney, `money: true`) reads the same in the chat and
// in Needs you: its title, then the asking tool's own line saying what it will do and what it costs. When the computer
// names the sum (`amount`, from spend.js) the card shows it on its own line and may fold the reason; without it the reason
// is where the sum is written, so it is never cut and 确认 waits until it is all on screen.

/** The title of a card that spends money. */
export const MONEY_CARD_TITLE = '确认花钱'

/** What a card shows in place of a sum the studio did not price (spend.js asks for those as for big ones). */
export const MONEY_UNPRICED = '价格没算出来'

/** How many lines of the reason a card shows folded, when its sum has a line of its own. */
export const MONEY_REASON_LINES = 3

/**
 * The Needs you line of a card that spends money.
 * @param reason - what the tool will do and what it costs, as the computer sends it.
 * @param taskTitle - the background task that asks, when one does.
 * @returns the task, the title and the cost line, joined like the other rows.
 */
export function moneySummary(reason: string | undefined, taskTitle?: string): string {
  return [taskTitle, MONEY_CARD_TITLE, reason].filter(Boolean).join(' · ')
}

/**
 * A card's sum as the card shows it.
 * @param amount - the computer's `amount`: fen, null when unpriced, or undefined when the computer did not say.
 * @returns `¥1,240.00`, {@link MONEY_UNPRICED}, or null when there is no sum to show.
 */
export function moneyAmountText(amount: { fen: number | null } | undefined): string | null {
  if (amount === undefined) return null
  if (amount.fen === null || !Number.isFinite(amount.fen)) return MONEY_UNPRICED
  const [whole, cents] = (Math.abs(amount.fen) / 100).toFixed(2).split('.')
  return `${amount.fen < 0 ? '-' : ''}¥${whole.replace(/\B(?=(\d{3})+(?!\d))/gu, ',')}.${cents}`
}

/** How a money card lays out its sum and reason, and whether 确认 may be pressed. */
export interface MoneyCardLayout {
  /** The sum on its own line, or null when the computer named none. */
  readonly amountText: string | null
  /** The reason's line limit; undefined shows it whole. */
  readonly reasonLines: number | undefined
  /** Whether the reason offers 展开 / 收起. */
  readonly foldable: boolean
  /** Whether 确认 may be pressed: the sum is on screen, on its own line or in the whole reason. */
  readonly canConfirm: boolean
}

/**
 * Lay out one money card.
 * @param approval - the card's `amount` and `reason`.
 * @param expanded - whether the person opened the folded reason.
 * @returns the sum line, the reason's line limit, whether it folds and whether 确认 is enabled.
 */
export function moneyCardLayout(approval: { amount?: { fen: number | null }; reason: string }, expanded: boolean): MoneyCardLayout {
  const amountText = moneyAmountText(approval.amount)
  // Without a sum of its own the reason carries the sum, so it is shown whole.
  const long = approval.reason.split('\n').length > MONEY_REASON_LINES || approval.reason.length > MONEY_REASON_LINES * 18
  const foldable = amountText !== null && long
  const reasonLines = foldable && !expanded ? MONEY_REASON_LINES : undefined
  return { amountText, reasonLines, foldable, canConfirm: amountText !== null || reasonLines === undefined }
}
