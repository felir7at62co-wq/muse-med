// Muse: which messages the phone sent are now shown back by the chat, so their pending
// (grey) bubbles can go. A sent message's echo is a user row with the same text and photo
// count that was not in the chat when the message went out (`known`, the row keys taken
// before sending: through the gateway the echo often arrives on the live feed before the
// send call answers). Each row answers for one sent message only, oldest first, so two
// quick sends of the same text each wait for their own row.
import type { ChatItem } from '../screens/chat/items.tsx'

/** A message on its way, as the chat's outbox keeps it. */
export interface PendingSend { item: ChatItem; known?: Set<string> }

/** Whether a chat row is the echo of a sent message. */
export const sameMessage = (row: ChatItem, sent: ChatItem): boolean =>
  row.kind === 'user' && (row.text ?? '').trim() === (sent.text ?? '').trim()
  && (row.imageRefs?.length ?? row.images ?? 0) === (sent.localImages?.length ?? 0)

/**
 * Removes pending sends once their echo is visible. Each matched key stays excluded from
 * the remaining sends, including when the next refresh shows the same rows.
 * @param pending - The outbox, oldest first.
 * @param rows - The chat's rows, oldest first.
 * @param keys - Each row's stable key (items.tsx keysOf), in the same order.
 * @returns The remaining outbox, or the original array when no echo was found.
 */
export function reconcileOutbox<T extends PendingSend>(pending: T[], rows: readonly ChatItem[], keys: readonly string[]): T[] {
  const matched = new Set<string>()
  const remaining = pending.filter(sent => {
    const known = sent.known
    if (known === undefined) return true
    const index = rows.findIndex((row, at) => !matched.has(keys[at]) && !known.has(keys[at]) && sameMessage(row, sent.item))
    if (index < 0) return true
    matched.add(keys[index])
    return false
  })
  if (matched.size === 0) return pending
  return remaining.map(sent => sent.known === undefined ? sent : { ...sent, known: new Set([...sent.known, ...matched]) })
}
