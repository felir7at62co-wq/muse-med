// The counts and the list always describe the same visible requests.
export const INBOX_GROUPS = ['decide', 'fix', 'suggest']

/**
 * Count pending items by group after selecting the visible cards.
 * @param items - The ordered items visible to the reader.
 * @returns The items, total and group counts.
 */
export function summarizeInbox(items) {
  const counts = Object.fromEntries(INBOX_GROUPS.map(group => [group, items.filter(item => item.group === group).length]))
  return { count: items.length, counts, items }
}

/**
 * Remove money cards from paired views and from a window whose account changed.
 * @param inbox - The last inbox summary from the host, if present.
 * @returns The original summary if nothing was hidden, otherwise a new list and counts.
 */
export function withoutMoneyInbox(inbox) {
  if (!Array.isArray(inbox?.items) || !inbox.items.some(item => item.money === true)) return inbox
  return summarizeInbox(inbox.items.filter(item => item.money !== true))
}
