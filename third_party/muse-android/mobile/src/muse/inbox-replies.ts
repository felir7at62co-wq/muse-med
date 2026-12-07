import type { Bot, Room, TeamState } from '../connection.ts'
import type { ChatItem } from '../screens/chat/items.tsx'
import { cleanPreview } from '../screens/chat/settled.ts'

type Conversation = { kind: 'bot'; item: Bot } | { kind: 'room'; item: Room }
export type ReplyCandidate = Conversation & { changedAt: number }
export interface ReplyPreview { at: number; text?: string }

/**
 * Finds conversations whose latest activity merits checking the history for a reply.
 * @param team - the computer's current team state.
 * @param seenAt - the phone's last-read timestamp for a conversation.
 * @returns Visible conversations with activity newer than their read watermark.
 */
export function replyCandidates(team: TeamState | null, seenAt: (id: string) => number): ReplyCandidate[] {
  const completed = team?.work?.completed
  return [
    ...(team?.bots ?? []).map(item => ({ kind: 'bot' as const, item, changedAt: Math.max(item.lastAt ?? 0, item.lastBotAt ?? 0, completed?.[item.sessionId ?? item.id] ?? 0) })),
    ...(team?.rooms ?? []).map(item => ({ kind: 'room' as const, item, changedAt: item.lastAt ?? 0 })),
  ].filter(({ item, changedAt }) => item.hidden !== true && changedAt > seenAt(item.id)).sort((a, b) => b.changedAt - a.changedAt)
}

/**
 * Finds the newest Bot message in a conversation's latest page.
 * @param items - the host's display rows, with author kind and timestamp.
 * @returns The Bot reply's timestamp and available message preview.
 */
export function latestReplyOf(items: readonly ChatItem[]): ReplyPreview | undefined {
  let reply: ReplyPreview | undefined
  for (const item of items) {
    const at = item.time
    if ((item.kind !== 'bot' && item.kind !== 'post') || item.live === true || typeof at !== 'number' || !Number.isFinite(at) || at <= 0 || at < (reply?.at ?? 0)) continue
    const text = cleanPreview(item.text ?? item.texts?.join(' '))
    reply = { at, ...(text === undefined ? {} : { text }) }
  }
  return reply
}
