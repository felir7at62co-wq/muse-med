// Scheduled tasks. DSH's schedule service stores each task with the Session it belongs
// to and, when it is due, sends its prompt to that Session as a new message. This
// module lists the team's tasks for Settings, creates and removes them there, and moves
// a Bot's tasks along when its chat goes on in a fresh part, so the Bot keeps seeing
// them. A group chat's task lives on the group's own Session, so the reminder reaches
// the group like a message from the user (see reminderText). DSH 0.2.0 mounts the service only with its Automation tasks bundle on, so
// the service is optional and every endpoint reports whether it is there.

import { threadCurrentOfPart, threadOfPart } from './threads.js'
import { whoAsked } from './company.js'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { localTime } from './text.js'
import { output } from './tools.js'

const MAX_TITLE = 120
// A time input reports HH:mm, or HH:mm:ss when the browser's picker shows seconds.
const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/
const withSeconds = time => (time.length === 5 ? `${time}:00` : time)

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })
const refused = message => Object.assign(new Error(message), { code: 'bot/refused' })

const SCHEDULE_PLUGIN_MODULE = '@deepseek-ai/dsh-schedule'
const SCHEDULE_PATCH_ID = 'schedule'
const SCHEDULE_BUNDLE_RE = /^@deepseek-ai\/dsh-(?:experimental-)?(?:automation|schedule)(?:-bundle)?$/i
const ENABLE_ATTACH_WAIT_MS = 3_000

// What a group sees of a due reminder: DSH frames it for one Session's model
// ("[SCHEDULE REMINDER]" with JSON fields); the group gets each prompt as one line.
export function reminderText(text) {
  const prompts = []
  const one = /^reminder_prompt_json: (.*)$/m.exec(text)
  const batch = /^reminders_json: (.*)$/m.exec(text)
  try {
    if (one) prompts.push(JSON.parse(one[1]))
    if (batch) for (const entry of JSON.parse(batch[1])) prompts.push(entry.reminder_prompt)
  } catch {
    // A framing this module cannot read goes to the group as it came.
    return text
  }
  const lines = prompts.filter(prompt => typeof prompt === 'string' && prompt.trim() !== '')
  return lines.length === 0 ? text : lines.map(prompt => `[Scheduled task] ${prompt}`).join('\n')
}

// The create request that gives a stored record its timing again, for a move.
function requestOf(record) {
  const base = { title: record.title, prompt: record.prompt }
  if (record.kind === 'after' || record.kind === 'at') return { ...base, at: record.scheduledAt }
  if (record.kind === 'every') return { ...base, every_seconds: record.everySeconds }
  if (record.kind === 'daily') return { ...base, daily: { time: record.time, time_zone: record.timeZone } }
  if (record.kind === 'weekly') return { ...base, weekly: { time: record.time, time_zone: record.timeZone, weekdays: record.weekdays } }
  if (record.kind === 'cron') return { ...base, cron: { expression: record.expression, time_zone: record.timeZone } }
  return null
}

// DSH 0.2.2 keeps tasks Host-wide, each with a delivery target, and changes them through
// edit(); DSH 0.2.1 keeps them by Session. Both are served.
const hostWide = service => typeof service.edit === 'function'
// The existing Session a task delivers to; a task that opens new Sessions has none.
const sessionOf = entry => entry.target === undefined ? entry.sessionId : entry.target.kind === 'session' ? entry.target.sessionId : undefined
const TIMING_KINDS = { at: 'at', every_seconds: 'every', daily: 'daily', weekly: 'weekly' }
const OWN_TASK_TOOLS = ['schedule_edit', 'schedule_view']
// DSH 0.2.2's list page: 100 by default, at most 500.
const LIST_PAGE = 100
const LIST_READ_LIMIT = 500
// Who made a task, as the console tools read it (company.js `whoAsked`): `owner` only for a task the person made
// themselves in Muse — typed in their own chat, in the Settings form, or made by the turn of a task they made. Any other
// maker is recorded as `whoAsked` names it, so what that task's turn would change unasked waits for the card instead.
const makerOf = who => (who === 'owner' || who === 'own-schedule' ? 'owner' : who)
// Arguments of an edit that only pauses or resumes a task. Any other change hands the task to whoever made it, unless that
// is the person: touching someone else's task does not make it their own, so their edit keeps the maker as it was.
const PAUSING = new Set(['id', 'action', 'active', 'expectedUpdatedAt'])
const STAMPED_TOOLS = new Set(['schedule_create', 'schedule_edit'])
const OTHER_TASK_REFUSAL = 'This task belongs to another chat. A Bot reads and changes only the tasks of its own chat.'
const sameOwner = (a, b) => a !== undefined && b !== undefined && a.botId === b.botId && a.roomId === b.roomId
// How often a stored task fires, in words a note to the model can carry.
const everyText = (seconds) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'repeating'
  if (seconds % 86400 === 0) return `every ${seconds / 86400} d`
  if (seconds % 3600 === 0) return `every ${seconds / 3600} h`
  if (seconds % 60 === 0) return `every ${seconds / 60} min`
  return `every ${seconds} s`
}
const cadenceOf = (entry) => {
  if (entry.kind === 'every') return everyText(entry.everySeconds)
  if (entry.kind === 'daily') return `daily at ${entry.time}`
  if (entry.kind === 'weekly') return `weekly at ${entry.time}`
  if (entry.kind === 'cron') return `cron ${entry.expression}`
  if (entry.kind === 'at' || entry.kind === 'after') return `once at ${entry.scheduledAt}`
  return String(entry.kind ?? 'unknown')
}
// Other tasks listed in a note about the tasks of one Session; the rest are counted.
const SIBLINGS_SHOWN = 8
const timingOf = (selector) => {
  const [key] = Object.keys(selector)
  return { kind: TIMING_KINDS[key], [key]: selector[key] }
}

// The settings form's timing as a create request selector.
function selectorOf(when) {
  const zone = typeof when?.timeZone === 'string' && when.timeZone !== '' ? when.timeZone : 'UTC'
  switch (when?.kind) {
    case 'at': {
      const at = new Date(String(when.at ?? ''))
      if (Number.isNaN(at.getTime())) throw invalid('Pick a date and time')
      if (at.getTime() <= Date.now()) throw invalid('Pick a time in the future')
      return { at: at.toISOString() }
    }
    case 'daily':
      if (!TIME.test(String(when.time))) throw invalid('Pick a time of day')
      return { daily: { time: withSeconds(when.time), time_zone: zone } }
    case 'weekly': {
      if (!TIME.test(String(when.time))) throw invalid('Pick a time of day')
      const weekdays = [...new Set((Array.isArray(when.weekdays) ? when.weekdays : []).map(Number))].filter(day => Number.isInteger(day) && day >= 1 && day <= 7).sort()
      if (weekdays.length === 0) throw invalid('Pick at least one day')
      return { weekly: { time: withSeconds(when.time), time_zone: zone, weekdays } }
    }
    case 'every': {
      const minutes = Number(when.minutes)
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60) throw invalid('Repeat every 1 minute to 7 days')
      return { every_seconds: minutes * 60 }
    }
    default:
      throw invalid('Pick when it runs')
  }
}

export function install(rt) {
  const { ctx, state } = rt
  const SCHEDULE_ATTACH_GRACE_MS = rt.config?.scheduleAttachWaitMs ?? 10_000
  let service = null
  let disposed = false
  let restartRequired = false
  let enableInFlight = null
  let scheduleDeadline = typeof ctx.inject === 'function' ? Date.now() + SCHEDULE_ATTACH_GRACE_MS : 0
  let scheduleGraceTimer
  const attachWaiters = new Set()

  const settleAttachWaiters = (attached) => {
    for (const resolve of [...attachWaiters]) resolve(attached)
    attachWaiters.clear()
  }
  const waitForAttach = (ms = ENABLE_ATTACH_WAIT_MS) => {
    if (service !== null) return Promise.resolve(true)
    if (disposed) return Promise.resolve(false)
    return new Promise((resolve) => {
      const done = (attached) => {
        clearTimeout(timer)
        attachWaiters.delete(done)
        resolve(attached)
      }
      const timer = setTimeout(() => done(service !== null), ms)
      timer.unref?.()
      attachWaiters.add(done)
    })
  }

  const clearGraceTimer = () => {
    if (scheduleGraceTimer === undefined) return
    clearTimeout(scheduleGraceTimer)
    scheduleGraceTimer = undefined
  }

  // DSH injects its schedule service after the plugin starts; while inside the attach
  // grace window, parts wait before archiving so unmoved reminders are not destroyed.
  const schedulesPending = () => !disposed && service === null && Date.now() < scheduleDeadline

  const armGraceRetry = () => {
    if (scheduleGraceTimer !== undefined || !schedulesPending()) return
    const wait = Math.max(1, scheduleDeadline - Date.now())
    scheduleGraceTimer = setTimeout(() => {
      scheduleGraceTimer = undefined
      if (disposed) return
      void rt.retireParts?.()
      void rt.retireTasks?.()
      void rt.heldBack?.()?.catch?.(error => rt.warn('ds-bot: handing on input kept in earlier parts failed: %s', error))
    }, wait)
    scheduleGraceTimer.unref?.()
  }

  // The Bot chats with an unanswered show_view card, and the reason a reminder waits there. An open
  // ask_user card holds nothing: the question stays open in the chat while the run goes in on time.
  // A view card holds a reminder for its first `scheduleViewHoldMinutes` (default 30, the time a person is likely still
  // on it; 0 never holds); after that the round goes in with the card still open and the Bot is told about it.
  // `cardWaiting` keeps the chats a reminder was held for, so the save that closes their card rechecks at once.
  const viewHoldMs = (Number.isFinite(rt.config?.scheduleViewHoldMinutes) && rt.config.scheduleViewHoldMinutes >= 0
    ? rt.config.scheduleViewHoldMinutes : 30) * 60_000
  let cardWaiting = new Set()
  const cardWaitOf = (sessionId) => {
    const card = rt.own(rt.state.views ?? {}, sessionId)
    const holding = card !== undefined && viewHoldMs > 0 && (!Number.isFinite(card.askedAt) || Date.now() - card.askedAt < viewHoldMs)
    if (!holding) return undefined
    cardWaiting.add(sessionId)
    return 'waiting for the user to answer a view card'
  }

  const tellSkipped = (skip) => {
    if (skip.skipped !== 1) return
    const mainBotId = rt.state?.mainBotIds?.[0]
    const owner = ownerOf(skip.sessionId)
    if (mainBotId === undefined || rt.botOf(mainBotId) === undefined || (owner?.botId === mainBotId && owner.roomId === undefined)) return
    const where = owner === undefined ? `Session ${skip.sessionId}` : ownerText(owner)
    const minutes = Math.round((Date.now() - Date.parse(skip.heldSince)) / 60_000)
    const text = `Scheduled task "${skip.title}" (${skip.id}) in ${where} has been held for ${minutes} min (${skip.reason}), so its round at ${localTime(Date.parse(skip.occurrenceAt))} was skipped, and further rounds are skipped until that is answered. Answer or close the open card there, or ask the user to resume the task (pause, then resume), which lets its next round run anyway. Tell the user if it matters.`
    void rt.deliver({ toId: mainBotId, role: 'notice', note: 'Scheduled task held', text })
      .catch(error => rt.warn('ds-bot: the held-task notice did not reach the Main Bot: %s', error?.message ?? error))
  }

  // Feedback 30ff5f5c: a patrol task ran dozens of empty rounds, a dozen of them at night. A round of a scheduled
  // task whose turn only read (tools named read…, list…, search…, view… and the like) and answered in a line is quiet.
  // After `scheduleQuietRemindRounds` quiet rounds in a row (default 3) the Bot the task belongs to hears of it and
  // decides: keep it, keep it to working hours, mark it a monitoring task, or pause it. After
  // `scheduleQuietPauseRounds` (default 24) a task not marked as monitoring is paused, the Main Bot hears of it, and
  // the lists say why; resuming stays with the user. 0 turns either step off.
  const roundsOf = (key, fallback) => (Number.isInteger(rt.config?.[key]) && rt.config[key] >= 0 ? rt.config[key] : fallback)
  const remindAt = roundsOf('scheduleQuietRemindRounds', 3)
  const pauseAt = roundsOf('scheduleQuietPauseRounds', 24)
  const QUIET_TEXT = 200
  const READ_ONLY = /^(read|list|get|search|view|glob|grep|ls|find|web_|skill|schedule_list|schedule_view|company_status|drama_progress)/
  const pendingRounds = new Map()
  ctx.on('session/event', (session, event) => {
    if (remindAt === 0 && pauseAt === 0) return
    const id = session?.id
    if (event.type === 'user/message') {
      const kind = event.data?.source?.kind
      if (kind === 'schedule' && known(ownerOf(id))) pendingRounds.set(id, { messageId: event.data.id, quiet: true, text: 0 })
      // Anyone else writing into the round makes it a conversation, not an empty round.
      else if (pendingRounds.has(id)) pendingRounds.get(id).quiet = false
      return
    }
    const round = pendingRounds.get(id)
    if (round === undefined) return
    if (event.type === 'assistant/message') {
      for (const block of event.data?.message?.content ?? []) {
        if (block?.type === 'tool-call' && !READ_ONLY.test(String(block.name ?? ''))) round.quiet = false
        if (block?.type === 'text') round.text += String(block.text ?? '').trim().length
      }
      return
    }
    if (event.type === 'tool/result' && event.data?.message?.isError === true) round.quiet = false
    if (event.type === 'turn/end') {
      pendingRounds.delete(id)
      void settleRound(id, round.messageId, event.data?.reason?.kind === 'completed' && round.quiet && round.text <= QUIET_TEXT)
        .catch(error => rt.warn('ds-bot: a quiet scheduled round was not counted: %s', error?.message ?? error))
    }
  })
  async function settleRound(sessionId, messageId, quiet) {
    if (service === null || !hostWide(service)) return
    const tasks = (await service.catalog()).filter(task => task.status === 'active' && task.lastDelivery?.messageId === messageId)
    if (tasks.length === 0) return
    const counts = rt.state.scheduleQuiet ??= {}
    for (const task of tasks) {
      if (!quiet) { delete counts[task.id]; continue }
      const rounds = (counts[task.id] ?? 0) + 1
      counts[task.id] = rounds
      if (rounds === remindAt) tellQuiet(task, sessionId, rounds)
      if (pauseAt === 0 || rounds < pauseAt || rt.state.scheduleMonitor?.[task.id] === true) continue
      const result = await service.edit({ id: task.id, action: 'update', patch: { active: false } })
      if (result?.code === 'schedule_conflict' || result?.code === 'schedule_not_found') continue
      ;(rt.state.scheduleAutoPaused ??= {})[task.id] = { at: Date.now(), rounds }
      delete counts[task.id]
      tellQuietPaused(task, sessionId, rounds)
    }
    await rt.save()
  }
  const keepToHours = 'an rrule like FREQ=DAILY;BYHOUR=9,10,11,12,13,14,15,16,17,18,19,20,21,22;BYMINUTE=0,30 keeps it to 09:00–23:00'
  const notify = (toId, note, text) => void rt.deliver({ toId, role: 'notice', note, text })
    .catch(error => rt.warn('ds-bot: a scheduled-task notice did not reach %s: %s', toId, error?.message ?? error))
  // The Bot the task belongs to decides; a group's task goes to the Main Bot.
  const tellQuiet = (task, sessionId, rounds) => {
    const owner = ownerOf(sessionId)
    const toId = owner?.botId ?? rt.state?.mainBotIds?.[0]
    if (toId === undefined || rt.botOf(toId) === undefined) return
    const where = owner === undefined ? `Session ${sessionId}` : ownerText(owner)
    const backstop = pauseAt > 0 ? ` After ${pauseAt} such rounds in a row it is paused for you, unless it is marked as a monitoring task.` : ''
    notify(toId, 'Scheduled task doing nothing', `Your scheduled task "${task.title}" (${task.id}) in ${where} did nothing in its last ${rounds} rounds (it only read and answered in a line). Decide what it should be: keep it as it is; keep it to working hours with schedule_edit (${keepToHours}); call schedule_monitor with monitor: true if it is a watch that is meant to be quiet; or pause it with schedule_edit.${backstop}`)
  }
  const tellQuietPaused = (task, sessionId, rounds) => {
    const mainBotId = rt.state?.mainBotIds?.[0]
    if (mainBotId === undefined || rt.botOf(mainBotId) === undefined) return
    const owner = ownerOf(sessionId)
    const where = owner === undefined ? `Session ${sessionId}` : ownerText(owner)
    notify(mainBotId, 'Scheduled task paused', `Scheduled task "${task.title}" (${task.id}) in ${where} did nothing in its last ${rounds} rounds, so it is paused. Tell the user; they can resume it. If it should run only while there is work, ask its Bot to change the prompt or its times (${keepToHours}).`)
  }
  // Why a paused task was paused, while it stays paused.
  const autoPausedOf = entry => (entry.status === 'paused' ? rt.state.scheduleAutoPaused?.[entry.id] : undefined)

  // P-C22: a step admission listener turned away every round of a scheduled task for days, and DSH dropped each
  // reminder with its blocked turn, so nothing showed it. A round is blocked when the turn that took up its reminder
  // ends blocked before a user/message carried the reminder in. After `scheduleBlockedWarnRounds` blocked rounds in a
  // row (default 3) the host warns once and list_team_schedules marks the task until one of its rounds runs. 0 turns
  // it off.
  const blockedWarnAt = roundsOf('scheduleBlockedWarnRounds', 3)
  const queuedReminders = new Map()
  const turnReminders = new Map()
  const warnUncounted = error => rt.warn('ds-bot: a blocked scheduled round was not counted: %s', error?.message ?? error)
  ctx.on('session/event', (session, event) => {
    if (blockedWarnAt === 0) return
    const id = session?.id
    if (event.type === 'agent/inbox/spliced') {
      const reminder = (event.data?.inserted ?? []).findLast(message => message?.source?.kind === 'schedule')
      if (reminder !== undefined && known(ownerOf(id))) queuedReminders.set(id, reminder.id)
    } else if (event.type === 'turn/start') {
      if (!queuedReminders.has(id)) return
      turnReminders.set(id, queuedReminders.get(id))
      queuedReminders.delete(id)
    } else if (event.type === 'user/message' && event.data?.source?.kind === 'schedule') {
      queuedReminders.delete(id)
      turnReminders.delete(id)
      void settleBlocked(event.data.id, false).catch(warnUncounted)
    } else if (event.type === 'turn/end') {
      const messageId = turnReminders.get(id)
      turnReminders.delete(id)
      if (messageId !== undefined && event.data?.reason?.kind === 'blocked') void settleBlocked(messageId, true, id).catch(warnUncounted)
    }
  })
  async function settleBlocked(messageId, blocked, sessionId) {
    if (service === null || !hostWide(service)) return
    if (!blocked && Object.keys(rt.state.scheduleBlocked ?? {}).length === 0) return
    const tasks = (await service.catalog()).filter(task => task.status === 'active' && task.lastDelivery?.messageId === messageId)
    if (tasks.length === 0) return
    const marks = rt.state.scheduleBlocked ??= {}
    for (const task of tasks) {
      if (!blocked) { delete marks[task.id]; continue }
      const mark = marks[task.id] ??= { rounds: 0, since: Date.now() }
      mark.rounds += 1
      mark.at = Date.now()
      if (mark.rounds !== blockedWarnAt) continue
      const owner = ownerOf(sessionId)
      rt.warn('ds-bot: scheduled task %s in %s (session %s) was turned away before its first step in %s rounds in a row; each reminder was dropped with its turn',
        task.id, owner === undefined ? 'an unknown chat' : ownerText(owner), sessionId, mark.rounds)
    }
    await rt.save()
  }
  // A task's run of blocked rounds once it reaches the warning line, while the task stays active.
  const blockedOf = (entry) => {
    const mark = entry.status === 'active' && blockedWarnAt > 0 ? rt.state.scheduleBlocked?.[entry.id] : undefined
    return mark !== undefined && mark.rounds >= blockedWarnAt ? mark : undefined
  }

  const attach = (sub) => {
    if (disposed) return
    const own = sub.schedule
    service = own
    restartRequired = false
    clearGraceTimer()
    settleAttachWaiters(true)
    sub.effect(() => () => {
      if (service === own) {
        service = null
        if (!disposed) scheduleDeadline = Date.now() + SCHEDULE_ATTACH_GRACE_MS
      }
    }, 'ds-bot: schedule service')
    // A Bot's chat that waits for the user to answer a view card takes no timed reminder: the reminder would run
    // past the decision. It waits, keeps its occurrence, and goes out once the card is answered, dismissed or
    // withdrawn. A question card does not hold it (feedback: a scheduled task hung on an unanswered card).
    if (typeof own.holdDelivery === 'function') {
      // Feedback 2bed4a6f: a stale view card held a 30-minute check for 5.6 hours unseen. Once the hold outlasts the
      // schedule's skip wait, DSH skips each further round; the first skip of a hold reaches the Main Bot, unless the
      // held chat is the Main Bot's own, where a notice would start the turn the card is waiting in.
      sub.effect(() => own.holdDelivery(sessionId => cardWaitOf(sessionId), { onSkipped: skip => tellSkipped(skip) }), 'ds-bot: schedule hold for open cards')
      sub.effect(() => rt.onSaved(() => {
        const before = cardWaiting
        cardWaiting = new Set()
        const now = new Set([...before].filter(sessionId => cardWaitOf(sessionId) !== undefined))
        if ([...before].some(sessionId => !now.has(sessionId))) own.recheckHeld()
      }), 'ds-bot: schedule recheck when a card closes')
    }
    void rt.retireParts?.()
    void rt.retireTasks?.()
    void rt.heldBack?.()?.catch?.(error => rt.warn('ds-bot: handing on input kept in earlier parts failed: %s', error))
  }
  if (typeof ctx.inject === 'function') {
    ctx.effect(() => () => {
      disposed = true
      clearGraceTimer()
      settleAttachWaiters(false)
    }, 'ds-bot: schedule attach grace')
    ctx.inject(['schedule'], attach)
  } else if (ctx.get?.('schedule') !== undefined) attach({ schedule: ctx.get('schedule'), effect: (execute, label) => ctx.effect(execute, label) })

  // Only read pluginManager via ctx.get(...): real Cordis throws when accessing an
  // uninjected service property directly on ctx.
  const pluginManagerOf = () => ctx.get?.('pluginManager')
  const diagnosticOf = (entry) => {
    const raw = entry?.diagnostic ?? entry?.error?.diagnostic ?? (typeof entry?.error === 'string' ? entry.error : undefined)
    return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
  }
  async function findScheduleTarget(pm) {
    if (pm === undefined) return null
    if (typeof pm.listPlugins === 'function') {
      const plugins = await Promise.resolve(pm.listPlugins()).catch(() => [])
      const row = Array.isArray(plugins)
        ? plugins.find(entry => entry?.moduleName === SCHEDULE_PLUGIN_MODULE || entry?.patchId === SCHEDULE_PATCH_ID)
        : undefined
      if (row !== undefined) return { kind: 'plugin', row }
    }
    if (typeof pm.listBundles === 'function') {
      const bundles = await Promise.resolve(pm.listBundles()).catch(() => [])
      const bundle = Array.isArray(bundles)
        ? bundles.find(entry => typeof entry?.name === 'string' && SCHEDULE_BUNDLE_RE.test(entry.name))
        : undefined
      if (bundle !== undefined) return { kind: 'bundle', bundle }
    }
    return null
  }

  // The Bot (and group chat) a task's Session speaks for, the group chat for a group's
  // own Session, or nothing for a Session outside the team.
  const ownerOf = (sessionId) => {
    const chat = rt.chatOwners.get(sessionId)
    if (chat !== undefined) return { botId: chat }
    const room = rt.roomOf(sessionId)
    if (room !== undefined) return { roomId: room.id }
    return rt.groupOwners.get(sessionId) ?? rt.pastOwners.get(sessionId)
  }
  // The part that now carries the thread a task's Session belongs to: a Bot's chat and an
  // older chat still open beside it each go on in their own thread. A group member's own
  // part has none here.
  const currentSessionOf = (owner, sessionId) => {
    if (owner === undefined || (owner.botId !== undefined && owner.roomId !== undefined)) return undefined
    if (owner.botId !== undefined) {
      const bot = rt.botOf(owner.botId)
      if (bot === undefined) return undefined
      // A background task's Session holds no schedules: the hand-off moves them to the
      // foreground chat, and a task may not make one. One found there was left by a move
      // that failed, so it goes back to the foreground chat.
      if (threadOfPart(bot, sessionId)?.thread === 'task') return rt.chatOf(owner.botId)
      return threadCurrentOfPart(bot, sessionId)
    }
    const room = rt.roomOf(owner.roomId)
    return room === undefined ? undefined : rt.sessionOfRoom(room)
  }
  const known = owner => owner !== undefined && (owner.botId === undefined ? rt.roomOf(owner.roomId) !== undefined : rt.botOf(owner.botId) !== undefined)

  // The maker of each task, by id, saved with the team so it outlives a restart. A save that fails leaves the record in
  // memory only; after a restart the task then has none and asks the card, which is the safe side.
  async function stamp(id, maker) {
    if (typeof id !== 'string' || id === '' || id === '__proto__') return
    const makers = rt.state.scheduleMakers
    if (maker === undefined ? !Object.hasOwn(makers, id) : rt.own(makers, id) === maker) return
    if (maker === undefined) delete makers[id]
    else makers[id] = maker
    try {
      await rt.save()
    } catch (error) {
      rt.warn('ds-bot: who made task %s is not saved: %s', id, error?.message ?? error)
    }
  }

  // A Host-wide task delivering to this team Session, or nothing.
  const teamTask = async (id, sessionId) => {
    if (ownerOf(sessionId) === undefined) return undefined
    const entry = (await service.catalog()).find(task => task.id === id)
    return entry === undefined || sessionOf(entry) !== sessionId ? undefined : entry
  }

  async function schedulesView({ remote = false } = {}) {
    if (service === null) {
      if (restartRequired) return { available: false, tasks: [], restartRequired: true }
      const pm = pluginManagerOf()
      const target = await findScheduleTarget(pm)
      let canEnable = false
      let reason
      let error
      let pending = false
      if (target?.kind === 'plugin') {
        const { row } = target
        const entryId = row.entryId ?? row.id
        if (row.enabled === false) {
          reason = 'disabled'
          canEnable = !remote && row.readOnlyReason === undefined && typeof entryId === 'string' && entryId !== '' && typeof pm.setPluginEnabled === 'function'
        } else if (row.fiberPhase === 'failed' || row.status === 'error' || diagnosticOf(row) !== undefined) {
          reason = 'error'
          if (!remote) error = diagnosticOf(row)
        } else if (schedulesPending() || row.fiberPhase === 'pending' || row.fiberPhase === 'loading' || row.fiberPhase === 'unloading') {
          pending = true
        } else {
          // Enabled plugin with no live fiber past the startup/enable grace window
          // (e.g. Cordis failed to import the module before creating a fiber):
          // surface startup failure with recovery guidance instead of looping forever.
          reason = 'error'
        }
      } else if (target?.kind === 'bundle') {
        const { bundle } = target
        if (bundle.enabled === false) {
          reason = 'disabled'
          canEnable = !remote && bundle.readOnlyReason === undefined && typeof pm.setBundleEnabled === 'function'
        } else if (diagnosticOf(bundle) !== undefined) {
          reason = 'error'
          if (!remote) error = diagnosticOf(bundle)
        } else if (schedulesPending()) {
          pending = true
        }
      } else if (schedulesPending()) {
        pending = true
      }
      return {
        available: false,
        tasks: [],
        ...(canEnable ? { canEnable: true } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(pending ? { pending: true } : {}),
      }
    }
    const now = Date.now()
    const tasks = []
    for (const entry of await service.catalog()) {
      const sessionId = sessionOf(entry)
      const owner = sessionId === undefined ? undefined : ownerOf(sessionId)
      if (!known(owner)) continue
      // The state DSH derives for its own view: a task past its next firing reads
      // overdue; a paused one stays paused; any other is finished. catalog() carries
      // the status but not this state, so it is derived the same way here.
      const state = entry.status === 'active' ? (now >= Date.parse(entry.scheduledAt) ? 'overdue' : 'scheduled')
        : entry.status === 'paused' ? 'paused' : 'finished'
      const autoPaused = autoPausedOf(entry)
      tasks.push({ ...entry, sessionId, ...owner, state, ...(autoPaused ? { autoPaused } : {}), ...(rt.state.scheduleMonitor?.[entry.id] === true ? { monitor: true } : {}) })
    }
    return { available: true, canSetActive: hostWide(service), tasks }
  }

  // A task DSH no longer holds needs no maker. Only DSH 0.2.2's catalog lists every task, ended ones included.
  async function forgetGoneMakers() {
    if (service === null || !hostWide(service)) return
    const held = new Set((await service.catalog()).map(entry => entry.id))
    const gone = Object.keys(rt.state.scheduleMakers).filter(id => !held.has(id))
    if (gone.length === 0) return
    for (const id of gone) delete rt.state.scheduleMakers[id]
    await rt.save().catch(error => rt.warn('ds-bot: forgotten task makers are not saved: %s', error?.message ?? error))
  }

  const endpoints = {
    async schedules(_body, meta) {
      await forgetGoneMakers()
      return schedulesView(meta)
    },
    async 'schedule-enable'() {
      const readOnly = rt.readOnly?.()
      if (readOnly !== undefined) throw Object.assign(new Error(readOnly), { code: 'bot/read-only' })
      if (service !== null || restartRequired) return schedulesView()
      if (enableInFlight !== null) return enableInFlight
      enableInFlight = (async () => {
        const pm = pluginManagerOf()
        if (pm === undefined) throw refused('Scheduled tasks cannot be turned on from here.')
        const target = await findScheduleTarget(pm)
        if (target === null) throw refused('Scheduled tasks are not available in this installation.')
        let outcome
        if (target.kind === 'plugin') {
          const { row } = target
          const entryId = row.entryId ?? row.id
          if (row.readOnlyReason !== undefined) throw refused('Scheduled tasks cannot be changed here.')
          if (typeof entryId !== 'string' || entryId === '' || typeof pm.setPluginEnabled !== 'function') {
            throw refused('Scheduled tasks cannot be turned on from here.')
          }
          outcome = await pm.setPluginEnabled(entryId, true)
        } else {
          const { bundle } = target
          if (bundle.readOnlyReason !== undefined) throw refused('Scheduled tasks cannot be changed here.')
          if (typeof pm.setBundleEnabled !== 'function') {
            throw refused('Scheduled tasks cannot be turned on from here.')
          }
          outcome = await pm.setBundleEnabled(bundle.name, true)
        }
        if (outcome?.application === 'overridden' || outcome?.outcome === 'overridden') {
          throw refused('Scheduled tasks are locked by your configuration.')
        }
        if (outcome?.error !== undefined || outcome?.application === 'failed' || outcome?.application === 'cancelled') {
          const diagnostic = typeof outcome?.error?.diagnostic === 'string' ? outcome.error.diagnostic.trim() : ''
          if (diagnostic !== '') throw refused(diagnostic)
          const code = outcome?.error?.code
          if (code === 'management-required' || code === 'unaddressable') {
            throw refused('Scheduled tasks cannot be changed here.')
          }
          throw refused('Could not turn on scheduled tasks.')
        }
        if (outcome?.application === 'restart-required') {
          restartRequired = true
          return schedulesView()
        }
        scheduleDeadline = Math.max(scheduleDeadline, Date.now() + SCHEDULE_ATTACH_GRACE_MS)
        await waitForAttach()
        return schedulesView()
      })().finally(() => { enableInFlight = null })
      return enableInFlight
    },
    async 'schedule-create'(body) {
      if (service === null) throw invalid('Automation tasks are off in DSH')
      const bot = rt.botOf(body.target)
      const room = rt.roomOf(body.target)
      if (bot === undefined && room === undefined) throw invalid('No such Bot or group chat')
      const title = String(body.title ?? '').trim()
      const prompt = String(body.prompt ?? '').trim()
      if (title === '') throw invalid('Give the task a name')
      if (title.length > MAX_TITLE) throw invalid(`Keep the name under ${MAX_TITLE} characters`)
      if (prompt === '') throw invalid('Say what the Bot should do')
      const sessionId = bot ? rt.chatOf(bot.id) : rt.sessionOfRoom(room)
      const selector = selectorOf(body.when)
      // The Settings form is the person's own, in Muse: a task made there is theirs.
      const created = hostWide(service)
        ? await service.create({ title, prompt, timing: timingOf(selector), target: { kind: 'session', sessionId } })
        : await service.create(sessionId, { title, prompt, ...selector })
      await stamp(created?.id, 'owner')
      return schedulesView()
    },
    async 'schedule-delete'(body) {
      if (service === null) throw invalid('Automation tasks are off in DSH')
      if (ownerOf(body.sessionId) === undefined) throw invalid('No such task')
      if (hostWide(service)) {
        // Ids are Host-wide here, so the task must still deliver to the team Session named.
        if (await teamTask(body.id, body.sessionId) === undefined) throw invalid('No such task')
        await service.edit({ id: body.id, action: 'delete' })
      } else {
        await service.delete({ sessionId: body.sessionId, id: body.id })
      }
      await stamp(body.id, undefined)
      return schedulesView()
    },
    async 'schedule-set-active'(body) {
      if (service === null || !hostWide(service)) throw invalid('Pausing scheduled tasks is unavailable')
      if (typeof body.sessionId !== 'string' || !known(ownerOf(body.sessionId)) || typeof body.id !== 'string'
        || typeof body.active !== 'boolean' || (body.updatedAt !== null && typeof body.updatedAt !== 'string')) throw invalid('No such task')
      const entry = (await service.catalog()).find(task => task.id === body.id && sessionOf(task) === body.sessionId)
      if (entry === undefined || entry.status === 'ended') throw invalid('No such task')
      const result = await service.edit({ id: entry.id, action: 'update', patch: { active: body.active }, expectedUpdatedAt: body.updatedAt })
      if (result.code === 'schedule_conflict') throw invalid('This task changed. Refresh and try again')
      if (result.code === 'schedule_not_found') throw invalid('No such task')
      // The user's own resume clears why it was paused and starts the idle count over.
      if (body.active && (rt.state.scheduleAutoPaused?.[entry.id] !== undefined || rt.state.scheduleQuiet?.[entry.id] !== undefined)) {
        delete rt.state.scheduleAutoPaused?.[entry.id]
        delete rt.state.scheduleQuiet?.[entry.id]
        await rt.save()
      }
      return schedulesView()
    },
  }

  let scheduleMoves = Promise.resolve()
  const movesFrom = fromId => (state.legacyScheduleMoves ?? []).filter(move => move.fromId === fromId)
  const saveMoves = moves => {
    if (moves.length === 0) delete state.legacyScheduleMoves
    else state.legacyScheduleMoves = moves
    return rt.save({ required: true })
  }
  const forgetMoves = moves => saveMoves((state.legacyScheduleMoves ?? []).filter(move => !moves.includes(move)))

  async function moveLegacySchedules(schedule, fromId, toId, canStopActivity) {
    const records = await schedule.list({ sessionId: fromId })
    const active = new Set(records.map(record => record.id))
    const stale = movesFrom(fromId).filter(move => !active.has(move.id))
    if (stale.length > 0) await forgetMoves(stale)
    const toStop = []
    for (const record of records) {
      let move = movesFrom(fromId).find(move => move.id === record.id && typeof move.copyId === 'string')
      if (move === undefined) {
        const request = requestOf(record)
        if (request === null || (request.at !== undefined && Date.parse(request.at) <= Date.now())) continue
        const copy = await schedule.create(toId, request)
        // The copy is the same task, made by the same hand.
        const maker = rt.own(rt.state.scheduleMakers, record.id)
        if (maker !== undefined) await stamp(copy?.id, maker)
        move = { fromId, id: record.id, copyId: copy.id }
        const other = (state.legacyScheduleMoves ?? []).filter(item => item.fromId !== fromId || item.id !== record.id)
        await saveMoves([...other, move])
      } else {
        // The earlier destination may already have moved or forwarded its reminders.
        // Keep the exact copy and ensure its receipt made it to disk before deleting.
        await rt.save({ required: true })
      }
      try {
        await schedule.delete({ sessionId: fromId, id: record.id })
      } catch (error) {
        if (!canStopActivity) throw error
        toStop.push(move)
        rt.warn('ds-bot: earlier copy of task %s not removed: %s', record.title, error?.message ?? error)
        continue
      }
      await forgetMoves([move])
    }
    if (toStop.length > 0) return () => forgetMoves(toStop)
  }

  async function moveSchedules(fromId, toId, { stopActivity = false, resolveTarget } = {}) {
    if (fromId === toId && typeof resolveTarget !== 'function') return
    if (service === null) {
      if (schedulesPending()) {
        armGraceRetry()
        throw Object.assign(new Error('schedule service is still attaching'), { code: 'schedule/pending' })
      }
      return
    }
    const schedule = service
    // A switch must see any reminders moved into its earlier part before it archives it.
    // When `resolveTarget` is provided, re-evaluate the live destination inside the
    // serialized `scheduleMoves` chain so recovery cannot move a reminder onto a part
    // whose own migration already ran.
    const move = scheduleMoves.then(async () => {
      const targetId = typeof resolveTarget === 'function' ? resolveTarget() : toId
      if (targetId === undefined || fromId === targetId) return
      if (!hostWide(schedule)) return moveLegacySchedules(schedule, fromId, targetId, stopActivity)
      // Moving in place keeps the next firing and carries paused tasks forward too.
      for (const entry of await schedule.catalog()) {
        if (entry.status === 'ended' || sessionOf(entry) !== fromId) continue
        await schedule.edit({ id: entry.id, action: 'update', patch: { target: { kind: 'session', sessionId: targetId } } })
      }
    })
    scheduleMoves = move.catch(() => {})
    return move
  }

  // Each task records who made it, decided from the messages that asked for the call before it runs. An edit by anyone
  // but the person hands the task over before the edit, so a prompt they rewrote never runs as the person's own, even
  // for a moment; an edit that fails leaves it handed over, which only asks a card more. A deleted task forgets it.
  ctx.on('tools/execute', async function stampScheduleMaker(exec, next) {
    if (!STAMPED_TOOLS.has(exec.name)) return next()
    await rt.load()
    const maker = makerOf(whoAsked(rt, exec))
    const args = exec.arguments ?? {}
    const changes = exec.name === 'schedule_edit' && args.action !== 'delete' && Object.keys(args).some(key => !PAUSING.has(key))
    if (changes && maker !== 'owner') await stamp(args.id, maker)
    const result = await next()
    const value = result?.isError ? undefined : result?.value
    if (value === null || typeof value !== 'object' || typeof value.id !== 'string' || 'code' in value) return result
    if (exec.name === 'schedule_create') await stamp(value.id, maker)
    else if (args.action === 'delete') await stamp(value.id, undefined)
    return result
  })

  // A new task whose title a live task of the same chat already has is kept, and the result says which tasks share it
  // (feedback b355a199: the same reminder was made twice and both fired). Titles match without case or outer spaces;
  // outside a Bot's chat every Host task counts.
  ctx.on('tools/post-execute', async function warnSameTitle(exec, result, next) {
    const decision = await next()
    if (exec.name !== 'schedule_create' || decision.kind !== 'accept' || decision.content !== undefined || decision.value !== undefined
      || result.isError || service === null) return decision
    const value = result.value
    if (value === null || typeof value !== 'object' || typeof value.id !== 'string' || typeof value.title !== 'string') return decision
    await rt.load()
    const caller = exec.agent?.id
    const own = rt.isBotSession(caller) ? ownerOf(caller) : undefined
    const wanted = value.title.trim().toLocaleLowerCase()
    const same = (await service.catalog()).filter((entry) => {
      if (entry.id === value.id || entry.status === 'ended' || String(entry.title ?? '').trim().toLocaleLowerCase() !== wanted) return false
      if (own === undefined) return true
      const target = sessionOf(entry)
      return target !== undefined && sameOwner(own, ownerOf(target))
    })
    if (same.length === 0) return decision
    const listed = same.map(entry => `${entry.id} (${entry.status})`).join(', ')
    const text = `Created, but ${same.length === 1 ? 'another task' : `${same.length} other tasks`} here already ${same.length === 1 ? 'has' : 'have'} the title "${value.title}": ${listed}. If this one repeats it, delete the extra one with schedule_edit action "delete"; if both are wanted, rename one so they can be told apart.`
    return { kind: 'accept', content: [...result.content, { type: 'text', text }], ...(decision.additionalContexts ? { additionalContexts: decision.additionalContexts } : {}) }
  })

  // A task made or changed for a Session says which other live tasks deliver to that same Session, with their timing and
  // status, so a prompt that overlaps one of them is seen when it is made (feedback 86becc41: two patrol tasks with the
  // same job ran into one Session and each round had to choose between their formats). It names nothing but data:
  // tasks of other Sessions are not listed, and the note neither blocks nor deletes anything.
  ctx.on('tools/post-execute', async function noteSiblingTasks(exec, result, next) {
    const decision = await next()
    const args = exec.arguments ?? {}
    const changes = exec.name === 'schedule_edit' && args.action !== 'delete' && Object.keys(args).some(key => !PAUSING.has(key))
    if ((exec.name !== 'schedule_create' && !changes) || decision.kind !== 'accept' || result.isError || service === null) return decision
    const value = result.value
    if (value === null || typeof value !== 'object' || typeof value.id !== 'string' || 'code' in value) return decision
    const catalog = await service.catalog()
    const mine = catalog.find(entry => entry.id === value.id)
    const session = mine === undefined ? undefined : sessionOf(mine)
    if (session === undefined) return decision
    const others = catalog.filter(entry => entry.id !== value.id && entry.status !== 'ended' && sessionOf(entry) === session)
    if (others.length === 0) return decision
    const listed = others.slice(0, SIBLINGS_SHOWN).map(entry => `\"${String(entry.title ?? entry.id)}\" (${entry.id}, ${cadenceOf(entry)}, ${entry.status})`).join('; ')
    const more = others.length > SIBLINGS_SHOWN ? `; and ${others.length - SIBLINGS_SHOWN} more` : ''
    const text = `Other live tasks deliver to this same Session (${others.length}): ${listed}${more}. Two tasks that ask for the same check make the same turn run twice; if one of them overlaps this one, tell the person which to keep.`
    return { ...decision, kind: 'accept', content: [...decision.content ?? result.content, { type: 'text', text }] }
  })

  // DSH 0.2.2's task ids are Host-wide, so a Bot's schedule tools reach only the tasks
  // that deliver to its own chat, or to the same group place, in any of its parts.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    if (decision.kind !== 'allow' || !OWN_TASK_TOOLS.includes(exec.name) || service === null || !hostWide(service)) return decision
    await rt.load()
    const caller = exec.agent?.id
    if (!rt.isBotSession(caller)) return decision
    const entry = (await service.catalog()).find(task => task.id === exec.arguments?.id)
    // An unknown id gets DSH's own not-found result.
    if (entry === undefined) return decision
    const target = sessionOf(entry)
    if (target !== undefined && sameOwner(ownerOf(caller), ownerOf(target))) return decision
    return { kind: 'deny', reason: OTHER_TASK_REFUSAL }
  })
  // schedule_list pages over every Host task and cannot filter by Session, and only the
  // tool formats its items. So the tool is asked for the Host range that holds the
  // caller's page (catalog() keeps list()'s order), and the other chats' tasks in that
  // range are dropped. A page whose tasks span more than one Host page comes back
  // short; total still counts all of the caller's tasks, so the next offset goes on.
  ctx.on('tools/execute', async function listOwnSchedules(exec, next) {
    if (exec.name !== 'schedule_list' || service === null || !hostWide(service)) return next()
    await rt.load()
    const own = rt.isBotSession(exec.agent?.id) ? ownerOf(exec.agent.id) : undefined
    if (own === undefined) return next()
    const asked = exec.arguments ?? {}
    const limit = asked.limit ?? LIST_PAGE
    const offset = asked.offset ?? 0
    const mine = entry => {
      const target = sessionOf(entry)
      return target !== undefined && sameOwner(own, ownerOf(target))
    }
    // An invalid page gets DSH's own input error; a page it accepts anyway is still narrowed.
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > LIST_READ_LIMIT || !Number.isSafeInteger(offset) || offset < 0) {
      const result = await next()
      if (result.isError || !Array.isArray(result.value?.items)) return result
      const items = result.value.items.filter(mine)
      const total = (await service.catalog()).filter(entry => mine(entry) && (asked.active === undefined || (entry.status === 'active') === asked.active)).length
      return { ...result, value: { ...result.value, items, shown: items.length, total } }
    }
    const pool = (await service.catalog()).filter(entry => asked.active === undefined || (entry.status === 'active') === asked.active)
    const positions = pool.flatMap((entry, at) => (mine(entry) ? [at] : []))
    const page = positions.slice(offset, offset + limit)
    const from = page[0] ?? pool.length
    exec.arguments = { ...asked, offset: from, limit: page.length === 0 ? 1 : Math.min(LIST_READ_LIMIT, page.at(-1) - from + 1) }
    let result
    try {
      result = await next()
    } finally {
      exec.arguments = asked
    }
    if (result.isError || !Array.isArray(result.value?.items)) return result
    const items = result.value.items.filter(mine).slice(0, limit)
    return { ...result, value: { ...result.value, items, shown: items.length, total: positions.length, limit, offset } }
  })

  // A Main Bot reads every team task here, read-only: schedule_list and schedule_view show
  // a Bot its own tasks only, and edits stay with the Bot or group a task belongs to.
  const ownerText = (owner) => {
    const bot = owner.botId === undefined ? undefined : rt.botOf(owner.botId)
    const room = owner.roomId === undefined ? undefined : rt.roomOf(owner.roomId)
    if (bot !== undefined && room !== undefined) return `${bot.name} in group "${room.name}"`
    if (room !== undefined) return `group "${room.name}"`
    return bot === undefined ? 'a Bot no longer on the team' : `${bot.name}'s own chat`
  }
  const when = iso => (typeof iso === 'string' && Number.isFinite(Date.parse(iso)) ? localTime(Date.parse(iso)) : undefined)
  rt.teamTools.push(defineTool({
    name: 'list_team_schedules',
    description: 'Main Bots only, read-only: every scheduled task on the team, for any Bot or group chat, with its id, title, whose chat it runs in, its state, its next firing and its last delivery. Give bot or group to see one Bot\'s or one group\'s tasks. To change a task, ask the Bot it belongs to.',
    parameters: {
      bot: { type: 'string', description: 'Exact Bot name: only the tasks in that Bot\'s chats' },
      group: { type: 'string', description: 'Exact group chat name: only that group\'s tasks' },
      active: { type: 'boolean', description: 'true: only tasks that will still fire; false: only paused or finished ones' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      if (!rt.isMain(rt.selfOf(exec.agent?.id))) return 'Only a Main Bot can see every Bot\'s scheduled tasks. Use schedule_list for your own.'
      if (service === null) return 'Scheduled tasks are not available here.'
      const bot = args.bot ? rt.findBot(args.bot) : undefined
      if (args.bot && bot === undefined) return `No Bot named ${args.bot}.`
      const rooms = args.group ? rt.findRooms(args.group) : []
      if (args.group && rooms.length !== 1) return rooms.length === 0 ? `No group chat called "${args.group}".` : `Several group chats are called "${args.group}".`
      const now = Date.now()
      const lines = []
      for (const entry of await service.catalog()) {
        const sessionId = sessionOf(entry)
        const owner = sessionId === undefined ? undefined : ownerOf(sessionId)
        if (!known(owner)) continue
        if (bot !== undefined && owner.botId !== bot.id) continue
        if (rooms.length === 1 && owner.roomId !== rooms[0].id) continue
        if (args.active !== undefined && (entry.status === 'active') !== args.active) continue
        const held = entry.deliveryHeld
        const state = entry.status === 'active' && held !== undefined
          ? `held for ${Math.round((now - Date.parse(held.since)) / 60_000)} min (${held.reason})${held.skipped ? `, ${held.skipped} round(s) skipped` : ''}`
          : entry.status === 'active' ? (now >= Date.parse(entry.scheduledAt) ? 'overdue' : 'scheduled')
            : entry.status === 'paused' ? (autoPausedOf(entry) ? `paused automatically after ${autoPausedOf(entry).rounds} rounds that did nothing` : 'paused') : 'finished'
        const next = entry.status === 'active' ? when(entry.scheduledAt) : undefined
        const last = entry.lastDelivery === undefined ? 'never delivered' : `last delivered ${when(entry.lastDelivery.deliveredAt) ?? entry.lastDelivery.deliveredAt}${entry.executionActive ? ', still running there' : ''}`
        const monitor = rt.state.scheduleMonitor?.[entry.id] === true ? ' [monitoring]' : ''
        const blocked = blockedOf(entry)
        const turnedAway = blocked === undefined ? '' : `; its last ${blocked.rounds} rounds were turned away before the Bot's first step, so their reminders never reached it (the first at ${localTime(blocked.since)})`
        lines.push(`- ${entry.id} "${entry.title}"${monitor} — ${ownerText(owner)}, session ${sessionId}; ${state}${next ? `, next ${next}` : ''}; ${last}${turnedAway}`)
      }
      return lines.length === 0 ? 'No scheduled tasks match.' : [`Scheduled tasks (${lines.length}):`, ...lines].join('\n')
    },
  }))

  // A monitoring task is a watch that is meant to be quiet: quiet rounds still remind its Bot, but never pause it.
  rt.teamTools.push(defineTool({
    name: 'schedule_monitor',
    description: 'Mark one of your scheduled tasks as a monitoring task (monitor: true), a watch whose rounds are meant to be quiet, or clear the mark (monitor: false). A monitoring task is never paused for doing nothing; other tasks are paused after many quiet rounds in a row. A Main Bot can mark any team task.',
    parameters: {
      id: { type: 'string', required: true, description: 'Scheduled task id, from schedule_list or list_team_schedules' },
      monitor: { type: 'boolean', required: true, description: 'true marks it a monitoring task; false clears the mark' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      if (service === null) return 'Scheduled tasks are not available here.'
      const self = rt.selfOf(exec.agent?.id)
      const entry = (await service.catalog()).find(task => task.id === String(args.id ?? ''))
      const sessionId = entry === undefined ? undefined : sessionOf(entry)
      const owner = sessionId === undefined ? undefined : ownerOf(sessionId)
      if (entry === undefined || !known(owner)) return `No scheduled task ${args.id} on the team.`
      if (owner.botId !== self && !rt.isMain(self)) return 'That task belongs to another Bot or group; ask its Bot or the Main Bot.'
      const marks = rt.state.scheduleMonitor ??= {}
      if (args.monitor === true) marks[entry.id] = true
      else delete marks[entry.id]
      await rt.save()
      return args.monitor === true ? `"${entry.title}" is a monitoring task: quiet rounds will not pause it.` : `"${entry.title}" is no longer marked as monitoring.`
    },
  }))

  Object.assign(rt, { scheduleEndpoint: (endpoint, body, meta) => endpoints[endpoint](body ?? {}, meta ?? {}), moveSchedules, schedulesPending })
}
