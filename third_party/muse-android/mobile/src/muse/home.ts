// Muse: what the home page lists, and the times it shows. The home page replaces the drawer: the Main
// Bots (主理人) stay on top as the desktop sidebar keeps them, then the other Bots and the groups,
// pinned first, then by their latest message.
import type { Bot, Room, TeamState } from '../connection.ts'
import { roomTitle } from '../ui/phrases.ts'

/** One row under the Main Bots. */
export type HomeEntry = { kind: 'bot'; item: Bot } | { kind: 'room'; item: Room }

/**
 * The home page's lists.
 * @param team - the computer's team, or null before it has loaded.
 * @param query - the search box's text; empty lists everything.
 * @returns the Main Bots in the computer's order, and every other shown Bot and group.
 */
export function homeLists(team: TeamState | null, query = ''): { mains: Bot[]; entries: HomeEntry[] } {
  const bots = Array.isArray(team?.bots) ? team.bots : []
  const rooms = Array.isArray(team?.rooms) ? team.rooms : []
  const needle = query.trim().toLowerCase()
  const matches = (name: string | undefined) => needle === '' || (name ?? '').toLowerCase().includes(needle)
  const mainIds = Array.isArray(team?.mainBotIds) ? team.mainBotIds : []
  const mains = mainIds
    .map(id => bots.find(bot => bot.id === id))
    .filter((bot): bot is Bot => bot !== undefined && bot.hidden !== true && matches(bot.name))
  const mainSet = new Set(mainIds)
  const entries: HomeEntry[] = [
    ...bots.filter(bot => !mainSet.has(bot.id) && bot.hidden !== true && matches(bot.name)).map(bot => ({ kind: 'bot' as const, item: bot })),
    ...rooms.filter(room => room.hidden !== true && (matches(room.name) || matches(roomTitle(room)))).map(room => ({ kind: 'room' as const, item: room })),
  ]
  entries.sort((a, b) => Number(Boolean(b.item.pinned)) - Number(Boolean(a.item.pinned))
    || (b.item.lastAt ?? b.item.createdAt ?? 0) - (a.item.lastAt ?? a.item.createdAt ?? 0))
  return { mains, entries }
}

const pad = (value: number) => String(value).padStart(2, '0')

/**
 * The time beside a row: the hour today, 昨天 for yesterday, the date before that, as chat lists show it.
 * @param at - when the latest message came, in ms; undefined or 0 shows nothing.
 * @param now - the current time, in ms.
 * @param yesterday - the word for yesterday in the app's language.
 */
export function rowTime(at: number | undefined, now: number, yesterday: string): string {
  if (at === undefined || !Number.isFinite(at) || at <= 0) return ''
  const day = new Date(at)
  const today = new Date(now)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (at >= startOfToday) return `${pad(day.getHours())}:${pad(day.getMinutes())}`
  if (at >= startOfToday - 86_400_000) return yesterday
  return day.getFullYear() === today.getFullYear() ? `${day.getMonth() + 1}/${day.getDate()}` : `${day.getFullYear()}/${day.getMonth() + 1}/${day.getDate()}`
}

/**
 * How long something has waited, the way the desktop's Inbox writes it (ds-bot client text.js elapsedLabel).
 * @param ms - the time waited, in ms.
 */
export function elapsedText(ms: number): string {
  const total = Math.max(1, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  return `${hours > 0 ? `${hours}h ` : ''}${total >= 60 ? `${Math.floor(total / 60) % 60}m ` : ''}${total % 60}s`
}
