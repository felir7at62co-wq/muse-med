// Muse: a card that spends money (the computer's approval.requestMoney, `money: true`) reads the same in the chat and
// in Needs you: its title, then the asking tool's own line saying what it will do and what it costs.

/** The title of a card that spends money. */
export const MONEY_CARD_TITLE = '确认花钱'

/**
 * The Needs you line of a card that spends money.
 * @param reason - what the tool will do and what it costs, as the computer sends it.
 * @param taskTitle - the background task that asks, when one does.
 * @returns the task, the title and the cost line, joined like the other rows.
 */
export function moneySummary(reason: string | undefined, taskTitle?: string): string {
  return [taskTitle, MONEY_CARD_TITLE, reason].filter(Boolean).join(' · ')
}
