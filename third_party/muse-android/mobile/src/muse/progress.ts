// Muse: the progress page. 「我的」 is what this computer's Bots are doing: their background tasks and the
// work each is on in its own chat. 「组里」 is the web console's task table (/console/api/tasks), by person,
// named only as the console names them for this account. Neither source counts episodes or time left for
// running work, so the page shows only what they say.
import type { Bot, BotTask, TeamState } from '../connection.ts'
import type { ChatTarget } from '../screens/TeamList.tsx'
import { workPhrase } from '../ui/phrases.ts'

/** How one piece of this computer's work stands. */
export type MineState = 'waiting' | 'failed' | 'running'

/** One row of 「我的」. */
export interface MineRow {
  key: string
  bot: Bot
  title: string
  state: MineState
  /** When it started, for a running row's elapsed time. */
  since?: number
  /** The task's own words: what it waits on, or why it failed. */
  line?: string
  target: ChatTarget
}

const ORDER: Record<MineState, number> = { waiting: 0, failed: 1, running: 2 }

const startOfDay = (now: number) => {
  const day = new Date(now)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
}

const targetOf = (bot: Bot, task?: BotTask): ChatTarget => (task?.roomId ? { kind: 'room', id: task.roomId } : { kind: 'bot', id: bot.id })

/**
 * The rows of 「我的」 and how many tasks finished today.
 * @param team - the computer's team, or null before it has loaded.
 * @param now - the current time, in ms.
 * @returns what waits on the user first, then what failed today, then what runs, newest first in each.
 */
export function mineOf(team: TeamState | null, now: number): { rows: MineRow[]; doneToday: number } {
  const today = startOfDay(now)
  const rows: MineRow[] = []
  let doneToday = 0
  for (const bot of Array.isArray(team?.bots) ? team.bots : []) {
    if (bot.hidden === true) continue
    let running = false
    for (const task of Array.isArray(bot.tasks) ? bot.tasks : []) {
      const ended = task.endedAt ?? task.updatedAt ?? 0
      const base = { key: `${bot.id}:${task.id}`, bot, title: task.title, target: targetOf(bot, task) }
      if (task.status === 'waiting_approval') rows.push({ ...base, state: 'waiting', ...(task.summary ? { line: task.summary } : {}) })
      else if (task.status === 'running' || task.status === 'waiting_work') {
        running = true
        rows.push({ ...base, state: 'running', ...(task.startedAt ? { since: task.startedAt } : {}) })
      } else if (task.status === 'failed' && ended >= today) {
        const why = task.error ?? task.summary
        rows.push({ ...base, state: 'failed', ...(why ? { line: why } : {}) })
      } else if (task.status === 'completed' && ended >= today) doneToday += 1
    }
    // A Bot at work in its own chat, with no background task of its own running.
    const work = team?.work?.bots?.[bot.id]
    if (!running && work !== undefined) rows.push({ key: `${bot.id}:chat`, bot, title: workPhrase(work), state: 'running', target: work.roomId ? { kind: 'room', id: work.roomId } : { kind: 'bot', id: bot.id } })
  }
  rows.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (b.since ?? 0) - (a.since ?? 0))
  return { rows, doneToday }
}

/** A row of the console's task table, as `/console/api/tasks` answers it. */
export interface ConsoleTask {
  id: number
  title: string
  editor?: string | null
  gens?: string[] | null
  asset?: string | null
  due?: string | null
  delivered?: unknown
  stage?: { name: string; done?: number; total?: number }
}

/** One drama in a person's group. */
export interface CrewTask { id: number; title: string; stage: string; done?: number; total?: number; due?: string; overdue: boolean }

/** One person of 「组里」 and the dramas they are on. */
export interface CrewPerson { id: string; name: string; me: boolean; tasks: CrewTask[] }

/**
 * 「组里」: the dramas not yet delivered, under each person on them whom the console names for this account.
 * @param answer - the console's `tasks` answer; `names` holds the people this account may see.
 * @param me - this account, from the console's `muse/abilities` answer.
 * @param today - today's date as YYYY-MM-DD, for what is overdue.
 * @returns this account first, then the others by name; each person's overdue dramas first, then by due date.
 */
export function crewOf(answer: { rows?: ConsoleTask[]; names?: Record<string, string> }, me: { id: string; name: string } | undefined, today: string): CrewPerson[] {
  const names: Record<string, string> = { ...(answer.names ?? {}), ...(me ? { [me.id]: me.name } : {}) }
  const people = new Map<string, CrewPerson>()
  for (const row of Array.isArray(answer.rows) ? answer.rows : []) {
    if (row.delivered) continue
    const due = typeof row.due === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(row.due) ? row.due : undefined
    const task: CrewTask = {
      id: row.id, title: row.title, stage: row.stage?.name ?? '',
      ...(typeof row.stage?.total === 'number' && row.stage.total > 0 ? { done: row.stage.done ?? 0, total: row.stage.total } : {}),
      ...(due ? { due } : {}), overdue: due !== undefined && due < today,
    }
    for (const id of new Set([row.editor, ...(row.gens ?? []), row.asset])) {
      if (typeof id !== 'string' || id === '' || names[id] === undefined) continue
      const person = people.get(id) ?? { id, name: names[id], me: id === me?.id, tasks: [] }
      person.tasks.push(task)
      people.set(id, person)
    }
  }
  const list = [...people.values()]
  for (const person of list) person.tasks.sort((a, b) => Number(b.overdue) - Number(a.overdue) || (a.due ?? '9999').localeCompare(b.due ?? '9999'))
  return list.sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name, 'zh-CN'))
}

/**
 * How long something has run, in minutes or hours and minutes.
 * @param ms - the time it has run, in ms.
 * @param minutes - the words for minutes, e.g. `{count} 分钟`.
 * @param hours - the words for hours and minutes, e.g. `{hours} 小时 {minutes} 分钟`.
 */
export function durationText(ms: number, minutes: (count: number) => string, hours: (h: number, m: number) => string): string {
  const total = Math.max(1, Math.round(ms / 60_000))
  return total < 60 ? minutes(total) : hours(Math.floor(total / 60), total % 60)
}
