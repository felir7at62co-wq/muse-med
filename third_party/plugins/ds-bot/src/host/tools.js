// Team tools: the roster, bot-to-bot messages, group chat settings and posts, and the
// question and view cards. Group rounds and reading chats are in groups.js.
import { randomUUID } from 'node:crypto'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { readAvatar } from './avatar.js'
import { emptyShellOf } from './empty-shell.js'
import { COLORS, EXTRA_COLORS, MESSAGE_INLINE_MAX, PROGRESS_MODES, ROOM_MODES, SOURCE_KIND, TEXT_KEPT } from './constants.js'
import { within } from './folders.js'
import { missingFileRefs } from './claims.js'
import { FILE_SEND_LIMIT } from './im/platforms/feishu.js'
import { absoluteLinks } from './links.js'
import { NAME_MAX } from './requests.js'
import { inactiveContext } from './services.js'
import { localTime, unquote } from './text.js'
import { isOpenPart, ownChatSessions, taskModelOf } from './threads.js'
import { mentionSpans } from '../shared/mentions.js'
import { plainToolSchema } from './tool-schema.js'
import { QUOTE_LINES_MAX, readQuote } from './quote.js'
import { twinsText } from './roster.js'
import { answerSender } from './turns.js'
import { checkShownView, showViewDescription, showViewParameters } from 'deep-view/core'

/** What an open view card does to the Bot's own chat, in the words of the show_view tool text. */
function viewWaitNote(holdMinutes) {
  const minutes = Number.isFinite(holdMinutes) && holdMinutes >= 0 ? holdMinutes : 30
  return `A view with options, confirm, form or submit ${minutes === 0 ? 'does not hold' : `holds, for the first ${minutes} minutes it is open,`} your scheduled rounds; after that the rounds run with the card still open, and a later answer reaches you with the time you asked. `
    + 'Waiting for an answer is no reason to stop work that does not depend on it. When nobody is watching, such as in a scheduled round, ask in text or use ask_user with then: "continue", and take back a card you no longer need with withdraw_card. '
    + 'A decision that belongs to another Bot, such as the editor, goes to that Bot with message_bot, not onto a card.'
}

export const output = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] }
// Longest message im_send passes to a chat; the platform adapters split long text further.
const IM_SEND_MAX = 4000
// Muse: what message_bot takes besides its text, and the obvious names a model puts the text under instead of `message`
// (12-07: 90 of one Bot's 227 calls, 78 of them under "message_bot", 6 under "command"). Only these string keys are read.
const MESSAGE_KEYS = new Set(['to', 'message', 'quote', 'reply_to', 'when', 'request_id', 'task_difficulty', 'task_model', 'task_card', 'task_effort', 'routing_reason'])
const MESSAGE_ALIASES = ['message_bot', 'text', 'content']
/**
 * Let a message_bot call whose text came under an obvious alias go on as if it had come in `message`, and say so in the
 * reply. DSH's schema check cannot do this: it runs before the tool, so `message` is not required in the schema.
 * @param execute - the tool's own execute.
 * @returns the execute that reads the alias.
 */
const messageFromAlias = execute => async (args, exec) => {
  if (args.message !== undefined) return execute(args, exec)
  const key = MESSAGE_ALIASES.find(name => typeof args[name] === 'string' && args[name].trim() !== '')
  if (key === undefined) return execute(args, exec)
  const result = await execute({ ...args, message: args[key] }, exec)
  return typeof result === 'string' ? `${result} (Your text was read from "${key}", not "message". Put it in "message" next time.)` : result
}
const IM_SEND_FILES_MAX = 5
export const GROUP_REF = { type: 'string', required: true, description: 'Exact group chat name from list_bots' }
const BLOCKING_QUESTION_TOOL = 'ask_user_question'
// DS Bot has its own group goals; DSH's session goal still does not survive conversation parts.
const GOAL_TOOLS = ['create_goal', 'update_goal', 'get_goal']
// Muse: every Bot may start DSH sub-agents (the user's decision; transcription Bots need
// several episodes at once). The other delegation tools start teammates, workflows or
// outside coding agents the user cannot watch or stop, so Bots hand that work to other
// Bots instead. Agent Teams' teammates are such children too (#973).
const DELEGATION_TOOLS = ['subagent_fork', 'subagent_codex', 'subagent_claude_code', 'workflow', 'ralph', 'spawn_teammate', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update']
// restrict() refuses a whole list when one name is registered in the Agent's own
// scope, so each group is masked on its own.
const HIDDEN_TOOL_GROUPS = [[BLOCKING_QUESTION_TOOL, ...GOAL_TOOLS], DELEGATION_TOOLS]
const HIDDEN_TOOLS = HIDDEN_TOOL_GROUPS.flat()
// The guidance DSH writes into the prompt for the hidden tools. Agent Teams makes
// every root Session a Team Lead and tells it to spawn teammates in `team:policy`;
// its `team:identity` context is required, so DSH puts it back after any filter.
const HIDDEN_SECTIONS = new Set([...HIDDEN_TOOLS.map(name => `tool:${name}`), 'tool:goal', 'team:policy'])
const GOAL_REFUSAL = 'Bot chats do not run /goal. To give a group a goal, use Set a goal in its + menu.'
// DSH 0.2.2's schedule tools can deliver to a new Session, which is outside the team and
// has no Bot; a Bot's tasks deliver to its own chat, which DS Bot moves on with each part.
const SCHEDULE_TARGET_TOOLS = ['schedule_create', 'schedule_edit']
const SCHEDULE_TARGET_REFUSAL = 'A Bot’s scheduled tasks run in its own chat. Use target "this_session".'
const DELEGATION_REFUSAL = 'Bots do not start forked or outside coding agents, teammates or workflows. Use subagent, or hand the work to another Bot with message_bot.'
const MODE_PARAM = {
  type: 'string',
  enum: ROOM_MODES,
  description: '"everyone": every member answers a plain message in turn, admin first. "admin" (the default): a plain message goes to the admin, who calls others with @Name. @mentions always choose who answers.',
}
const WORK_DIR_PARAM = { type: 'string', description: 'Full path of the folder to work in, where commands and file tools start. Only when the user asks for it' }
const SECTION_PARAM = { type: 'string', description: 'Sidebar section name to group Bots and group chats that work on the same project together; creates the section if it does not exist' }
const AVATAR_PARAM = {
  type: 'string',
  description: 'Profile picture: a local image path (a relative path starts in your working folder) or a data URL. PNG, JPEG, WebP, or GIF; square, 256x256 recommended, up to 120 KB. Images are not resized.',
}
const WORKING_DIRECTORY_TOOL = 'working_directory'

export function install(rt) {
  const { ctx, state } = rt

  const callerBot = (exec) => rt.botOf(rt.selfOf(exec.agent?.id))
  const callerRoom = (exec) => {
    const roomId = rt.groupOwners.get(exec.agent?.id)?.roomId
    return roomId ? { fromRoomId: roomId } : {}
  }
  // The part of its own chat the caller speaks from, so a reply comes back to that part
  // of the thread (a Bot can work in a background part while the user reads another).
  const callerPart = (exec) => {
    const sessionId = exec.agent?.id
    return sessionId === undefined || rt.groupOwners.has(sessionId) ? {} : { fromPart: sessionId }
  }

  const sectionNameOf = id => (state.sections ?? []).find(sec => sec.id === id)?.name

  const roomLine = (room, self) => {
    const members = room.members.map(rt.botOf).filter(Boolean)
      .map(bot => `${bot.name}${bot.id === room.admin ? ' (admin)' : ''}${bot.id === self ? ' (you)' : ''}`)
    const section = sectionNameOf(room.sectionId)
    const parts = [
      `members: ${members.join(', ')}`,
      section ? `section: ${section}` : '',
      room.mode === 'admin' && room.admin ? 'plain messages go to the admin first' : 'every member replies in turn',
      room.notice ? `notice: ${room.notice.split('\n')[0].slice(0, 100)}` : '',
      room.workDir ? `members work in ${room.workDir} here` : '',
      room.permission ? `members work with the ${room.permission} permissions here` : '',
      room.goal !== undefined ? `goal: "${room.goal.title}" (${room.goal.status}${room.goal.status === 'active' || room.goal.status === 'paused' ? `, stage ${Math.min(room.goal.current + 1, room.goal.stages.length)}/${room.goal.stages.length}` : ''})` : '',
    ].filter(Boolean)
    return `- "${room.name}" — ${parts.join('; ')}`
  }
  // Main Bots see every group; other Bots see the groups they are in.
  const visibleRooms = self => Object.values(state.rooms).filter(room => rt.isMain(self) || room.members.includes(self))
  const teamNames = () => Object.values(state.bots).map(bot => bot.name).join(', ')
  const groupNames = self => visibleRooms(self).map(room => `"${room.name}"`).join(', ') || 'none'
  const pickRoom = (ref, self) => {
    const matches = rt.findRooms(ref).filter(room => visibleRooms(self).includes(room))
    if (matches.length === 1) return { room: matches[0] }
    if (matches.length > 1) return { error: `Several group chats are called "${unquote(ref)}". Rename one first.` }
    return { error: `No group chat called "${unquote(ref)}" that you can see. Groups: ${groupNames(self)}.` }
  }

  // Feedback 0d21c207: list_bots showed a Bot's first 120 characters only, so a Main Bot that wanted to change one part of
  // another Bot's instructions could not read the rest and had to rewrite the whole text. With `instructions: true` and one
  // Bot named, the full text comes back (a private Bot's only to itself).
  const instructionsBlock = (args, bots, self) => {
    if (args.instructions !== true) return []
    if (!args.bot || bots.length !== 1) return ['', 'instructions: name one Bot with bot to read its full instructions.']
    const [bot] = bots
    if (bot.id !== self && (bot.private === true || !rt.isMain(self))) return ['', `instructions: only ${bot.private === true ? 'the Bot itself' : 'a Main Bot or the Bot itself'} can read ${bot.name}'s full instructions.`]
    const text = bot.instructions ?? ''
    const lines = text === '' ? [] : text.split('\n')
    return ['', `instructions of ${bot.name} (${[...text].length} characters, ${lines.length} lines):`, text === '' ? '(none)' : text]
  }

  const botLine = (bot, self, meta = new Map(), detailed = false, emptyShells = new Map()) => {
    // A private Bot is only named to the others: not what it does, where, or what now.
    if (bot.private === true && bot.id !== self) return `- ${bot.name} (${[bot.role, 'private Bot, closed to other Bots'].filter(Boolean).join(', ')})`
    const model = bot.appliedModel ?? bot.model
    const section = sectionNameOf(bot.sectionId)
    const tags = [bot.role, section ? `section "${section}"` : '', model ? `model ${model}` : '', bot.workDir ? `works in ${bot.workDir}` : '', rt.isMain(bot.id) ? 'Main Bot' : '', bot.private === true ? 'private' : '', bot.id === self ? 'you' : ''].filter(Boolean).join(', ')
    const job = bot.instructions ? ` — ${bot.instructions.split('\n')[0].slice(0, 120)}` : ''
    const now = bot.id === self ? '' : `\n  now: ${rt.statusOf(bot.id)}`
    const failed = bot.lastFailure
    const retrying = failed === undefined || failed.answeredSince === true ? undefined : rt.autoRetry?.lineOf(bot.id)
    const lastError = failed === undefined ? '' : `\n  last_error: ${failed.code}${failed.status ? ` ${failed.status}` : ''} @ ${localTime(failed.at)}${failed.answeredSince === true ? ', answered again since' : ''}${retrying ? `; ${retrying}` : ''}`
    const change = bot.folderChange
    const folderLine = change === undefined ? '' : `\n  folder changed ${localTime(change.at)} by ${change.by === 'user' ? 'the user' : rt.botOf(change.by)?.name ?? 'a Bot'}${change.from ? ` (was ${change.from})` : ''}${change.empty ? '; the folder was empty when set' : ''}${change.twins?.length ? `; the drama also has ${change.twins.join(', ')}` : ''}`
    const failures = bot.subagentFailures
    const failureLine = failures?.count ? `\n  subagent_failures: ${failures.count} ended without a complete result, last ${localTime(failures.at)} (${failures.reason}); read_subagent_results reads what came back` : ''
    const sessions = sessionsOf(bot, meta, detailed)
    const shells = (emptyShells.get(bot.id) ?? []).map(({ dir, hongguoId }) => `\n  workspace_empty_shell: true — ${dir} (Hongguo id ${hongguoId}) has no source video and no script yet`).join('')
    return `- ${bot.name}${tags ? ` (${tags})` : ''}${job}${now}${lastError}${folderLine}${failureLine}${sessions}${shells}`
  }
  // The working folders of each listed Bot that are empty drama shells (empty-shell.js), by Bot id.
  const emptyShellsOf = async (bots, meta) => {
    const found = new Map()
    for (const bot of bots) {
      if (bot.private === true) continue
      const dirs = new Set([bot.workDir, ...ownChatSessions(bot).map(sessionId => meta.get(sessionId)?.cwd)].filter(dir => typeof dir === 'string' && dir !== ''))
      const shells = []
      for (const dir of dirs) {
        const shell = await emptyShellOf(dir)
        if (shell !== undefined) shells.push({ dir, ...shell })
      }
      if (shells.length > 0) found.set(bot.id, shells)
    }
    return found
  }
  // Other Bots whose name contains this one's or is contained in it, ignoring case, spaces
  // and punctuation, as 转写8 and 飞书转写8 are.
  const nameKey = name => String(name ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
  const similarBotNames = (bot) => {
    const key = nameKey(bot.name)
    if (key.length < 2) return []
    return Object.values(state.bots).filter((other) => {
      if (other.id === bot.id) return false
      const otherKey = nameKey(other.name)
      return otherKey.length >= 2 && (otherKey.includes(key) || key.includes(otherKey))
    }).map(other => other.name)
  }
  // Each Session a Bot runs in: its own chat (and any part still open beside it) and its
  // group Sessions, with whether a turn runs there, its running sub-agents and when the
  // Session last changed. With `detailed` every Session gets a line; otherwise a count.
  const sessionsOf = (bot, meta, detailed) => {
    const ids = [...new Set([...ownChatSessions(bot), ...rt.groupSessionsOf(bot.id)])]
    if (ids.length === 0) return ''
    const rows = ids.map((sessionId) => {
      const room = rt.roomOf(rt.groupOwners.get(sessionId)?.roomId)
      const place = room ? `group "${room.name}"` : isOpenPart(bot, sessionId) ? 'another of its conversations' : 'own chat'
      const working = rt.live.get(sessionId)?.turn !== undefined
      const subagents = rt.subagentCount?.(sessionId) ?? 0
      const info = meta.get(sessionId)
      return { sessionId, place, working, subagents, updatedAt: info?.updatedAt ?? 0, cwd: info?.cwd }
    })
    const last = Math.max(...rows.map(row => row.updatedAt))
    const lastText = last > 0 ? `, last active ${localTime(last)}` : ''
    if (!detailed) {
      const busy = rows.filter(row => row.working || row.subagents > 0).length
      return `\n  sessions: ${rows.length} (${busy} working)${lastText}`
    }
    return `\n  sessions:${rows.map(row => `\n  - ${row.sessionId}: ${row.place}, ${row.working ? 'working' : 'idle'}${row.subagents > 0 ? `, ${row.subagents} sub-agent${row.subagents === 1 ? '' : 's'} running` : ''}${row.updatedAt > 0 ? `, last active ${localTime(row.updatedAt)}` : ''}${row.cwd ? `, folder ${row.cwd}` : ''}`).join('')}`
  }
  // The Host's Session list, for when each Session last changed and where it works. A
  // host without the list, or one that fails, leaves those out.
  const sessionMeta = async () => {
    const byId = new Map()
    if (typeof ctx.sessionController?.list !== 'function') return byId
    try {
      const listed = await ctx.sessionController.list({}, AbortSignal.timeout(15_000))
      for (const item of Array.isArray(listed?.items) ? listed.items : Array.isArray(listed) ? listed : []) {
        const id = item?.sessionId ?? item?.id
        if (typeof id === 'string' && id !== '') byId.set(id, { updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0, cwd: typeof item.cwd === 'string' ? item.cwd : undefined })
      }
    } catch (error) {
      rt.warn('ds-bot: the Session list for list_bots is not available: %s', error?.message ?? error)
    }
    return byId
  }
  // The Bots and group chats list_bots shows: the whole team, one Bot, one group's
  // members, or one Bot that must be in that group.
  const listScope = (args, self) => {
    const all = Object.values(state.bots)
    const bot = args.bot ? rt.findBot(args.bot) : undefined
    if (args.bot && bot === undefined) return { error: `No Bot named ${args.bot}. Team: ${teamNames()}` }
    if (!args.group) {
      const rooms = visibleRooms(self).filter(room => bot === undefined || room.members.includes(bot.id))
      return { bots: bot ? [bot] : all, rooms, none: bot ? `Group chats: ${bot.name} is in none you can see.` : 'Group chats: none you can see.' }
    }
    const { room, error } = pickRoom(args.group, self)
    if (error !== undefined) return { error }
    const members = all.filter(member => room.members.includes(member.id))
    if (bot !== undefined && !room.members.includes(bot.id)) return { error: `${bot.name} is not in group "${room.name}". Members: ${members.map(member => member.name).join(', ')}` }
    return { bots: bot ? [bot] : members, rooms: [room] }
  }

  // A Bot that had started subagents listed them every few seconds, each call re-reading its whole conversation, though
  // each one reports by itself. It is told so where it decides: when it starts one, and when it looks.
  ctx.on('tools/post-execute', async function noteSubagentReports(exec, result, next) {
    const decision = await next()
    if (decision.kind !== 'accept' || result.isError) return decision
    const value = result.value
    const started = exec.name.startsWith('subagent') && value?.kind === 'activation'
    // The first row of list_agents is the caller itself, which is running while it asks.
    const looking = exec.name === 'list_agents' && Array.isArray(value) && value.slice(1).some(entry => entry?.status === 'running')
    if (!started && !looking) return decision
    await rt.load()
    if (!rt.isBotSession(exec.agent?.id)) return decision
    const text = started
      ? `${value.name} reports to you by itself when it finishes, even after you end your turn, so do not check on it. Start any other work now; when only waiting is left, end your turn.`
      : 'Each running subagent reports to you by itself when it finishes, even after you end your turn. Do not list them again to wait: every check re-reads this whole conversation. If only waiting is left, end your turn now.'
    const note = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'ds-bot-subagent-note', form: 'snapshot', sections: [{ name: 'ds-bot-subagent-note', text }] },
    })
    return { ...decision, additionalContexts: [...decision.additionalContexts ?? [], note] }
  })

  // Feedback c1267d1c: about 50 subagent results piled up unread, each waiting for its own settlement notice.
  rt.teamTools.push(defineTool({
    name: 'read_subagent_results',
    description: 'Read, at once, every result of your subagent runs that came back for your work and that you have not read yet, oldest first; each is marked read. A run that ended without a complete result says why, its last step and the files it wrote. Use it when your status shows results ready or runs that ended without a complete result.',
    parameters: {
      limit: { type: 'integer', description: 'Most results to read in this call, 1 to 100 (default 50); the rest stay for the next call' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const bot = rt.botOf(rt.selfOf(exec.agent?.id))
      if (bot === undefined) return 'Only Bots on the team have subagent results to read.'
      const limit = Number.isSafeInteger(args.limit) ? Math.max(1, Math.min(100, args.limit)) : 50
      const { results, more } = rt.unreadSubResults?.(bot.id, { limit }) ?? { results: [], more: 0 }
      if (results.length === 0) return 'No unread subagent results. A run still going reports to you by itself when it finishes, even after you end your turn, so there is no need to ask again.'
      const parts = results.map((result, at) => `### ${at + 1}. ${result.name}${result.incomplete ? ' — ended without a complete result' : ''} (${localTime(result.at)})\n${result.text}${result.whole ? '' : '\n[only the start of this result was kept]'}`)
      return `${results.length} subagent result(s), now marked read${more > 0 ? `; ${more} more remain, call again to read them` : ''}:\n\n${parts.join('\n\n')}`
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'list_bots',
    description: 'List every Bot on the user\'s team with its role, section, working folder, what it does, what it is doing right now and how many Sessions it runs (and when it was last active), and the group chats you can see. Give bot to see each of that Bot\'s Sessions: its id, where it is (own chat, another conversation, a group), whether it is working, its running sub-agents, when it was last active and its folder. Give group to list only that group\'s members; with both, the Bot must be in the group. Tell Bots with similar names apart by section and folder.',
    parameters: {
      bot: { type: 'string', description: 'Exact name of one Bot to list, with the group chats you can see that it is in' },
      group: { type: 'string', description: 'Exact group chat name: list only its members and that group' },
      instructions: { type: 'boolean', description: 'With bot: also return that Bot\'s full instructions text and its length, so a part can be changed with update_bot without rewriting the rest. Yourself, or any Bot if you are a Main Bot.' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (Object.keys(state.bots).length === 0) return 'No Bots yet.'
      const { bots, rooms, none, error } = listScope(args, self)
      if (error !== undefined) return error
      const meta = await sessionMeta()
      const emptyShells = await emptyShellsOf(bots, meta)
      const detailed = Boolean(args.bot)
      return [
        'Bots:',
        ...bots.map(bot => botLine(bot, self, meta, detailed, emptyShells)),
        '',
        rooms.length === 0 ? none : 'Group chats:',
        ...rooms.map(room => roomLine(room, self)),
        ...instructionsBlock(args, bots, self),
      ].join('\n')
    },
  }))

  // Sessions a Bot is running in right now: every live part of its own chat (a part it
  // opened while it was busy runs there too) plus each group Session with a live turn.
  // An idle Bot reports no running Session.
  const activeSessions = (botId) => {
    const bot = rt.botOf(botId)
    const own = bot === undefined ? [rt.chatOf(botId)] : ownChatSessions(bot)
    const running = [...new Set([...own, ...rt.groupSessionsOf(botId)])]
      .filter(sessionId => sessionId !== undefined && rt.live.get(sessionId)?.turn !== undefined)
    return { running, idle: running.length === 0 }
  }
  const whereOf = (sessionId) => {
    const room = rt.roomOf(rt.groupOwners.get(sessionId)?.roomId)
    if (room) return `group "${room.name}"`
    // A Bot's own chat may keep another part live in the background: it is a second
    // conversation of that Bot, not its foreground chat.
    return isOpenPart(rt.botOf(rt.chatOwners.get(sessionId)), sessionId) ? 'another of its conversations' : 'its own chat'
  }
  // A Bot request still in the inbox: no step or turn has taken it out yet.
  const unreadRequest = (agent, senderId, toUser) => {
    for (const [message, steered] of [...(agent.inbox?.nextStep ?? []).map(message => [message, true]), ...(agent.inbox?.nextTurn ?? []).map(message => [message, false])]) {
      const source = message.source
      if (source?.kind === SOURCE_KIND && source.role === 'request' && source.senderSessionId === senderId
        && (source.audience === 'user') === toUser && !source.deferred && !source.resumed) return { message, steered }
    }
    return undefined
  }
  // A message's own words and files, without its header line.
  const bodyOf = (message) => {
    const content = Array.isArray(message.content) ? message.content : []
    const first = content.find(block => block?.type === 'text')?.text ?? ''
    return { text: first.slice(first.indexOf('\n') + 1), files: content.filter(block => block?.type === 'file' && block.attachment !== undefined).map(block => block.attachment) }
  }

  // A tool that throws shows as failed in the chat, instead of as sent or stopped.
  const refuse = (message) => { throw new Error(message) }

  // The works (handoffs.js) the calling turn does: what it answers, and the requests
  // that joined it.
  const worksOf = (exec) => {
    const turn = rt.live.get(exec.agent?.id)
    return [rt.workOf(turn?.info), ...(turn?.joined ?? []).map(joined => rt.workOf(joined.info))].filter(Boolean)
  }
  const tooLong = text => `Not sent: the message has ${text.length} characters, more than ${MESSAGE_INLINE_MAX}, and this DeepSeek Harness cannot send it as a file. Write it to a file in your working folder and send its path instead.`

  // Work for a group stays in it: from a group Session, message_bot calls a member there
  // exactly as an "@Name" line would, and never reaches a Bot outside the group.
  const groupRefusal = (room, sender, target) => {
    if (room.members.includes(target.id)) return undefined
    const add = rt.isMain(sender.id) || rt.isAdminOf(room, sender.id) ? ', or add it yourself with update_group first' : ''
    return `Not sent: ${target.name} is not in "${room.name}", and work for this group stays in it. Ask the user to add ${target.name} to the group${add}.`
  }

  const callInGroup = async (exec, room, sender, target, message) => {
    const call = `@${target.name}`
    await rt.roomStepText(exec.agent.id, rt.live.get(exec.agent.id)?.info, message.startsWith(call) ? message : `${call} ${message}`, false)
    return `Called ${target.name} in "${room.name}" with your message, as writing "${call}" there does: it works on it in the group, and you answer its result there. Nothing went to its own chat.`
  }

  // The Bots each Session's post_to_group called by name in its current turn, so that
  // turn does not also send them the same work in their own chats.
  const calledInPosts = new Map()
  // The refused messages each Session's current turn kept for its work.
  const keptUp = new Map()
  const turnOf = exec => rt.live.get(exec.agent?.id)?.turn

  // The refusal of a message to a Bot that waits for the caller's work. The model has
  // written the message by now, so when it can stand as the answer to the turn's own
  // work it is kept as what the Bot said for that work (handoffs.js answerText). That
  // answer goes to whoever asked for the work, also when the target is further up.
  const upstreamRefusal = (exec, sender, target, said, args) => {
    const waiting = `${target.name} is waiting for the result of the work you are doing, and your answer reaches it by itself once everything you handed on is back.`
    const plain = `Not sent: ${waiting}`
    // Feedback 9c62388a: where the message is not kept either, say so, or "your answer reaches it by itself" reads like success.
    const dropped = `Not sent: nothing was delivered. ${waiting}`
    const turn = rt.live.get(exec.agent?.id)
    const work = rt.workOf(turn?.info)
    const asker = rt.ownsWork(sender.id, work) ? rt.botOf(state.works[work].from) : undefined
    // A queued or user-facing message is not an answer to this work.
    const answersTarget = asker !== undefined && rt.upstreamOf([work]).has(target.id)
    if (answersTarget && (args.reply_to === 'user' || args.when === 'queue')) return `${dropped} This turn is not answering that work, so there is nothing to attach the message to. Finish the work and end your turn; to ask ${target.name} something, end your turn with the question.`
    // Otherwise the target waits for a request that joined this turn, which is answered in a later turn of its own;
    // the refusal says where this turn's text goes, so the answer for the target stays out of it.
    if (!answersTarget) {
      const goes = asker === undefined
        ? `The text this turn writes does not go to ${target.name}.`
        : `The text this turn writes goes only to ${asker.name}, who asked for the work this turn is doing.`
      return `${dropped} ${goes} ${target.name}'s request is answered in a turn of its own after this one: keep what you have for ${target.name} until then, and do not write it into this turn's text. Finish the work of this turn and end your turn.`
    }
    const to = asker.id === target.id ? target.name : `${asker.name} as your answer, and reaches ${target.name} with ${asker.name}'s answer`
    // The turn's reply is all the text it wrote, so text from before this call goes up
    // in place of a kept message.
    if (turn.texts.slice(turn.shown ?? 0).join('').trim() !== '') {
      return `${dropped} Your message was not kept: this turn already wrote text, and that goes up to ${to}. Write the message in your final answer.`
    }
    // Messages refused in one turn add up, as the turn's texts do; a later turn's
    // replace what an earlier turn kept, as its reply would.
    const before = keptUp.get(exec.agent?.id)
    const again = before?.turn === turn.turn && before.work === work
    const replaced = !again && state.works[work].held !== undefined
    const text = again ? `${before.text}\n\n${said}` : said
    // Only turns still running are remembered, and only as much as holdWork keeps,
    // with one more character to tell that it was cut: Sessions of earlier parts
    // never end another turn that would clear them.
    for (const [id, kept] of keptUp) if (rt.live.get(id)?.turn !== kept.turn) keptUp.delete(id)
    keptUp.set(exec.agent?.id, { turn: turn.turn, work, text: text.slice(0, TEXT_KEPT + 1) })
    rt.holdWork(work, text)
    const cut = text.length > TEXT_KEPT
    const kept = again
      ? `Your message was kept as your answer, after what was kept before in this turn${cut ? `, but only the first ${TEXT_KEPT} characters of all of it` : ''}.`
      : `${cut ? `Only its first ${TEXT_KEPT} characters were` : 'Your message was'} kept as your answer${replaced ? ', in place of what was kept for this work before this turn' : ''}.`
    const whole = cut ? ' To send all of it, write it in full as your answer.' : ''
    return `${plain} ${kept}${whole} If you end your turn without writing any text, ${cut ? 'that part' : 'it'} goes up to ${to}; any text you write for this work from now on goes up instead.`
  }

  rt.teamTools.push(defineTool({
    name: 'message_bot',
    description: 'Send a message to another Bot on the team. If that Bot is working, it reads your message at its next step and can change course, then answers once that work is done; if it is idle, it starts on it right away. Its reply arrives later as a new message to you; with reply_to "user" it answers the user in its own chat instead. Do not message a Bot that is waiting for the result of the work you are doing (the Bot that asked you for it, or one above that): your answer reaches it by itself once you end your turn and everything you handed on is back. In a group chat it reaches only members of that group, as writing "@Name" there does. With request_id you name the request yourself: a repeat of that name with the same message is not sent again, but gives the receipt of the first call back.',
    parameters: {
      to: { type: 'string', required: true, description: 'Exact Bot name from list_bots' },
      message: { type: 'string', description: 'Required. Self-contained message; the other Bot cannot see this conversation. The text goes in this parameter, named "message".' },
      quote: {
        type: 'object',
        additionalProperties: false,
        description: `Lines of a file to send word for word after the message, read when it is sent, instead of retelling what the file says. Up to ${QUOTE_LINES_MAX} lines. If the file cannot be read, has fewer lines, or the lines lack contains, nothing is sent and the result says why.`,
        properties: {
          path: { type: 'string', required: true, description: 'The file; a relative path starts from your working folder' },
          start_line: { type: 'integer', required: true, description: 'First line, counting from 1' },
          end_line: { type: 'integer', description: 'Last line; default start_line' },
          contains: { type: 'string', description: 'Words the quoted lines must contain, such as the phrase your message relies on' },
        },
      },
      reply_to: {
        type: 'string',
        enum: ['me', 'user'],
        description: '"me" (default): the reply comes back to you and the user does not see it. "user": the Bot answers the user in its own chat, where the user reads it, and nothing comes back to you. Use "user" whenever the user wants to hear from that Bot directly or asks Bots to say something in their own chats.',
      },
      when: {
        type: 'string',
        enum: ['now', 'queue'],
        description: rt.taskRouting?.autoEnabled
          ? '"now" (default) can steer ongoing work. Use "queue" for a new independent task. Auto applies to Main Bot assignments to API Workers from its own chat, with the reply returning to the Main Bot. An assignment with its own model opens a separate Worker chat.'
          : '"now" (default): a working Bot reads your message at its next step, between its current actions, and answers once its current work is done; use it for questions, information it needs, corrections and warnings. "queue": it reads your message only after its current work is done, as a separate task; use it only for a new task unrelated to what it is doing now. With reply_to "user" the message always queues.' + (rt.taskRouting === undefined ? '' : ' A task with its own model starts in a separate Worker chat.'),
      },
      request_id: {
        type: 'string',
        description: `Your own name for this request, up to ${NAME_MAX} characters, so that a repeat of it is not sent twice. Send the same request_id with the same message when you repeat a call: the receipt of the first call comes back and nothing is sent again. A request_id names one request: with other content it is refused.`,
      },
      ...(rt.taskRouting === undefined ? {} : {
        task_difficulty: { type: 'string', enum: ['routine', 'advanced'], description: 'Main Bot only. Tier of the card that best fits the new task, chosen using list_bot_model_cards. Requires when "queue", request_id and routing_reason. Leave out for ongoing work and group messages.' },
        task_model: {
          type: 'string',
          description: 'Main Bot only. Exact provider/model ref the user requests for this task. Overrides '
            + (rt.taskRouting.autoEnabled ? 'the automatic card, the Worker’s manual choice and task_difficulty.' : 'task_difficulty.')
            + ' Requires when "queue", request_id and routing_reason.',
        },
        ...(rt.taskRouting.autoEnabled ? {
          task_card: { type: 'string', description: 'Main Bot only. Exact ref of the tested card you choose from list_bot_model_cards. Requires when "queue", request_id and routing_reason. Omit to use the routine card for an unspecified assignment.' },
          task_effort: { type: 'string', description: 'Main Bot only. Exact advertised thinking level for the selected model. Omit for the provider default. The Worker’s manual level applies unless the user requests a specific task_model.' },
        } : {}),
        routing_reason: { type: 'string', description: 'One short sentence about why this task needs its assigned model, at most 180 characters. Do not copy task content or private data.' },
      }),
    },
    output,
    execute: messageFromAlias(async (args, exec) => {
      await rt.load()
      const sender = callerBot(exec)
      if (sender === undefined) return 'Only Bots on the team can use message_bot.'
      const target = rt.findBot(args.to)
      if (target === undefined) return `No Bot named ${args.to}. Team: ${Object.values(state.bots).map(bot => bot.name).join(', ')}`
      if (target.id === sender.id) return 'You cannot message yourself.'
      // `message` is not required in the schema (messageFromAlias): a call without it, and without an alias, is refused
      // with what it had, key names only.
      if (args.message === undefined) {
        const strays = Object.keys(args).filter(key => !MESSAGE_KEYS.has(key) && typeof args[key] === 'string')
        const had = strays.length === 0 ? `. Keys received: ${Object.keys(args).join(', ') || 'none'}` : `, but has ${strays.map(key => `"${key}"`).join(' and ')}`
        refuse(`Not sent: nothing was delivered. The text to send goes in "message", and this call has none${had}. Put the text in "message" and call again.`)
      }
      if (String(args.message ?? '').trim() === '') return 'Write a message to send.'
      const name = typeof args.request_id === 'string' ? args.request_id.trim() : ''
      if (name.length > NAME_MAX) return `The request_id is ${name.length} characters long; a request name is at most ${NAME_MAX}.`
      const base = rt.sessionFolder?.(exec.agent?.session ?? exec.agent)
      let text = absoluteLinks(String(args.message), base)
      const room = rt.roomOf(rt.groupOwners.get(exec.agent?.id)?.roomId)
      const routing = rt.taskRouting
      const autoEnabled = routing?.autoEnabled === true
      const autoFields = args.task_card !== undefined || args.task_effort !== undefined
      const askedForRoute = autoFields || args.task_model !== undefined || args.task_difficulty !== undefined || args.routing_reason !== undefined
      const main = rt.isMain(sender.id)
      const ownQueuedTask = !rt.groupOwners.has(exec.agent?.id) && args.when === 'queue' && args.reply_to !== 'user'
      const defaultRoute = autoEnabled && main && ownQueuedTask && rt.localAgentOf(target) === undefined
      const routingReason = args.routing_reason?.trim() ?? ''
      if (askedForRoute) {
        if (routing === undefined || !main) refuse('Only a Main Bot can route a task when task routing is enabled.')
        if (!ownQueuedTask) refuse('Route a new independent task with when "queue" from the Main Bot’s own chat, with its reply coming back to the Main Bot.')
        if (autoFields && !autoEnabled) refuse('Auto mode is required for task_card and task_effort.')
        if (!autoEnabled && args.task_model === undefined && args.task_difficulty === undefined) refuse('Provide a task_difficulty or task_model.')
        if (routingReason === '' || routingReason.length > 180) refuse('Provide a routing_reason of 1–180 characters.')
      }
      if ((askedForRoute || defaultRoute) && name === '') refuse('Provide a request_id for this routed assignment.')

      // The request the caller named: it is admitted once, and a repeat of it is not sent again.
      const request = name === '' ? undefined : rt.requestIdentity({
        caller: sender.id,
        context: room === undefined ? 'chat' : `room:${room.id}`,
        name,
        payload: {
          to: target.id,
          message: String(args.message ?? '').replace(/\r\n?/g, '\n').trim(),
          ...(args.quote === undefined ? {} : { quote: args.quote }),
          reply_to: args.reply_to === 'user' ? 'user' : 'me',
          when: args.when === 'queue' ? 'queue' : 'now',
          ...(askedForRoute ? { task_difficulty: args.task_difficulty, task_model: args.task_model?.trim(), routing_reason: routingReason } : {}),
          ...(autoFields ? { task_card: args.task_card?.trim(), task_effort: args.task_effort?.trim() } : {}),
        },
      })
      // What the caller gets for a request that was admitted before.
      const answer = (outcome) => {
        if (outcome.status === 'replay') return outcome.receipt
        if (outcome.status === 'conflict') refuse(`Not sent: request_id "${name}" was already used for a different request. A request_id names one request; send this one under a new name.`)
        if (outcome.status === 'uncertain') refuse(`Not sent again: the outcome of request_id "${name}" is not known (the delivery failed, or Muse restarted while it was in flight), so it was not sent again. Check whether ${target.name} got it before sending it under a new name.`)
        if (outcome.status === 'expired') return `Nothing was sent again: request_id "${name}" was admitted before, but its receipt is no longer kept, so only the fact that it was sent is left. Send the work under a new request_id if it must be done again.`
        if (outcome.status === 'readonly') refuse(`Not sent: this window cannot save the Bot team, so it cannot record the request_id "${name}". Send it from the window that owns the team, or leave the request_id out.`)
        return outcome.receipt
      }
      if (request !== undefined) {
        const seen = await rt.knownRequest(request)
        if (seen !== undefined) return answer(seen)
      }
      // The quoted lines are read before anything is sent, so a quote that does not hold sends nothing; a repeat of a
      // named request returned its first receipt above, whatever the file says now.
      if (args.quote !== undefined) {
        const quoted = await readQuote(args.quote, { base, closedTo: path => rt.pathClosedTo?.(path, sender.id, base) })
        if (quoted.error !== undefined) refuse(quoted.error)
        text = `${text.trimEnd()}\n\n${quoted.text}`
      }
      if (room !== undefined) {
        const refusal = groupRefusal(room, sender, target)
        if (refusal !== undefined) refuse(refusal)
        const send = () => callInGroup(exec, room, sender, target, text.trim())
        return request === undefined ? await send() : answer(await rt.admitRequest(request, send))
      }
      const posted = calledInPosts.get(exec.agent?.id)
      const postedIn = posted !== undefined && posted.turn === turnOf(exec) ? posted.calls.get(target.id) : undefined
      if (postedIn !== undefined) refuse(`Not sent: you called ${target.name} in "${postedIn}" in this turn, and it works on that there. Send each task one way only; to add to it, post in that group.`)
      // Whoever waits for this work gets the answer by itself; a message there only
      // sends the work round in a circle. Not a failed call: the turn goes on with
      // the work, and the result says where its answer goes instead of showing a
      // bare error the Bot cannot act on.
      const works = worksOf(exec)
      if (rt.upstreamOf(works).has(target.id)) return upstreamRefusal(exec, sender, target, text.trim(), args)
      const send = async () => {
        const toUser = args.reply_to === 'user'
        const work = toUser ? undefined : works[0]
        // The part of the sender's own chat this request comes from: its answer goes back
        // to that part's thread.
        const fromPart = callerPart(exec).fromPart
        const local = rt.localAgentOf(target) !== undefined
        if (local && askedForRoute && (args.task_model !== undefined || autoEnabled)) {
          request.unsent = true
          return 'This Worker runs on a local agent. Use its existing model or choose a Worker with an API model for this assignment.'
        }
        const route = local || (!askedForRoute && !defaultRoute) ? {} : await routing.resolve(args, target)
        if (route.error !== undefined) {
          request.unsent = true
          return route.error
        }
        if (route.ref !== undefined) {
          const long = await rt.attachLong(text, `Message from ${sender.name}.txt`)
          if (long === undefined) { request.unsent = true; return tooLong(text) }
          let sessionId
          try {
            sessionId = await routing.createThread(target, route)
          } catch (error) {
            rt.warn('ds-bot: task model %s for %s could not be set: %s', route.ref, target.name, error)
            request.unsent = true
            return `Task not delivered. Muse could not prepare ${route.ref} for ${target.name}. Check whether the model is available or use the Worker’s existing model.`
          }
          const exchangeId = randomUUID()
          rt.openWork(exchangeId, { from: sender.id, to: target.id, parent: work, ...(fromPart ? { fromPart } : {}) })
          try {
            await rt.deliver({ fromId: sender.id, toId: target.id, sessionId, ...(fromPart ? { fromPart } : {}), text: long.text, files: long.files, length: long.length, role: 'request', exchangeId })
          } catch (error) {
            if (rt.botOf(target.id) === undefined) rt.dropWork(exchangeId)
            throw error
          }
          const thinking = autoEnabled ? ` Thinking: ${route.effort ?? 'provider default'}.` : ''
          return `Delivered to ${target.name} in task session ${sessionId}. Selected model: ${route.ref}.${thinking} Reason: ${route.reason ?? routingReason}\nIts reply will arrive later as a new message; do not wait for it.`
        }
        const foreground = rt.chatOf(target.id)
        const chat = taskModelOf(target, foreground) === undefined ? foreground : target.openParts?.findLast(part => taskModelOf(target, part.sessionId) === undefined)?.sessionId
        if (chat === undefined) refuse(`${target.name} has no ordinary chat available. Open a new Worker chat before sending this message.`)
        const agent = await rt.resolveAgent(chat)
        const status = rt.statusOf(target.id)
        // A request it has not read yet, sent for the same work, takes this one in, so
        // messages to a Bot that cannot read them do not pile up. Two parts of the
        // sender's own chat are two conversations, though: one answer could come back to
        // only one of them, so their requests are sent and answered apart.
        const earlier = unreadRequest(agent, sender.id, toUser)
        const joinable = earlier !== undefined
          && (toUser || ((earlier.message.source.senderPart ?? undefined) === fromPart && rt.sameWork(earlier.message.source.exchangeId, work)))
        const before = joinable ? bodyOf(earlier.message) : undefined
        let long = await rt.attachLong(before ? `${before.text}\n\n${text}` : text, `Message from ${sender.name}.txt`)
        // Nothing went out, so a named request must not take this as a delivered
        // receipt: admitRequest drops the pending record instead, and a retry can send.
        if (long === undefined) { if (request !== undefined) request.unsent = true; return tooLong(text) }
        const joins = before !== undefined && agent.inbox?.remove?.(earlier.message.id) === true
        if (before !== undefined && !joins) long = await rt.attachLong(text, `Message from ${sender.name}.txt`) ?? long
        const working = rt.live.get(chat)?.turn !== undefined
        const steer = (args.when !== 'queue' && !toUser) || (joins && earlier.steered)
        const exchangeId = joins ? earlier.message.source.exchangeId : randomUUID()
        if (joins) rt.forgetDelivery?.(exchangeId)
        else if (!toUser) rt.openWork(exchangeId, { from: sender.id, to: target.id, parent: work, ...(fromPart ? { fromPart } : {}) })
        try {
          const selectedPart = chat !== foreground || taskModelOf(target, rt.chatOf(target.id)) !== undefined ? { sessionId: chat } : {}
          await rt.deliver({ fromId: sender.id, toId: target.id, ...selectedPart, ...(fromPart ? { fromPart } : {}), text: long.text, files: [...long.files, ...(joins ? before.files : [])], length: long.length, role: 'request', steer, exchangeId, ...(joins ? { merged: true } : {}), ...(toUser ? { audience: 'user' } : {}) })
        } catch (error) {
          // The delivery stays noted for the next start while its Bot exists
          // (resume.js), and the resent request still answers up the tree, so the
          // work it opened stays too. Only a target that is gone drops the work.
          if (!joins && rt.botOf(target.id) === undefined) rt.dropWork(exchangeId)
          throw error
        }
        // A message is never an interruption; what stops a working Bot at once is stop_bot, which only a Main Bot has.
        const stopNote = rt.isMain(sender.id)
          ? ' To stop its current work now instead, use stop_bot; it can stop just one of the Bot\'s Sessions.'
          : ' To stop its current work now instead, ask the Main Bot or the user to stop it.'
        const sent = toUser
          ? `Delivered to ${target.name}. It will answer the user in its own chat; nothing comes back to you, so point the user to ${target.name}'s chat instead of relaying.`
          : working && steer
            ? `Delivered to ${target.name} while it is working: it reads your message at its next step and answers once that work is done. Its reply will arrive later as a new message; do not wait for it.${stopNote}`
            : working
              ? `Queued for ${target.name}: it reads your message after its current work. Its reply will arrive later as a new message; do not wait for it.${stopNote}`
              : `Delivered to ${target.name}. Its reply will arrive later as a new message; do not wait for it.`
        const asker = rt.ownsWork(sender.id, work) ? rt.botOf(state.works[work].from)?.name : undefined
        const notes = [
          joins ? `${target.name} had not read your earlier message yet, so this one was added to it, and it answers both at once.` : '',
          askedForRoute ? `The requested routing card is unavailable for this Worker. This task uses its existing model.` : '',
          status === 'idle' ? '' : `${target.name} now: ${status}.`,
          asker ? `When you have handed on everything, end your turn: each reply brings you back to this work, and your answer goes to ${asker} once all of it is back.` : '',
        ].filter(Boolean)
        const out = [sent, ...notes].join(' ')
        // A message reaches the part of the Bot's own chat it is delivered to only; work
        // going on elsewhere (a group, or another live part of its own chat) goes on
        // without it.
        const elsewhere = activeSessions(target.id).running.filter(sessionId => sessionId !== chat)
        if (elsewhere.length === 0) return out
        const stop = rt.isMain(sender.id) ? ' If it must not go on there, use stop_bot.' : ''
        return `${out} It was delivered to its own chat only: its work in ${elsewhere.map(whereOf).join(' and ')} is a separate turn and does not see this request.${stop}`
      }
      return request === undefined ? await send() : answer(await rt.admitRequest(request, send))
    }),
  }))

  if (rt.taskRouting !== undefined) rt.teamTools.push(defineTool({
    name: 'list_bot_model_cards',
    description: 'Main Bot only. Compare currently available models before assigning a new independent task with message_bot. Shows task fit, catalog capabilities, listed prices and dated test results where available.',
    parameters: {},
    output,
    async execute(_args, exec) {
      await rt.load()
      if (!rt.isMain(rt.selfOf(exec.agent?.id)) || rt.groupOwners.has(exec.agent?.id)) return 'Only Main Bots can look up task routing model cards from their own chats.'
      return await rt.taskRouting.modelCards()
        ?? (rt.taskRouting.autoEnabled
          ? 'No tested models are available for automatic dispatch. Check list_bot_models for an exact model the user requested, or wait for a tested route.'
          : 'No task routing model cards are available. Use the Worker’s existing model, or check the exact model the user requested with list_bot_models.')
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'stop_bot',
    description: 'Main Bot only. Stop another Bot\'s running turn immediately — when it must not finish a dangerous action and a message_bot warning is not enough. Give session to stop only that one of its Sessions (list_bots with bot lists them) and leave the others running; without it every Session it is working in stops. Messages it had not read yet are dropped with the turn, and each sender is told so. It is then told why in a new turn, whose reply comes back to you.',
    parameters: {
      bot: { type: 'string', required: true, description: 'Exact Bot name from list_bots' },
      session: { type: 'string', description: 'Stop only this Session, an id list_bots with bot shows; the Bot\'s other Sessions go on' },
      reason: { type: 'string', description: 'Why it was stopped; it reads this afterwards' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sender = callerBot(exec)
      if (sender === undefined || !rt.isMain(sender.id)) refuse('Only a Main Bot can stop other Bots.')
      const target = rt.findBot(args.bot)
      if (target === undefined) refuse(`No Bot named ${args.bot}. Team: ${Object.values(state.bots).map(bot => bot.name).join(', ')}`)
      if (target.id === sender.id) refuse('You cannot stop yourself.')
      const { running } = activeSessions(target.id)
      let stopping = running
      if (args.session !== undefined && String(args.session).trim() !== '') {
        const sessionId = String(args.session).trim()
        const owned = [...ownChatSessions(target), ...rt.groupSessionsOf(target.id)]
        if (!owned.includes(sessionId)) refuse(`${sessionId} is not one of ${target.name}'s Sessions. list_bots with bot "${target.name}" lists them.`)
        if (!running.includes(sessionId)) refuse(`${target.name} is not working in ${sessionId} right now, so there is nothing to stop there.${running.length > 0 ? ` It is working in ${running.map(id => `${whereOf(id)} (${id})`).join(' and ')}.` : ''}`)
        stopping = [sessionId]
      }
      if (stopping.length === 0) refuse(`${target.name} is not running right now, so there is nothing to stop. Use message_bot to reach it.`)
      const dropped = []
      for (const sessionId of stopping) {
        const agent = await rt.resolveAgent(sessionId)
        // Cancelling clears the inbox: what was sent and not read yet goes with the turn,
        // so each Bot that wrote it is told apart from the turn's own stopped answer.
        const trigger = rt.live.get(sessionId)?.info?.exchangeId
        for (const message of [...(agent.inbox?.nextStep ?? []), ...(agent.inbox?.nextTurn ?? [])]) {
          const source = message?.source
          if (source?.kind === SOURCE_KIND && source.role === 'request' && source.audience !== 'user' && source.exchangeId !== trigger) dropped.push([sessionId, source])
        }
        agent.cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
      }
      for (const [sessionId, source] of dropped) {
        answerSender(rt, sessionId, source, `${target.name} was stopped before it read your message, so the message was dropped unread. Send it again once ${target.name} is running again.`)
      }
      const why = String(args.reason ?? '').trim() || 'Stop what you are doing; the previous turn was ended on purpose. Acknowledge briefly.'
      await rt.deliver({ fromId: sender.id, toId: target.id, ...callerPart(exec), text: why, role: 'stopped', ...callerRoom(exec) })
      const goingOn = running.filter(id => !stopping.includes(id))
      const rest = goingOn.length === 0 ? '' : ` Still working: ${goingOn.map(id => `${whereOf(id)} (${id})`).join(' and ')}.`
      const unread = dropped.length === 0 ? '' : ` ${dropped.length} message${dropped.length === 1 ? '' : 's'} it had not read ${dropped.length === 1 ? 'was' : 'were'} dropped; ${dropped.length === 1 ? 'its sender is' : 'their senders are'} told to send again.`
      return `Stopped ${target.name} in ${stopping.map(id => `${whereOf(id)} (${id})`).join(' and ')}.${rest}${unread} It is told why in a new turn, whose reply comes back to you.`
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'im_send',
    description: 'Send a message or deliver a file to a chat app chat without waiting for someone to write first. You can reach every chat registered on a chat app connection, yours or another Bot\'s, groups and private chats. Replies go to the Bot assigned to that chat. A chat that is not yours is the user\'s to decide: before you write to one, say here which chat and what you will send, and ask first unless the user named it.',
    parameters: {
      text: { type: 'string', description: `Plain text or Markdown, up to ${IM_SEND_MAX} characters. Required when files are omitted` },
      chat: { type: 'string', description: 'Chat name or its listed key. Omit it to use your one own chat; name it for any other. If a name is shared, use the name with its key' },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: `Feishu only. Up to ${IM_SEND_FILES_MAX} paths inside your working folder, each up to ${FILE_SEND_LIMIT / 1024 ** 2} MiB, sent in order after any text`,
      },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sender = callerBot(exec)
      if (sender === undefined) refuse('Only a Bot can send to its chats.')
      const body = String(args.text ?? '').trim()
      if (body.length > IM_SEND_MAX) refuse(`text has ${body.length} characters; send at most ${IM_SEND_MAX} at a time.`)
      const paths = Array.isArray(args.files) ? [...new Set(args.files.filter(path => path.trim() !== ''))] : []
      if (body === '' && paths.length === 0) throw new ToolArgsError(['The message is empty. Provide text or at least one file.'])
      if (paths.length > IM_SEND_FILES_MAX) throw new ToolArgsError([`Send at most ${IM_SEND_FILES_MAX} files at a time.`])
      let files
      if (paths.length > 0) {
        const roomId = rt.groupOwners.get(exec.agent?.id)?.roomId
        const home = rt.workDirOf({ botId: sender.id, roomId }) ?? rt.teamFolder()
        if (home === undefined) throw new ToolContextUnavailableError('Set a working folder before you send files.')
        const root = await rt.real(home)
        files = { root, workspace: home, base: rt.sessionFolder(exec.agent?.session ?? exec.agent) ?? root, paths }
      }
      const result = await rt.imSend(sender.id, args.chat === undefined ? undefined : String(args.chat).trim(), body, files)
      if ('sent' in result) {
        if (result.deliveries === undefined) return `Sent to ${result.sent}.`
        const describe = ({ name, state, reason }) => {
          if (state === 'sent') return `${name} sent`
          if (state === 'pending') return `${name} queued or uploading`
          if (state === 'unconfirmed') return `${name} delivery unconfirmed. Check the chat before sending it again`
          if (state === 'failed') return `${name} failed (${reason}). Try again in Muse Settings → IM`
          return `${name} skipped (${reason})`
        }
        const receipt = `${result.sent}: ${result.deliveries.map(describe).join('. ')}.`
        if (result.deliveries.every(item => item.state === 'failed' || item.state === 'dropped')) {
          throw new HarnessError(receipt, 'IM_FILE_DELIVERY_FAILED')
        }
        return receipt
      }
      if (result.error === 'none') {
        if (!result.connections) refuse('This Muse has no chat app connection yet, so there is nowhere to send this. The user adds one in Muse Settings → IM; until then, tell the user in Muse.')
        refuse('No chat has written to a chat app connection yet, so there is nowhere to send this; a chat is listed once someone writes to it. Tell the user in Muse.')
      }
      if (result.error === 'reply-only') refuse('This chat\'s connection can only answer messages that arrive there. Tell the user in Muse instead.')
      if (result.error === 'offline') refuse('That chat\'s connection is offline right now; try again later or tell the user in Muse.')
      if (result.error === 'noFiles') {
        throw new HarnessError(`${result.platform} cannot take files here. Send the text alone, or use a Feishu chat that accepts files.`, 'IM_FILE_DELIVERY_UNSUPPORTED')
      }
      refuse(`${result.error === 'which' ? 'Name the chat to send to' : 'No chat by that name'}. Chats: ${result.chats.slice(0, 30).join(', ')}${result.chats.length > 30 ? `, and ${result.chats.length - 30} more` : ''}`)
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'im_history',
    description: 'Read the latest messages of one of your chat app chats, newest first: who wrote what and what was sent there. Use it to catch up on a group before answering or to check what you already told a chat. Feishu reads the chat itself; other chat apps show what their connection received and sent since it last started.',
    parameters: {
      chat: { type: 'string', description: 'Chat name, needed only when you have several; a refusal lists them' },
      limit: { type: 'number', description: 'How many messages, 1 to 50; 20 when left out' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sender = callerBot(exec)
      if (sender === undefined) refuse('Only a Bot can read its chats.')
      const limit = args.limit === undefined ? 20 : Number(args.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) refuse('limit must be a whole number from 1 to 50.')
      const result = await rt.imHistory(sender.id, args.chat === undefined ? undefined : String(args.chat).trim(), limit)
      if ('messages' in result) {
        if (result.messages.length === 0) return `No messages in ${result.chat} yet.`
        const lines = result.messages.map(entry => `[${entry.at}] ${entry.from}: ${entry.text}${entry.attachments ? ` (${entry.attachments.join(', ')})` : ''}`)
        return `${result.chat}${result.coverage === 'seen-since-connect' ? ' (since its connection started)' : ''}:\n${lines.join('\n')}`
      }
      if (result.error === 'none') refuse('No chat app chat comes to you, so there is nothing to read.')
      if (result.error === 'unsupported') refuse('This chat\'s connection cannot read its messages back; ask the people in it instead.')
      if (result.error === 'offline') refuse('That chat\'s connection is offline right now; try again later.')
      refuse(`${result.error === 'which' ? 'You have several chats; name one' : 'No chat by that name'}. Your chats: ${result.chats.join(', ')}`)
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'im_idle_bots',
    description: 'A Bot made for a chat app chat is deleted when it never held a conversation and its chat has stayed quiet for a number of days (30 unless changed); the chat itself stays and gets a new Bot when someone writes again. Bots that were used are never deleted this way. Without days it shows the setting, what would be deleted now, and the used Bots whose chats went quiet. With days it sets them first: 0 turns the cleanup off. Main Bots only.',
    parameters: {
      days: { type: 'number', description: 'Whole days from 0 to 365 for every chat app connection (0 = never delete). Leave out to only look' },
      platform: { type: 'string', description: 'Only the connections of this platform, such as feishu. Leave out for all' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sender = callerBot(exec)
      if (sender === undefined || !rt.isMain(sender.id)) refuse('Only a Main Bot can read or change the unused chat Bot cleanup.')
      const platform = args.platform === undefined ? undefined : String(args.platform).trim().toLowerCase()
      if (args.days !== undefined) {
        try {
          await rt.imSetIdleDays(args.days, platform)
        } catch (error) {
          refuse(error?.message ?? String(error))
        }
      }
      const connections = rt.imView().connections.filter(conn => platform === undefined || conn.platform === platform)
      if (connections.length === 0) refuse('There is no chat app connection yet.')
      const report = await rt.imIdleBotReport()
      if (report.problem !== undefined) refuse(`Cannot tell which Bots are unused: ${report.problem}.`)
      const days = conn => (conn.idleBotDays === 0 ? 'never deleted' : `deleted after ${conn.idleBotDays} days`)
      const lines = [`Unused chat Bots: ${connections.map(conn => `${conn.account?.name ?? conn.platform} ${days(conn)}`).join('; ')}.`]
      const list = (title, rows, why = false) => {
        if (rows.length === 0) return
        lines.push(`${title}:`, ...rows.slice(0, 30).map(row => `- ${row.bot} (${row.platform} chat "${row.chat}", quiet ${row.idleDays} days${why ? `, ${row.reason}` : ''})`))
        if (rows.length > 30) lines.push(`… and ${rows.length - 30} more`)
      }
      list('Would be deleted at the next check', report.delete)
      list('Used Bots whose chats went quiet (never deleted automatically)', report.history)
      list('Quiet but not deleted yet', report.waiting, true)
      if (report.delete.length + report.history.length + report.waiting.length === 0) lines.push('No Bot is past the limit right now.')
      const gone = await rt.imIdleBotLog(5)
      if (gone.length > 0) lines.push('Deleted most recently:', ...gone.map(row => `- ${row.bot} (${row.platform} chat "${row.chat}", ${String(row.at).slice(0, 10)})`))
      if (!report.scheduleKnown) lines.push('Scheduled tasks cannot be listed here, so nothing is deleted until they can.')
      return lines.join('\n')
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'create_bot',
    description: 'Main Bot only. Create a new Bot on the user\'s team. It appears in the sidebar and greets the user.',
    parameters: {
      name: { type: 'string', required: true, description: 'Short display name, e.g. "Researcher" or "Editor"' },
      role: { type: 'string', required: true, description: 'Two-to-four character role label shown under the name' },
      instructions: { type: 'string', required: true, description: 'What this Bot is responsible for and how it should work' },
      brief: { type: 'string', description: 'Why the user wants it, passed to the new Bot as its first context' },
      model: { type: 'string', description: 'Model the Bot runs on, as provider/model or a model id. Only when the user names one; otherwise the team default model from Muse settings, or the model you run on.' },
      effort: { type: 'string', description: 'Thinking level for the model, as list_bot_models shows it. Only when the user names one.' },
      work_dir: WORK_DIR_PARAM,
      section: SECTION_PARAM,
      avatar: AVATAR_PARAM,
    },
    output,
    async execute(args, exec) {
      await rt.load()
      if (!rt.isMain(rt.selfOf(exec.agent?.id))) return 'Only the Main Bot can create Bots. Ask the Main Bot instead.'
      try {
        const avatar = args.avatar ? await readAvatar(String(args.avatar), { baseDir: rt.sessionFolder?.(exec.agent?.session ?? exec.agent), isData: rt.inData }) : undefined
        const workDir = args.work_dir ? await rt.cleanWorkDir(args.work_dir) : undefined
        const name = String(args.name ?? '').trim()
        await rt.approveFolder(exec, { path: workDir, who: { en: `the new Bot ${name}`, zh: `新 Bot ${name} ` } })
        // Without a named model the team's default applies; without one the new Bot
        // takes its creator's: the DSH default may be a provider that has no key, and
        // then the new Bot fails on its first reply.
        const creator = callerBot(exec)
        const served = new Set((await rt.catalog()).filter(entry => entry.needsKey !== true && rt.isLocalAgentRef?.(entry.ref) !== true).map(entry => entry.ref))
        const fallback = [state.prefs.defaultBotModel, creator?.model].find(ref => ref && served.has(ref))
        const model = args.model || fallback
        const modelMode = rt.taskRouting?.autoEnabled && !args.model ? args.effort ? 'manual' : 'auto' : undefined
        const bot = await rt.createBot({
          ...args, avatar: avatar === undefined ? undefined : { image: avatar }, model, modelMode, workDir,
          effort: args.effort, section: args.section, createdBy: creator?.id,
        })
        const alike = similarBotNames(bot)
        const apart = alike.length === 0 ? '' : ` Its name is close to ${alike.join(', ')}: messages and stop requests by name can reach the wrong one, so give them names that tell them apart (update_bot), or tell them apart by section and folder in list_bots.`
        // Feedback 4a7fc9b9: a new Bot set up in a second folder for a drama is told apart the same way as a move.
        const twins = workDir === undefined ? '' : twinsText((await rt.dramaTwins?.(workDir) ?? []).slice(0, 5))
        return `Created ${bot.name}${workDir ? `, working in ${workDir}` : ''}. It is greeting the user now.${apart}${twins}`
      } catch (error) {
        return `Could not create the Bot: ${error.message}`
      }
    },
  }))

  // Feedback 0d21c207: an update_bot that changed the instructions said only "Updated X", so a rewrite that dropped or doubled
  // a part could not be seen. The receipt now gives the length before and after, which paragraphs went and came, and any
  // heading that now appears twice.
  const paragraphsOf = text => String(text ?? '').split(/\n[ \t]*\n/u).map(part => part.trim()).filter(Boolean)
  const preview = part => `"${part.replace(/\s+/gu, ' ').slice(0, 40)}${part.length > 40 ? '…' : ''}"`
  const instructionsChangeText = (before, after) => {
    if ((before ?? '') === (after ?? '')) return ''
    const was = paragraphsOf(before), now = paragraphsOf(after)
    const removed = was.filter(part => !now.includes(part)), added = now.filter(part => !was.includes(part))
    const shown = (label, parts) => parts.length === 0 ? '' : ` ${label} ${parts.length} paragraph${parts.length === 1 ? '' : 's'}: ${parts.slice(0, 4).map(preview).join(', ')}${parts.length > 4 ? ', …' : ''}.`
    const headings = new Map()
    for (const line of String(after ?? '').split('\n')) {
      const heading = line.trim()
      if (/^(\*\*[^*\n]{1,60}\*\*|#{1,6}\s+\S.{0,59})$/u.test(heading)) headings.set(heading, (headings.get(heading) ?? 0) + 1)
    }
    const twice = [...headings].filter(([, count]) => count > 1).map(([heading]) => heading)
    return ` Instructions: ${[...String(before ?? '')].length} → ${[...String(after ?? '')].length} characters.${shown('Removed', removed)}${shown('Added', added)}${twice.length === 0 ? '' : ` Warning: ${twice.length === 1 ? 'this heading appears' : 'these headings appear'} more than once now: ${twice.slice(0, 4).join(', ')}.`}`
  }

  rt.teamTools.push(defineTool({
    name: 'update_bot',
    description: 'Change a Bot\'s name, role, color, profile picture, model, thinking level, progress reporting, working folder, or instructions. Every Bot may change itself; only a Main Bot may change another Bot.',
    parameters: {
      bot: { type: 'string', description: 'Current name of the Bot to change; leave out to change yourself' },
      name: { type: 'string', description: 'New name' },
      role: { type: 'string', description: 'New role label' },
      instructions: { type: 'string', description: 'Replacement instructions: the whole text is replaced. To change one part, use old_text and new_text instead (list_bots with bot and instructions:true reads the current text).' },
      old_text: { type: 'string', description: 'A part of the Bot\'s current instructions to replace, exactly as written; it must occur once. Give new_text with it; do not also give instructions.' },
      new_text: { type: 'string', description: 'What replaces old_text; an empty string deletes it.' },
      color: { type: 'string', description: `One of ${[...COLORS, ...EXTRA_COLORS].join(', ')}` },
      avatar: { ...AVATAR_PARAM, description: `${AVATAR_PARAM.description} An empty string removes the photo and shows the Bot's character again.` },
      model: { type: 'string', description: 'Move the Bot to another model, as provider/model or a model id. It stays on what it runs on: only the user moves a Bot between Muse models and a local agent CLI, or between two CLIs, in its settings.' },
      effort: { type: 'string', description: 'Thinking level for the Bot\'s model, as list_bot_models shows; an empty string returns to the model\'s default' },
      progress: { type: 'string', enum: PROGRESS_MODES, description: 'How often the Bot reports while it works: milestones (the default) gives a line at key points of a long task, final_only reports only when the task is done or blocked. Goal rounds and batch work report only their result either way; failures, decisions for the user and spending are always said at once.' },
      work_dir: { ...WORK_DIR_PARAM, description: `${WORK_DIR_PARAM.description}; an empty string returns it to the team workspace` },
      section: { ...SECTION_PARAM, description: `${SECTION_PARAM.description}; an empty string removes the Bot from its section (Main Bot only)` },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      const caller = rt.botOf(self)
      if (caller === undefined) return 'Only Bots on the team can use update_bot.'
      const bot = args.bot ? rt.findBot(args.bot) : caller
      if (bot === undefined) return `No Bot named ${args.bot}.`
      if (bot.id !== caller.id && !rt.isMain(self)) return 'Only a Main Bot can change another Bot. Leave out bot to change yourself, or ask a Main Bot with message_bot.'
      try {
        const { name: newName, role, color, model, effort, section, progress } = args
        let { instructions } = args
        if (args.old_text !== undefined || args.new_text !== undefined) {
          if (instructions !== undefined) return 'Give either instructions (the whole text) or old_text with new_text (one part), not both. Nothing changed.'
          if (typeof args.old_text !== 'string' || args.old_text === '' || typeof args.new_text !== 'string') return 'old_text (the part to replace, exactly as written) and new_text (what replaces it, empty to delete) go together. Nothing changed.'
          const found = bot.instructions.split(args.old_text).length - 1
          if (found !== 1) return found === 0 ? `old_text is not in ${bot.name}'s current instructions. Read them with list_bots (bot, instructions: true) and copy the part exactly. Nothing changed.` : `old_text occurs ${found} times in ${bot.name}'s instructions; add words around it so it names one place. Nothing changed.`
          instructions = bot.instructions.replace(args.old_text, () => args.new_text)
        }
        const instructionsBefore = bot.instructions
        let image
        if (args.avatar !== undefined) {
          const input = typeof args.avatar === 'string' ? args.avatar.trim() : args.avatar
          image = input === null || input === '' ? null : await readAvatar(String(input), { baseDir: rt.sessionFolder?.(exec.agent?.session ?? exec.agent), isData: rt.inData })
        }
        const moving = typeof args.work_dir === 'string'
        const workDir = moving ? await rt.cleanWorkDir(args.work_dir) : undefined
        if (moving && workDir !== bot.workDir) await rt.approveFolder(exec, { path: workDir, sessions: rt.sessionsOfBot(bot.id), who: { en: bot.name, zh: ` ${bot.name} ` } })
        // The photo rides on the Bot's other avatar fields, as the settings page's upload
        // does: setting one keeps a custom character, and clearing removes only the image.
        // They are read here, after the waits above, so a change made meanwhile stays.
        const avatar = image === undefined ? undefined : { ...rt.botOf(bot.id)?.avatar, image }
        const next = await rt.updateBot(bot.id, { name: newName, role, instructions, color, ...(avatar !== undefined ? { avatar } : {}), ...(model ? { model } : {}), ...(effort === undefined ? {} : { effort }), ...(progress === undefined ? {} : { progress }), ...(section === undefined ? {} : { section }), ...(moving ? { workDir: workDir ?? '' } : {}) }, self, exec.agent?.id)
        const changed = instructionsChangeText(instructionsBefore, next.instructions)
        if (!moving) return `Updated ${next.name}.${changed}`
        const folder = workDir ?? 'the team workspace'
        const empty = next.folderChange?.empty === true ? ` ${folder} is empty: check that it is the right folder before working there.` : ''
        const twins = twinsText(next.folderChange?.twins)
        return bot.id === caller.id ? `Updated ${next.name}. From your next step on, you work in ${folder}.${empty}${twins}${changed}` : `Updated ${next.name}. It now works in ${folder}.${empty}${twins}${changed}`
      } catch (error) {
        return `Could not update the Bot: ${error.message}`
      }
    },
  }))

  // DSH's working_directory changes a Session's folder in place, and the next part starts in
  // the Bot's working folder again. A Bot that changes to a folder outside its working folder
  // sets its working folder instead, with update_bot's checks, and goes on in a fresh part
  // there; a folder inside it only moves this Session there. In a group without a folder of
  // its own the change holds only for that conversation: the Bot's folder, its other groups
  // and its own chat keep theirs (folders.js memberDirs).
  ctx.on('tools/execute', async (exec, next) => {
    // Resolved as DSH gets it, untrimmed, so that both mean the same folder.
    const cd = exec.name === WORKING_DIRECTORY_TOOL && typeof exec.arguments?.cd === 'string' ? exec.arguments.cd : ''
    const session = exec.agent?.session
    if (cd === '' || session === undefined) return next()
    await rt.load()
    const bot = callerBot(exec)
    if (bot === undefined) return next()
    const room = rt.roomOf(rt.groupOwners.get(exec.agent.id)?.roomId)
    const home = rt.workDirOf({ botId: bot.id, roomId: room?.id }) ?? rt.teamFolder()
    const target = await rt.folderAt(rt.sessionFolder(session), cd)
    if (target === undefined || !(await rt.isFolder(target)) || home === undefined || within(target, await rt.real(home))) return next()
    if (room?.workDir) throw new Error(`Every member of "${room.name}" works in ${room.workDir} here, so you stay inside it. The user or a Main Bot can change the group's folder.`)
    const readOnly = rt.readOnly()
    if (readOnly !== undefined) throw new Error(`Your working folder cannot change now: ${readOnly}`)
    // Saved folders are trimmed like typed ones, so such a name would save another folder.
    if (unquote(target) !== target) throw new Error(`${JSON.stringify(target)} cannot be a working folder: its name starts or ends with a space or a quote mark.`)
    const workDir = await rt.workFolder(target)
    if (room !== undefined) {
      // The folder holds only for this group conversation, so only this Session's
      // writes widen; the private-Bot check is the one updateBot would run.
      await rt.checkPrivacyChange(bot, { moving: true, workDir })
      await rt.approveFolder(exec, { path: workDir, sessions: [exec.agent.id], who: { en: bot.name, zh: ` ${bot.name} ` } })
      const result = await next()
      if (result?.isError !== true) {
        ;(room.memberDirs ??= {})[bot.id] = workDir ?? null
        await rt.save()
      }
      return result
    }
    await rt.approveFolder(exec, { path: workDir, sessions: rt.sessionsOfBot(bot.id), who: { en: bot.name, zh: ` ${bot.name} ` } })
    const result = await next()
    if (result?.isError !== true) await rt.updateBot(bot.id, { workDir: workDir ?? '' }, rt.selfOf(exec.agent?.id))
    return result
  })

  rt.teamTools.push(defineTool({
    name: 'list_bot_models',
    description: 'List the models a Bot can run on, as model ids or provider/model refs for create_bot and update_bot. A model in use also lists the thinking levels it serves.',
    parameters: {},
    output,
    async execute() {
      const models = await rt.catalog({ fresh: true })
      if (models.length === 0) return 'No models are configured. Ask the user to add one in Settings → Models.'
      const fallback = rt.defaultRef()
      // Only catalog entries that already carry `reasoning` (models a Bot runs on)
      // show levels; asking every model for its levels would take a call each.
      // A model id offered by several managed routes is listed once, by its id: create_bot and
      // update_bot resolve a bare id to the first offered route.
      const managed = entry => entry.provider.startsWith('muse-cloud-')
      const listed = models.filter((entry, at) => !managed(entry) || (entry.selectable !== false
        && models.findIndex(other => managed(other) && other.selectable !== false && other.id === entry.id) === at))
      return listed.map((entry) => {
        const levels = entry.reasoning?.efforts?.map(effort => effort.id) ?? []
        const thinking = levels.length > 0 ? `, thinking: ${levels.join(', ')}${entry.reasoning.defaultEffort === undefined ? '' : ` (default: ${entry.reasoning.defaultEffort})`}` : ''
        const local = rt.isLocalAgentRef?.(entry.ref) === true ? `, runs on the local agent ${entry.providerName}` : ''
        return `- ${managed(entry) ? entry.id : entry.ref}${entry.name !== entry.id ? ` (${entry.name})` : ''}${local}${entry.input?.includes('image') ? ', reads images' : ''}${entry.ref === fallback ? ', default' : ''}${thinking}${entry.description ? ` — ${entry.description}` : ''}`
      }).join('\n')
    },
  }))

  // Group tools take Bot names as an array, or as one comma-separated string from
  // models that flatten it.
  const nameList = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，、]/) : [])
    .map(item => String(item ?? '').trim()).filter(Boolean)
  const resolveBots = (refs) => {
    const bots = []
    const unknown = []
    for (const ref of nameList(refs)) {
      const bot = rt.findBot(ref)
      if (bot === undefined) unknown.push(ref)
      else if (!bots.includes(bot)) bots.push(bot)
    }
    return { bots, unknown }
  }

  rt.teamTools.push(defineTool({
    name: 'create_group',
    description: 'Main Bot only. Create a group chat with the user and some Bots. You join it as its admin unless you name another member.',
    parameters: {
      members: { type: 'array', required: true, items: { type: 'string' }, description: 'Exact names of the other Bots to add; you are added automatically' },
      name: { type: 'string', description: 'Group name; defaults to the member names' },
      notice: { type: 'string', description: 'Shared instructions every member reads before speaking in this group; at most 2000 characters' },
      admin: { type: 'string', description: 'Member who leads the group; defaults to you' },
      mode: MODE_PARAM,
      section: SECTION_PARAM,
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (!rt.isMain(self)) return 'Only a Main Bot can create group chats. Ask a Main Bot instead.'
      const { bots, unknown } = resolveBots(args.members)
      if (unknown.length > 0) return `No Bot named ${unknown.join(', ')}. Team: ${teamNames()}`
      const admin = args.admin ? rt.findBot(args.admin) : rt.botOf(self)
      if (admin === undefined) return `No Bot named ${args.admin}. Team: ${teamNames()}`
      const members = [...new Set([self, ...bots.map(bot => bot.id), admin.id])]
      try {
        const room = await rt.createRoom({ members, name: args.name, notice: args.notice, mode: args.mode, admin: admin.id, section: args.section, createdBy: self })
        return `Created group "${room.name}" with ${room.members.map(id => rt.botOf(id).name).join(', ')}. ${admin.id === self ? 'You are' : `${admin.name} is`} its admin. It is in the user's sidebar; use post_to_group to start a discussion there.`
      } catch (error) {
        return `Could not create the group: ${error.message}`
      }
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'update_group',
    description: 'Change a group chat: rename it, set its notice, add or remove members, change its admin or reply mode. Main Bots may change any group; a group\'s admin may change its own group.',
    parameters: {
      group: GROUP_REF,
      name: { type: 'string', description: 'New group name; an empty string names it after its members again' },
      notice: { type: 'string', description: 'Replacement notice, the shared instructions every member reads; an empty string clears it; at most 2000 characters' },
      add_members: { type: 'array', items: { type: 'string' }, description: 'Exact names of Bots to add' },
      remove_members: { type: 'array', items: { type: 'string' }, description: 'Exact names of Bots to remove' },
      admin: { type: 'string', description: 'Member to make the admin; "none" leaves the group without one (Main Bots only)' },
      mode: MODE_PARAM,
      work_dir: { ...WORK_DIR_PARAM, description: `${WORK_DIR_PARAM.description}. Every member works there in this group; an empty string lets each member work in its own folder again (Main Bots only)` },
      section: { ...SECTION_PARAM, description: `${SECTION_PARAM.description}; an empty string removes the group from its section (Main Bots only)` },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (rt.botOf(self) === undefined) return 'Only Bots on the team can use update_group.'
      const { room, error } = pickRoom(args.group, self)
      if (error) return error
      const moving = typeof args.work_dir === 'string'
      if (moving && !rt.isMain(self)) return `Only a Main Bot can set the folder of "${room.name}".`
      if (args.section !== undefined && !rt.isMain(self)) return `Only a Main Bot can move "${room.name}" between sidebar sections.`
      const add = resolveBots(args.add_members)
      const remove = resolveBots(args.remove_members)
      const unknown = [...add.unknown, ...remove.unknown]
      if (unknown.length > 0) return `No Bot named ${unknown.join(', ')}. Team: ${teamNames()}`
      let admin
      if (args.admin !== undefined && args.admin !== '') {
        if (/^(none|nobody|null|无|没有)$/i.test(String(args.admin).trim())) admin = null
        else {
          admin = rt.findBot(args.admin)?.id
          if (admin === undefined) return `No Bot named ${args.admin}. Team: ${teamNames()}`
        }
      }
      try {
        const workDir = moving ? await rt.cleanWorkDir(args.work_dir) : undefined
        // A Bot that joins a group with a folder works there from its first turn.
        const joining = add.bots.filter(bot => !room.members.includes(bot.id))
        if (moving && workDir !== room.workDir) {
          const members = [...room.members, ...joining.map(bot => bot.id)]
          await rt.approveFolder(exec, { path: workDir, sessions: members.map(id => room.sessions?.[id]).filter(Boolean), who: { en: `every member of "${room.name}"`, zh: `群聊「${room.name}」的成员` } })
        } else if (joining.length > 0) {
          const names = joining.map(bot => bot.name)
          await rt.approveFolder(exec, { path: room.workDir, sessions: joining.map(bot => room.sessions?.[bot.id]).filter(Boolean), who: { en: names.join(', '), zh: ` ${names.join('、')} ` } })
        }
        const { room: next, changes } = await rt.updateRoom(room.id, {
          name: args.name,
          notice: args.notice,
          mode: args.mode,
          admin,
          add: add.bots.map(bot => bot.id),
          remove: remove.bots.map(bot => bot.id),
          ...(args.section === undefined ? {} : { section: args.section }),
          ...(moving ? { workDir: workDir ?? '' } : {}),
        }, self)
        return changes.length === 0 ? `Nothing changed in "${next.name}".` : `Updated "${next.name}": ${changes.join('; ')}.`
      } catch (failure) {
        return `Could not update "${room.name}": ${failure.message}`
      }
    },
  }))

  // The shared to-do list of a group: open items first, then done ones, each with the
  // short id the check and remove actions take. Ids are UUIDs, and the first eight
  // characters are what the list shows; a prefix is accepted when it names exactly one item.
  const todoCount = (room) => {
    const todos = room.todos ?? []
    const open = todos.filter(item => item.done !== true).length
    return { todos, open, done: todos.length - open }
  }
  const todoLines = (room) => {
    const { todos, open, done } = todoCount(room)
    if (todos.length === 0) return `The shared to-do list of "${room.name}" is empty. Add one with action "add".`
    const order = [...todos].sort((a, b) => Number(a.done === true) - Number(b.done === true) || (a.createdAt ?? 0) - (b.createdAt ?? 0))
    return [
      `Shared to-do list of "${room.name}" (${open} open, ${done} done):`,
      ...order.map(item => `- [${item.done === true ? 'x' : ' '}] ${item.text} (todo ${item.id.slice(0, 8)})`),
    ].join('\n')
  }
  const findTodo = (room, ref) => {
    const wanted = String(ref ?? '').trim()
    if (wanted === '') return { error: 'Which to-do? Pass the id from the list.' }
    const exact = (room.todos ?? []).find(item => item.id === wanted)
    if (exact !== undefined) return { todo: exact }
    const matches = (room.todos ?? []).filter(item => item.id.startsWith(wanted))
    if (matches.length === 1) return { todo: matches[0] }
    if (matches.length > 1) return { error: `Several to-dos start with "${wanted}". Use a longer id.` }
    return { error: `No to-do with id "${wanted}" on the list.` }
  }

  rt.teamTools.push(defineTool({
    name: 'group_todo',
    description: 'The shared to-do list of a group chat. Every member reads and changes the same list, and the user sees it in the group\'s details. List it, add one item, tick an item done or not done, remove one item, or clear the completed items. The list holds at most 100 items; when it is full, remove an item or clear completed ones before adding. Nothing is dropped on its own. Add, remove, or clear only what the user asked for.',
    parameters: {
      group: GROUP_REF,
      action: {
        type: 'string',
        enum: ['list', 'add', 'check', 'remove', 'clear'],
        required: true,
        description: '"list" reads the list; "add" adds one item with text; "check" ticks one item by id, or unticks it with done: false; "remove" deletes one item by id; "clear" deletes every completed item',
      },
      text: { type: 'string', description: 'The to-do item, one line, at most 200 characters (action "add")' },
      id: { type: 'string', description: 'The to-do id from the list, or its first characters (action "check" or "remove")' },
      done: { type: 'boolean', description: 'true ticks the item, false unticks it; defaults to true (action "check")' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (rt.botOf(self) === undefined) return 'Only Bots on the team can use a group to-do list.'
      const { room, error } = pickRoom(args.group, self)
      if (error) return error
      const action = String(args.action ?? '').trim()
      if (action === 'list') return todoLines(room)
      try {
        if (action === 'add') {
          const item = await rt.addRoomTodo(room.id, args.text, self)
          const { open } = todoCount(room)
          return `Added "${item.text}" to the shared to-do list of "${room.name}" (${open} open, todo ${item.id.slice(0, 8)}).`
        }
        if (action === 'check') {
          const found = findTodo(room, args.id)
          if (found.error) return found.error
          const item = await rt.setRoomTodoDone(room.id, found.todo.id, args.done === undefined ? true : args.done === true, self)
          const { open } = todoCount(room)
          return `${item.done === true ? 'Ticked' : 'Unticked'} "${item.text}" (${open} open).`
        }
        if (action === 'remove') {
          const found = findTodo(room, args.id)
          if (found.error) return found.error
          const item = await rt.removeRoomTodo(room.id, found.todo.id)
          const { open } = todoCount(room)
          return `Removed "${item.text}" from the shared to-do list of "${room.name}" (${open} open).`
        }
        if (action === 'clear') {
          const removed = await rt.clearDoneRoomTodos(room.id)
          const { open } = todoCount(room)
          if (removed.length === 0) return `No completed to-dos to clear on "${room.name}" (${open} open).`
          const noun = removed.length === 1 ? 'to-do' : 'to-dos'
          return `Cleared ${removed.length} completed ${noun} from "${room.name}" (${open} open).`
        }
        return 'Use action "list", "add", "check", "remove" or "clear".'
      } catch (failure) {
        return `Could not change the to-do list of "${room.name}": ${failure.message}`
      }
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'delete_group',
    description: 'Main Bot only. Delete a group chat; its history is archived. Only when the user asks.',
    parameters: { group: GROUP_REF },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (!rt.isMain(self)) return 'Only a Main Bot can delete group chats.'
      const { room, error } = pickRoom(args.group, self)
      if (error) return error
      if (rt.roomBusy(room.id)) return `"${room.name}" is in the middle of a round. Delete it after the round ends.`
      await rt.deleteRoom(room.id)
      return `Deleted "${room.name}". Its history is archived.`
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'post_to_group',
    description: 'Post a message into a group chat as yourself. A Main Bot may post into any group, any other Bot into a group it is in. A Main Bot\'s or the group admin\'s post starts a round: members reply in the group, where the user reads them. Another member\'s post calls only the members it names with "@Name"; without one it is only written into the group.',
    parameters: {
      group: GROUP_REF,
      message: { type: 'string', required: true, description: 'What to say; write "@Name" to choose who answers, and a name without "@" to only mention a member' },
      report_back: { type: 'boolean', description: 'Also send the members\' replies back to you as a new message when the round ends' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      const sender = rt.botOf(self)
      if (sender === undefined) return 'Only Bots on the team can use post_to_group.'
      const { room, error } = pickRoom(args.group, self)
      if (error) return error
      // An ordinary member's post calls only the members it names (openingSpeakers).
      const member = !rt.isMain(self) && !rt.isAdminOf(room, self)
      const info = rt.live.get(exec.agent?.id)?.info
      if (info?.role === 'room' && info.roomId === room.id) return `You are speaking in "${room.name}" right now. Write your message as your reply instead.`
      const folder = rt.sessionFolder?.(exec.agent?.session ?? exec.agent)
      const text = absoluteLinks(String(args.message ?? '').trim(), folder)
      if (text === '') return 'Write a message to post.'
      // Counted on the whole message. A post past MESSAGE_INLINE_MAX keeps only its
      // first LONG_HEAD characters, and the round reads this list instead of that text.
      const spans = mentionSpans(text, room.members.map(rt.botOf).filter(Boolean))
      const named = []
      for (const span of spans) {
        if (span.bot && span.bot.id !== self && !named.includes(span.bot.id)) named.push(span.bot.id)
      }
      const mentions = { ids: named, all: spans.some(span => span.all === true) }
      const reportBack = args.report_back === true
      if (member && reportBack && named.length === 0) {
        return 'Nobody would answer: your post only calls the members you name. Write "@Name" for each member who should answer, or post without report_back.'
      }
      const long = await rt.attachLong(text, `Post from ${sender.name}.txt`)
      if (long === undefined) return tooLong(text)
      // Replies the poster waits for, while it works on what a Bot asked it for, are
      // work handed on for that request (handoffs.js).
      const work = reportBack ? worksOf(exec).find(id => rt.ownsWork(self, id)) : undefined
      const sub = work === undefined ? undefined : randomUUID()
      if (sub !== undefined) rt.openWork(sub, { from: self, room: room.id, parent: work })
      const missingFiles = folder === undefined ? [] : missingFileRefs(text, folder)
      const claims = missingFiles.length > 0 ? { missingFiles } : undefined
      try {
        // A post that wants the replies names the conversation it was written
        // from, so the report comes back there instead of the own chat.
        await rt.postToRoom(room, sender, long.text, { mentions, ...(claims ? { claims } : {}), ...(reportBack ? { reportBack: true, ...callerRoom(exec) } : {}), ...(member ? { member: true } : {}), ...(sub ? { sub } : {}), ...(long.length ? { length: long.length } : {}) }, long.files)
      } catch (failure) {
        if (sub !== undefined) rt.dropWork(sub)
        return `Could not post in "${room.name}": ${failure.message}`
      }
      if (member && named.length === 0) return `Posted in "${room.name}", where the user and its members read it. Nobody answers it: your post only calls the members you name with @Name.`
      if (named.length > 0) {
        const turn = turnOf(exec)
        const earlier = calledInPosts.get(exec.agent?.id)
        const calls = new Map(earlier !== undefined && earlier.turn === turn ? earlier.calls : [])
        for (const id of named) calls.set(id, room.name)
        calledInPosts.set(exec.agent?.id, { turn, calls })
      }
      const asker = sub === undefined ? undefined : rt.botOf(state.works[work]?.from)?.name
      const waits = asker ? ` End your turn when you have handed on everything: the replies bring you back to this work, and your answer goes to ${asker} once all of it is back.` : ''
      return `Posted in "${room.name}". Members reply there, where the user reads them${reportBack ? '; their replies also come back to you as a new message when the round ends' : ', and nothing comes back to you'}.${waits}`
    },
  }))

  rt.teamTools.push(defineTool({
    name: 'ask_user',
    description: 'Show the user a short multiple-choice question card in the chat (the user can also type their own answer). With then "wait" (the default) calling it ends your turn, and the answer arrives as the user\'s next message. With then "continue" your turn goes on, the card stays open until the user answers it or you take it back with withdraw_card, and the answer arrives as a new message whenever the user gives it. One question card can be open in a chat at a time.',
    parameters: {
      question: { type: 'string', required: true, description: 'One short question' },
      options: {
        type: 'array',
        required: true,
        description: 'Two to four answers. Each is { "label": "…", "description": "…" } with description optional, or just the label as a string: [{ "label": "Write the draft", "description": "Start from the outline" }, { "label": "Revise the outline" }] and ["Write the draft", "Revise the outline"] both work. show_view options take the same { label, description } objects.',
        items: {
          oneOf: [
            { type: 'string', description: 'Short answer shown on the option' },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                label: { type: 'string', required: true, description: 'Short answer shown on the option' },
                description: { type: 'string', description: 'Optional one-line explanation under the label' },
              },
            },
          ],
        },
      },
      detail: { type: 'string', description: 'Optional one-line context shown under the question' },
      multiSelect: { type: 'boolean', description: 'Allow choosing several options' },
      allowCustom: { type: 'boolean', description: 'Also offer a field for an answer in the user\'s own words' },
      then: { type: 'string', enum: ['wait', 'continue'], description: '"wait" (the default) ends your turn here; "continue" keeps your turn going while the card stays open' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const id = exec.agent?.id
      if (rt.groupOwners.has(id)) return 'Question cards only work in your own chat. In a group, ask in your message instead.'
      const open = rt.own(state.questions, id)
      if (open !== undefined) return `A question card is still open in this chat: "${open.question}". Take it back with withdraw_card before asking another, or wait for its answer.`
      if (!rt.chatOwners.has(id)) return `Only Bots on the team can use ask_user. Use ${BLOCKING_QUESTION_TOOL} if it is available in this session, or ask the user in your reply.`
      const options = (Array.isArray(args.options) ? args.options : [])
        .map(option => (typeof option === 'string' ? { label: option } : option ?? {}))
        .map(option => ({
          label: String(option.label ?? '').trim(),
          ...(option.description ? { description: String(option.description).trim() } : {}),
        }))
        .filter(option => option.label !== '')
        .slice(0, 6)
      if (options.length === 0) return 'Give at least one option.'
      state.questions[id] = {
        id: randomUUID(),
        ...(exec.callId ? { callId: exec.callId } : {}),
        question: String(args.question ?? '').trim(),
        ...(args.detail ? { detail: String(args.detail).trim() } : {}),
        options,
        multiSelect: args.multiSelect === true,
        ...(args.allowCustom === true ? { allowCustom: true } : {}),
        // A question the Bot carries on past stays open through the user's other messages; its answer is late.
        ...(args.then === 'continue' ? { then: 'continue', movedOn: true } : {}),
        askedAt: Date.now(),
      }
      await rt.save()
      rt.cardShown?.(id, 'question', state.questions[id].question)
      if (args.then === 'continue') return 'The card is on screen and stays open while you go on; the user\'s answer arrives as a new message when they give it.'
      exec.concludeTurn?.()
      return 'The card is on screen; the user\'s answer arrives as their next message.'
    },
  }))

  // A Bot takes back its own unanswered cards when they no longer apply, as the user's
  // dismiss does: each closes read-only in the chat and stops counting as a wait.
  rt.teamTools.push(defineTool({
    name: 'withdraw_card',
    description: 'Take back your own unanswered ask_user or show_view card when it no longer applies (the user answered in a message, the plan changed, or a newer card replaces it). The card stays in the chat, closed, and no longer counts as waiting for the user.',
    parameters: {
      kind: { type: 'string', enum: ['question', 'view', 'all'], description: '"question" for an ask_user card, "view" for a show_view card, "all" (the default) for both' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const bot = callerBot(exec)
      if (bot === undefined || rt.groupOwners.has(exec.agent?.id)) return 'Only a Bot in its own chat has cards to take back.'
      const kinds = args.kind === 'question' ? ['question'] : args.kind === 'view' ? ['view'] : ['question', 'view']
      let closed = 0
      for (const sessionId of ownChatSessions(bot)) {
        for (const kind of kinds) {
          const table = kind === 'question' ? state.questions : state.views
          const card = rt.own(table ?? {}, sessionId)
          if (card === undefined) continue
          rt.closeCard(sessionId, card, 'withdrawn')
          delete table[sessionId]
          closed += 1
        }
      }
      if (closed === 0) return 'You have no unanswered card to take back.'
      await rt.save()
      return closed === 1 ? 'The card is closed.' : `${closed} cards are closed.`
    },
  }))

  // Scoped per Bot session, not global: another plugin's global show_view serves
  // the sessions ds-bot does not own, while this one shadows it inside them.
  rt.teamTools.push(defineTool({
    name: 'show_view',
    description: `${showViewDescription({ where: 'your own chat' })} ${viewWaitNote(rt.config?.scheduleViewHoldMinutes)}`,
    parameters: showViewParameters,
    output,
    async execute(args, exec) {
      await rt.load()
      const id = exec.agent?.id
      if (rt.groupOwners.has(id)) return 'View cards only work in your own chat. In a group, ask in your message instead.'
      if (!rt.chatOwners.has(id)) return `Only Bots on the team can use show_view. Use ${BLOCKING_QUESTION_TOOL} if it is available in this session, or ask the user in your reply.`
      const checked = checkShownView(args.title, args.view)
      if (checked.error !== undefined) return checked.error
      const title = checked.title
      const view = checked.view
      if (!checked.interactive && args.await_reply === true) return 'This view has nothing to submit; call show_view with await_reply: false.'
      if (checked.interactive && args.await_reply === false) return 'This view has controls to submit, so it waits for the user\'s answer; call show_view without await_reply: false.'
      const awaitReply = args.await_reply ?? checked.interactive
      if (!awaitReply) return 'The view is on screen.'
      const open = rt.own(state.views, id)
      if (open !== undefined) rt.closeCard(id, open, 'superseded')
      state.views[id] = {
        id: randomUUID(),
        ...(exec.callId ? { callId: exec.callId } : {}),
        title,
        view,
        askedAt: Date.now(),
      }
      await rt.save()
      rt.cardShown?.(id, 'view', title)
      exec.concludeTurn?.()
      return 'The view is on screen; the user\'s answer arrives as their next message.'
    },
  }))

  // The team tools live in each Session's own scope, never in the global layer:
  // a Bot's chat and a member's group Session get all of them, a group's own
  // Session gets only its relay, and a Session ds-bot does not own gets none —
  // so they never appear in a plain dsh conversation, and another plugin's
  // same-named global tool can neither collide with them at boot nor shadow
  // them inside these Sessions. What is scoped onto a Session is kept by its
  // disposers and goes with the ownership: indexSessions (store.js) runs
  // syncScopedTools on every save and adopt, so a deleted Bot's adopted
  // Session, a member who left, or a deleted group shows the plain dsh surface
  // again — and the unload effect lifts whatever is left. The same sync scopes
  // the live Agents back: a reload lifts their scope while they are still
  // live, and agent/created does not fire for them again, so without the walk
  // their next request would come without the team tools.
  /** @type {Map<string, {agent: any, relay: boolean, tools: boolean, restricted: boolean, filtered: boolean, disposers: Array<() => void>, unlisted: Set<string>}>} */
  const scoped = new Map()
  const unscope = (id) => {
    const held = scoped.get(id)
    if (held === undefined) return
    scoped.delete(id)
    for (const dispose of held.disposers) {
      try {
        dispose()
      } catch (error) {
        rt.warn('ds-bot: a scoped tool of %s was not removed: %s', id, error)
      }
    }
  }
  const syncScopedTools = () => {
    // unscope() deletes as it goes, which a Map keys iterator takes in stride.
    for (const id of scoped.keys()) {
      if (!rt.isBotSession(id) && rt.roomOf(id) === undefined) unscope(id)
    }
    // A reload lifts the scope of Agents that are still live, and an adopted
    // file can newly own one that already runs: scope each live Agent the team
    // owns before its next request. hideBotUnusedTools does nothing for a
    // Session that stays unowned, and nothing twice for one already scoped.
    for (const agent of ctx.get?.('agents')?.list?.() ?? []) hideBotUnusedTools(agent)
  }
  ctx.effect(() => () => { for (const id of scoped.keys()) unscope(id) }, 'ds-bot: scoped team tools')

  // A wanted Session whose Agent cannot take scoped tools yet is warned about
  // once; held.tools stays unset, so the next step's check tries again.
  const registerless = new WeakSet()
  const shareBotTools = (agent) => {
    if (agent === undefined) return
    const id = agent.session?.id
    const owns = rt.isBotSession(id)
    const relayOnly = !owns && rt.roomOf(id) !== undefined
    const wanted = owns || relayOnly
    let held = scoped.get(id)
    // The local-agent tools (the CLI permission bridge) join the scope only of
    // a Bot whose route is a local agent; they are not in rt.teamTools. A Bot
    // can move onto or off a local route after its Agent exists.
    const self = owns ? rt.botOf(rt.selfOf(id)) : undefined
    const localBot = rt.isLocalAgentSession?.(id) === true
    const routingBot = rt.taskRouting !== undefined && rt.isMain(self?.id) && !rt.groupOwners.has(id)
    // Muse: company data is offered to a Main Bot's own chat, where the account service has it.
    const companyBot = rt.companyOffered?.() === true && rt.isMain(self?.id) && !rt.groupOwners.has(id)
    const available = def => (!relayOnly || def.name === 'group_relay') && (routingBot || def.name !== 'list_bot_model_cards')
    // A Session that left the team, a scope of the wrong kind, a fresh Agent
    // for one Session, or a Bot that changed between a local route and a model
    // all start over; a wanted scope is registered again below.
    if (held !== undefined && (!wanted || held.agent !== agent || held.relay !== relayOnly || (held.tools === true && (held.local !== localBot || held.routing !== routingBot || held.company !== companyBot)))) {
      unscope(id)
      held = undefined
    }
    if (!wanted) return
    // A live Agent can be scoped while the modules that add tools are still installing:
    // loading the plugin again walks the live Agents from the load the memory module
    // starts, and the tools added after it (memory, secrets, connectors) would never
    // join that scope. Register what it is missing, so the next request is whole.
    if (held?.tools === true) {
      for (const def of [...rt.teamTools, ...(localBot ? (rt.localAgentTools ?? []) : []), ...(companyBot ? (rt.companyTools ?? []) : [])]) {
        if (!available(def)) continue
        if (held.added?.has(def.name) === true) continue
        try {
          const dispose = agent.ctx.tools.register(def)
          if (typeof dispose === 'function') {
            ;(held.toolLifts ??= new Map()).set(def.name, dispose)
            held.disposers.push(dispose)
          }
          // Recorded only once the Agent took it: one that failed is tried again at
          // the next assemble, so a reload cannot leave that tool out for good.
          ;(held.added ??= new Set()).add(def.name)
          held.unlisted.add(def.name)
        } catch (error) {
          // An Agent DSH is closing takes no tools.
          if (inactiveContext(error)) return
          // A name the replaced plugin's scope still holds reads as already
          // registered. It is left out of `added`, so the next assemble tries again
          // once that scope is released, and it is not reported as a new failure.
          if (/already registered/i.test(String(error?.message ?? error))) continue
          if (held.missed?.has(def.name) === true) continue
          ;(held.missed ??= new Set()).add(def.name)
          rt.warn('ds-bot: team tool %s not added to %s: %s', def.name, id, error)
        }
      }
      return
    }
    if (typeof agent.ctx?.tools?.register !== 'function') {
      if (!registerless.has(agent)) {
        registerless.add(agent)
        rt.warn('ds-bot: %s needs the team tools but its Agent cannot register them yet', id)
      }
      return
    }
    const disposers = []
    const failed = []
    const registered = []
    for (const def of [...rt.teamTools, ...(localBot ? (rt.localAgentTools ?? []) : []), ...(companyBot ? (rt.companyTools ?? []) : [])]) {
      if (!available(def)) continue
      try {
        const dispose = agent.ctx.tools.register(def)
        if (typeof dispose === 'function') {
          disposers.push(dispose)
          ;(held ??= { relay: relayOnly, tools: false, restricted: false, filtered: false, disposers: [], unlisted: new Set() }).toolLifts ??= new Map()
          held.toolLifts.set(def.name, dispose)
        }
        registered.push(def.name)
      } catch (error) {
        // An Agent DSH is closing takes no tools and is not scoped; the next Agent of
        // its Session is.
        if (inactiveContext(error)) {
          for (const dispose of disposers) { try { dispose() } catch { /* went with the Agent */ } }
          return
        }
        // A tool another plugin already scoped onto this agent stays missing
        // rather than stopping the team; the rest still land.
        failed.push(`${def.name}: ${error.message ?? error}`)
      }
    }
    held ??= { relay: relayOnly, tools: false, restricted: false, filtered: false, disposers: [], unlisted: new Set() }
    held.agent = agent
    held.relay = relayOnly
    held.tools = true
    held.local = localBot
    held.routing = routingBot
    held.company = companyBot
    held.disposers.push(...disposers)
    held.added = new Set(registered)
    scoped.set(id, held)
    // A scope made outside creation never reached a collected tool list; the
    // assemble adds the pending names to the step's list once, then clears them.
    for (const name of registered) held.unlisted.add(name)
    if (failed.length > 0) rt.warn('ds-bot: team tools not served to %s: %s', id, failed.join('; '))
  }

  // The standard preset registers `subagent` (model selection) in each Agent's own
  // scope, where restrict() and a same-name section cannot reach it, so the Bot's
  // assembly drops the hidden tools and their guidance instead. restrict still
  // masks what it can, so lookup and execution stay aligned, and the guard
  // refuses calls. The assembly filter goes on every Bot Session whether or not
  // the tools are served yet: subagent's own agent/created listener can run
  // after this one.
  const filterBotAssembly = (agent, held) => {
    if (held.filtered === true || typeof agent.ctx?.on !== 'function') return
    let dispose
    try {
      dispose = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
        const assembled = await next()
        // DSH 0.2.2 adds the tool list after this waterfall (#814), so only an
        // older assembly still carries tools to drop here.
        return {
          ...assembled,
          ...Array.isArray(assembled.tools) ? { tools: assembled.tools.filter(tool => !HIDDEN_TOOLS.includes(tool.name)) } : {},
          sections: assembled.sections.filter(section => !HIDDEN_SECTIONS.has(section.name)),
        }
      })
    } catch (error) {
      // An Agent DSH is closing assembles no more requests; a message delivered to it
      // goes on without the filter.
      if (inactiveContext(error)) return
      throw error
    }
    held.filtered = true
    if (typeof dispose === 'function') held.disposers.push(dispose)
  }

  // Tools joined after the first scoping (mail tools appear when the first
  // account is added) register into every held Agent and are offered once.
  const addTeamTool = (def) => {
    if (rt.teamTools.some(tool => tool.name === def.name)) return
    rt.teamTools.push(def)
    for (const held of scoped.values()) {
      if (held.relay || typeof held.agent?.ctx?.tools?.register !== 'function') continue
      try {
        const dispose = held.agent.ctx.tools.register(def)
        if (typeof dispose === 'function') held.disposers.push(dispose)
        ;(held.added ??= new Set()).add(def.name)
        held.unlisted.add(def.name)
      } catch { /* an agent that refuses it simply lacks the tool */ }
    }
  }
  const removeTeamTool = (name) => {
    const at = rt.teamTools.findIndex(tool => tool.name === name)
    if (at !== -1) rt.teamTools.splice(at, 1)
    // Scoped registrations already handed out are disposed by name.
    for (const held of scoped.values()) {
      held.toolLifts?.get(name)?.()
      held.toolLifts?.delete(name)
      held.added?.delete(name)
      held.unlisted.delete(name)
    }
  }

  // Per-Bot connector switches (state.connectors[id].offFor): deny the served
  // tools matching each off connector's prefix. Re-applied on tools/change.
  const maskConnectorTools = (agent, held) => {
    if (typeof agent.ctx?.tools?.restrict !== 'function' || typeof ctx.tools?.schemas !== 'function') return
    const botId = rt.selfOf(agent.session?.id)
    const prefixes = rt.connectorOffFor?.(botId) ?? []
    // Taking the served schemas is the expensive part: every schema is walked when the
    // tool scope is taken, and most Bots have no connector off.
    if (prefixes.length === 0 && (held.connectorLifts?.length ?? 0) === 0 && (held.connectorDenied?.size ?? 0) === 0) return
    // schemas(agent) omits tools our current mask already hid. Keep those names
    // while computing the next mask, or the next tools/change would lift it.
    const served = new Set([...ctx.tools.schemas(agent).map(schema => schema.name), ...(held.connectorDenied ?? [])])
    // One restrict() per connector: one per tool would take the scope once for each.
    // A tool two prefixes match is denied once, by the first prefix that names it.
    const deny = new Set()
    const groups = []
    for (const prefix of prefixes) {
      const names = [...served].filter(name => !deny.has(name) && name.startsWith(prefix))
      if (names.length === 0) continue
      groups.push(names)
      for (const name of names) deny.add(name)
    }
    const before = held.connectorDenied ?? new Set()
    if (deny.size === before.size && [...deny].every(name => before.has(name))) return
    for (const lift of held.connectorLifts ?? []) { try { lift() } catch { /* already lifted */ } }
    held.connectorLifts = []
    held.connectorDenied = deny
    for (const names of groups) {
      try {
        const lift = agent.ctx.tools.restrict({ deny: names })
        if (typeof lift === 'function') held.connectorLifts.push(lift)
      } catch {
        // A name in the Agent's own scope fails the whole list (restrict() masks
        // inherited tools only), so mask the rest one at a time.
        for (const name of names) {
          try {
            const lift = agent.ctx.tools.restrict({ deny: [name] })
            if (typeof lift === 'function') held.connectorLifts.push(lift)
          } catch { /* a scoped name cannot be restricted; connectors are global */ }
        }
      }
    }
  }
  const reapplyToolMasks = () => {
    for (const held of scoped.values()) {
      if (held.agent === undefined) continue
      try { maskConnectorTools(held.agent, held) } catch (error) { rt.warn('ds-bot: connector mask failed: %s', error) }
    }
  }

  // restrict() throws on a name this profile does not serve.
  const maskHiddenTools = (agent, held, served) => {
    const groups = HIDDEN_TOOL_GROUPS.map(group => group.filter(name => served.has(name))).filter(group => group.length > 0)
    if (groups.length === 0) return
    // Marked after one attempt even when a group fails, so a profile that can
    // never mask it is not re-masked on every resolve.
    held.restricted = true
    for (const deny of groups) {
      try {
        const lift = agent.ctx.tools.restrict({ deny })
        if (typeof lift === 'function') held.disposers.push(lift)
      } catch {
        // A name in the Agent's own scope fails the whole list (restrict() masks
        // inherited tools only), so mask the rest one at a time; what stays is
        // covered by the assembly filter and the guard.
        for (const name of deny) {
          try {
            const lift = agent.ctx.tools.restrict({ deny: [name] })
            if (typeof lift === 'function') held.disposers.push(lift)
          } catch {
            // Expected for names in the Agent's own scope.
          }
        }
      }
    }
  }

  // dsh's own question tool holds the turn open until the user answers, and every
  // message from another Bot or a group round queues behind it. Bot Sessions ask
  // through ask_user instead, so it is taken out of their tool list, as are the goal
  // and delegation tools. The restricts are kept with the Session's scope, so they
  // lift with it.
  const hideBotUnusedTools = (agent) => {
    shareBotTools(agent)
    const id = agent?.session?.id
    // The shell shadows go with the scope, so a reload or a Session that leaves
    // the team lifts them like the rest, and the Agent can be scoped again.
    const shadows = rt.shadowShells?.(agent) ?? []
    if (shadows.length > 0) {
      const held = scoped.get(id) ?? { relay: false, tools: false, restricted: false, filtered: false, disposers: [], unlisted: new Set() }
      held.agent = agent
      held.disposers.push(...shadows)
      scoped.set(id, held)
    }
    if (agent === undefined || !rt.isBotSession(id)) return
    const held = scoped.get(id) ?? { relay: false, tools: false, restricted: false, filtered: false, disposers: [], unlisted: new Set() }
    held.agent = agent
    scoped.set(id, held)
    filterBotAssembly(agent, held)
    if (held.restricted !== true && typeof agent.ctx?.tools?.restrict === 'function') {
      maskHiddenTools(agent, held, new Set(ctx.tools.schemas(agent).map(schema => schema.name)))
    }
    maskConnectorTools(agent, held)
  }
  ctx.on('tools/change', () => reapplyToolMasks())
  // A new Bot, part, or group Session gets its Agent before ds-bot records it, so the
  // recording path resolves it again once the session is known as a Bot's; meanwhile
  // the guard refuses the question and delegation tools in any Bot Session, and a
  // goal made there is blocked.
  ctx.tools.guard((exec) => {
    if (!rt.isBotSession(exec.agent?.id)) return undefined
    if (exec.name === BLOCKING_QUESTION_TOOL) return `Bots cannot use ${BLOCKING_QUESTION_TOOL}. Ask with ask_user in your own chat, or ask in your reply.`
    const target = exec.arguments?.target
    if (SCHEDULE_TARGET_TOOLS.includes(exec.name) && target !== undefined && target !== 'this_session') return SCHEDULE_TARGET_REFUSAL
    return DELEGATION_TOOLS.includes(exec.name) ? DELEGATION_REFUSAL : undefined
  })
  // Creation waits for this listener, so the Agent's first step already lacks the tool.
  ctx.on('agent/created', async ({ agent }) => {
    try {
      await rt.load()
      hideBotUnusedTools(agent)
      // Creation runs before the first step collects the tool list, so the
      // names just registered will already be in it; nothing stays pending.
      scoped.get(agent?.session?.id)?.unlisted?.clear()
    } catch (error) {
      rt.warn('ds-bot: hiding %s on agent/created failed: %s', HIDDEN_TOOLS.join(', '), error)
    }
  })

  // A live Agent the creation path missed — after a restart, agent/created may
  // run before this plugin's listeners are back — is scoped by the load or
  // here, before the step's request. The request's tool list was collected
  // before this waterfall, so names scoped since are added now: a same-named
  // global entry is replaced by the scoped schema, and a PTC list that reaches
  // team tools through run_code is left alone.
  ctx.on('system-prompt/assemble', async function scopeTeamTools(_assembly, context, next) {
    const agent = context.agent
    if (agent === undefined) return next()
    try {
      await rt.load()
      hideBotUnusedTools(agent)
    } catch (error) {
      rt.warn('ds-bot: scoping the tools of %s failed: %s', agent.session?.id ?? agent.id, error)
    }
    const assembled = await next()
    const held = scoped.get(agent.session?.id)
    if (held?.unlisted === undefined || held.unlisted.size === 0) return assembled
    // DSH 0.2.2 collects the scoped tools itself after this waterfall (#814).
    if (!Array.isArray(assembled.tools)) {
      held.unlisted.clear()
      return assembled
    }
    const pending = [...held.unlisted]
    // Cleared whatever happens below: the names are offered once, not on
    // every step.
    held.unlisted.clear()
    if ((assembled.tools ?? []).some(tool => tool.name === 'run_code')) return assembled
    if (typeof ctx.tools?.schemas !== 'function') return assembled
    try {
      const wanted = new Set(pending)
      const current = new Map(ctx.tools.schemas(agent).filter(schema => wanted.has(schema.name)).map(schema => [schema.name, schema]))
      let changed = false
      const tools = (assembled.tools ?? []).map((tool) => {
        const schema = current.get(tool.name)
        if (schema === undefined) return tool
        changed = true
        return schema
      })
      const present = new Set((assembled.tools ?? []).map(tool => tool.name))
      for (const name of pending) {
        if (present.has(name) || !current.has(name)) continue
        changed = true
        tools.push(current.get(name))
      }
      return changed ? { ...assembled, tools } : assembled
    } catch (error) {
      rt.warn('ds-bot: listing the scoped tools of %s failed: %s', agent.session?.id ?? agent.id, error)
      return assembled
    }
  })

  // DSH adds tools after system-prompt/assemble. Transform the final request through
  // its documented LLM waterfall; next() cannot accept replacement options.
  const plainSchemas = new WeakMap()
  ctx.on('llm/stream', function plainConnectorSchemas(options, next) {
    if (!Array.isArray(options.tools)) return next()
    let changed = false
    const tools = options.tools.map((tool) => {
      if (!tool.name?.startsWith('mcp__') || tool.parameters === undefined) return tool
      let entry = plainSchemas.get(tool.parameters)
      if (entry === undefined) {
        const plain = plainToolSchema(tool.parameters)
        entry = { plain, same: JSON.stringify(plain) === JSON.stringify(tool.parameters) }
        plainSchemas.set(tool.parameters, entry)
        plainSchemas.set(plain, { plain, same: true })
      }
      if (entry.same) return tool
      changed = true
      return { ...tool, parameters: entry.plain }
    })
    return changed ? ctx.llm.stream({ ...options, tools }) : next()
  })

  // The /goal command stays open in every Session, so a goal started in a Bot chat or a
  // group is blocked at once; DSH's round driver then starts no round for it.
  let goals = null
  const attachGoals = (sub) => {
    const own = sub.goals
    goals = own
    sub.effect(() => () => { if (goals === own) goals = null }, 'ds-bot: goal service')
  }
  if (typeof ctx.inject === 'function') ctx.inject(['goals'], attachGoals)
  else if (ctx.get?.('goals') !== undefined) attachGoals({ goals: ctx.get('goals'), effect: (execute, label) => ctx.effect(execute, label) })
  const blockGoal = async (sessionId) => {
    const service = goals
    if (service === null) return
    try {
      const agent = await rt.resolveAgent(sessionId)
      const goal = service.get(agent)
      if (goal?.phase !== 'active') return
      service.block(agent, { id: goal.id, revision: goal.revision }, { code: 'not-supported', message: GOAL_REFUSAL })
    } catch (error) {
      rt.warn('ds-bot: blocking the goal in %s failed: %s', sessionId, error)
    }
  }
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'goal/change' || event.data?.goal?.phase !== 'active') return
    const id = session?.id
    if (!rt.isBotSession(id) && rt.roomOf(id) === undefined) return
    // block() appends to the same log, so it waits until every listener has seen this change.
    setTimeout(() => void blockGoal(id), 0)
  })

  // Config `capabilitySkillWrites`: `bots` (the default) lets a Bot change skills with the four capability tools; `owner` leaves
  // skills to the owner's pages and the owner API, so those tools refuse anything that is a skill or a pack that lists one.
  // The Bot's own learning (`host/learning.js`) saves a skill only after the user approves its card and is not one of these tools.
  const skillWrites = rt.config?.capabilitySkillWrites ?? 'bots'
  if (!['bots', 'owner'].includes(skillWrites)) throw new Error(`ds-bot: capabilitySkillWrites must be one of bots, owner, not ${skillWrites}`)
  const SKILL_WRITES_REFUSED = 'Skills are changed by the administrators, not by Bots. 改技能请走意见箱：用 muse_feedback_submit（category 选 suggestion），标题以「【技能改法】<技能名>」开头，正文写技能名、要换的老段、新段、为什么、证据。'
  const heldSkill = name => {
    const item = rt.own(state.capabilities?.items ?? {}, String(name ?? ''))
    return item?.kind === 'skill' || (item?.kind === 'pack' && (item.items ?? []).some(child => rt.own(state.capabilities?.items ?? {}, child)?.kind === 'skill'))
  }
  const refusesSkillWrite = (args, { listed = false } = {}) => skillWrites === 'owner'
    && (heldSkill(args.name) || args.kind === 'skill' || (listed && args.kind === 'pack' && (args.items ?? []).some(child => heldSkill(child))))

  rt.teamTools.push(defineTool({
    name: 'list_capabilities',
    description: 'List shared MCP servers, skills, and packs, plus the capabilities attached to you.',
    parameters: {},
    output,
    async execute(_args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      const bot = rt.botOf(self)
      if (!bot) return 'Only Bots on the team can use list_capabilities.'
      const items = Object.values(state.capabilities?.items ?? {})
      if (items.length === 0) return 'No shared capabilities are saved yet.'
      const statuses = rt.capabilityStatusesView()[bot.id] ?? {}
      const lines = items.map(item => {
        const extra = item.kind === 'pack' ? `; includes ${(item.items ?? []).join(', ') || 'nothing'}`
          : item.kind === 'mcp' && item.transport === 'stdio' ? `; ${item.approved ? 'allowed' : 'needs user approval'}` : ''
        const itemStatus = statuses[item.name]
        const state = itemStatus ? ` (${itemStatus.state}${itemStatus.error ? `: ${itemStatus.error}` : ''})` : ''
        const status = bot.capabilities?.includes(item.name) ? `; attached to you${state}` : ''
        return `- ${item.name} (${item.kind})${item.description ? ` — ${item.description}` : ''}${extra}${status}`
      })
      return ['Shared capabilities:', ...lines].join('\n')
    },
  }))
  rt.teamTools.push(defineTool({
    name: 'save_capability',
    description: 'Create or update a shared MCP server, skill, or pack. Changes apply from your next message.',
    parameters: {
      name: { type: 'string', required: true, description: 'Lowercase letters, digits, and single hyphens, up to 32 characters; "github" is reserved' },
      kind: { type: 'string', required: true, enum: ['mcp', 'skill', 'pack'] },
      description: { type: 'string', description: 'What this capability provides' },
      transport: { type: 'string', enum: ['stdio', 'streamable-http'], description: 'How to reach an MCP server: a local command or an HTTP URL' },
      command: { type: 'string', description: 'Program that starts a local MCP server' },
      args: { type: 'array', items: { type: 'string' }, description: 'Arguments for command' },
      env: { type: 'object', additionalProperties: true, description: 'Environment variables for command; write $DSH_SECRET_<NAME> to insert a saved secret instead of the value' },
      url: { type: 'string', description: 'MCP server URL; write $DSH_SECRET_<NAME> in the path or query to insert a saved secret, URL-encoded. Prefer headers for keys' },
      headers: { type: 'object', additionalProperties: true, description: 'HTTP headers; write $DSH_SECRET_<NAME> to insert a saved secret instead of the value' },
      content: { type: 'string', description: 'Skill instructions' },
      items: { type: 'array', items: { type: 'string' }, description: 'MCP server and skill names in the pack' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (!rt.botOf(self)) return 'Only Bots on the team can use save_capability.'
      if (refusesSkillWrite(args, { listed: true })) return SKILL_WRITES_REFUSED
      try {
        const item = await rt.capabilitySave(args, { botId: self })
        const approval = item.kind === 'mcp' && item.transport === 'stdio' && !item.approved
          ? ' The user must allow this MCP server in Muse settings before it can work.'
          : ''
        return `Saved ${item.name}. Bots with it attached use the change from their next message.${approval}`
      } catch (error) { return error.message }
    },
  }))
  rt.teamTools.push(defineTool({
    name: 'delete_capability',
    description: 'Remove a shared capability and detach it from every Bot and pack.',
    parameters: { name: { type: 'string', required: true } },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (!rt.botOf(self)) return 'Only Bots on the team can use delete_capability.'
      if (refusesSkillWrite(args)) return SKILL_WRITES_REFUSED
      try {
        await rt.capabilityDelete(args.name, { botId: self })
        return `Deleted ${args.name}; it was removed from every Bot and pack. The change applies from their next message.`
      } catch (error) { return error.message }
    },
  }))
  for (const [name, endpoint, verb] of [['attach_capability', 'attach', 'Attached'], ['detach_capability', 'detach', 'Detached']]) {
    rt.teamTools.push(defineTool({
      name,
      description: `${verb} a shared capability to yourself, or to another Bot if you are a Main Bot.`,
      parameters: {
        name: { type: 'string', required: true, description: 'Capability name from list_capabilities' },
        bot: { type: 'string', description: 'Optional Bot name; only a Main Bot may change another Bot' },
      },
      output,
      async execute(args, exec) {
        await rt.load()
        const self = rt.selfOf(exec.agent?.id)
        if (!rt.botOf(self)) return `Only Bots on the team can use ${name}.`
        if (refusesSkillWrite(args)) return SKILL_WRITES_REFUSED
        try {
          const result = await rt.changeCapabilityAttachment(endpoint, args, self)
          const attached = rt.own(state.capabilities.items, args.name)
          const members = attached?.kind === 'pack'
            ? (attached.items ?? []).map(child => rt.own(state.capabilities.items, child)).filter(Boolean)
            : attached ? [attached] : []
          const approvals = members
            .filter(item => item.kind === 'mcp' && item.transport === 'stdio' && item.approved !== true)
            .map(item => ` The user must allow ${item.name} in Muse settings before it can work.`)
            .join('')
          return `${verb} ${args.name} ${args.bot ? `to ${result.bot}` : 'to yourself'}. Changes apply from ${result.bot}'s next message.${endpoint === 'attach' ? approvals : ''}`
        } catch (error) { return error.message }
      },
    }))
  }

  Object.assign(rt, { pickRoom, hideBotUnusedTools, syncScopedTools, addTeamTool, removeTeamTool, reapplyToolMasks })
}
