// Side chats. `/side` is claimed only in a Bot's private chat. A group, an
// attachment, or an empty question throws, so the draft stays and the line
// never becomes a normal send. Until the roster is ready, Enter waits (or
// refuses): undefined is only for a session that is positively not a Bot.
import { t } from './i18n.js'

export const SIDE_SOURCE = 'ds-bot-side'
export const SIDE_TOKEN = '/side '

const GROUP_REFUSAL = "Side chat is only available in a Bot's private chat."
const ATTACHMENT_REFUSAL = '/side does not take attachments.'
const EMPTY_REFUSAL = 'Write a question after /side.'
const LOADING_REFUSAL = 'DS Bot is still loading this chat.'

export function sideSurface(roster, sessionId) {
  if (!roster?.ready) return 'unknown'
  if (roster.roomsById?.[sessionId]) return 'group'
  if (roster.byId?.[sessionId]) return 'bot'
  return 'other'
}

// A Bot's side chats, as the team state carries them.
export function sideChatsOf(roster, botId) {
  const chats = roster?.sideChats?.[botId]
  return Array.isArray(chats) ? chats : []
}

// The leading token, or null when the line is not a `/side` command.
// `/sidechat` is ordinary text. The match is case-sensitive.
export function parseSideLine(line) {
  const trimmed = String(line ?? '').trim()
  if (!trimmed.startsWith('/')) return null
  const gap = trimmed.search(/\s/)
  const token = gap === -1 ? trimmed : trimmed.slice(0, gap)
  if (token !== '/side') return null
  const args = gap === -1 ? '' : trimmed.slice(gap + 1)
  return { args, bare: args.trim() === '' }
}

export function sideQueryMatches(query) {
  const head = String(query ?? '').trim().toLowerCase().split(/\s/, 1)[0] ?? ''
  return head === '' || 'side'.startsWith(head)
}

// A claim, or undefined when this surface does not offer the command.
// Groups are refused on Enter, not here: Space must not turn the line into a chip.
export function matchSideSpace(roster, sessionId, token) {
  if (token !== '/side' || sideSurface(roster, sessionId) !== 'bot') return undefined
  return { claim: true }
}

export function matchSideClaim(roster, sessionId, token) {
  if (token !== '/side' || sideSurface(roster, sessionId) !== 'bot') return undefined
  return true
}

function liveRoster(roster) {
  if (typeof roster?.getSnapshot === 'function' && typeof roster?.subscribe === 'function') return roster
  return undefined
}

function readRoster(roster) {
  const live = liveRoster(roster)
  return live ? live.getSnapshot() : roster
}

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason
  return new Error('slash adjudication aborted')
}

// Resolves with a ready roster. A live source is waited on; a snapshot that is
// not ready yet cannot be waited on, so the claim refuses instead of falling
// through. Abort rejects, which also keeps the draft.
function whenRosterReady(roster, signal) {
  const current = readRoster(roster)
  if (current?.ready) return Promise.resolve(current)
  const live = liveRoster(roster)
  if (!live) return Promise.reject(new Error(t(LOADING_REFUSAL)))
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal))
      return
    }
    // A source that notifies inside subscribe must not run before `off` exists.
    let gate = true
    let off = () => {}
    const stop = () => {
      off()
      off = () => {}
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = () => {
      const next = live.getSnapshot()
      if (!next?.ready) return
      stop()
      resolve(next)
    }
    const onAbort = () => {
      stop()
      reject(abortError(signal))
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    off = live.subscribe(() => {
      if (!gate) finish()
    })
    gate = false
    finish()
  })
}

// Throws for the three refusals. Undefined lets a positively identified
// non-Bot session send `/side` as a normal message. A group throw wins over an
// empty question or attachments. A roster that is not ready yet is awaited.
export async function matchSideEnter(roster, sessionId, line, envelope, signal) {
  const parsed = parseSideLine(line)
  if (!parsed) return undefined
  const snap = readRoster(roster)?.ready ? readRoster(roster) : await whenRosterReady(roster, signal)
  const surface = sideSurface(snap, sessionId)
  if (surface === 'other') return undefined
  if (surface === 'group') throw new Error(t(GROUP_REFUSAL))
  if (surface !== 'bot') throw new Error(t(LOADING_REFUSAL))
  if ((envelope?.attachments ?? 0) > 0) throw new Error(t(ATTACHMENT_REFUSAL))
  if (parsed.bare) throw new Error(t(EMPTY_REFUSAL))
  return { claim: true }
}

// `call` is the host request. It resolves when the question is accepted; the
// answer arrives later on the chat. `open` puts the panel on the chat the
// question joined. A throw keeps the draft.
export async function submitSide({ call, roster, sessionId, args, attachments, open }) {
  const text = String(args ?? '').trim()
  if (sideSurface(roster, sessionId) === 'group') throw new Error(t(GROUP_REFUSAL))
  if (Array.isArray(attachments) && attachments.length > 0) throw new Error(t(ATTACHMENT_REFUSAL))
  if (text === '') throw new Error(t(EMPTY_REFUSAL))
  const value = await call('side-ask', { sessionId, recent: true, text })
  open?.(value?.chatId)
  return { kind: 'success' }
}

// The strip shows whenever there is at least one browser tab, side chat, open task viewer, or workspace tab.
export const panelHasStrip = (canBrowse, tabCount, sideCount, hasTask = false, workspaceCount = 0) =>
  (canBrowse === true && tabCount > 0) || sideCount > 0 || hasTask === true || workspaceCount > 0

// The strip `···` menu keys, in order. 'sep' joins the two groups only when both have
// entries. Muse's Files entry comes from DSH's own files tab where a profile registers it.
export function stripMenuKeys({ canBrowse, canSide = true, canTerminal, canFiles }) {
  const keys = []
  if (canBrowse === true) keys.push('new-tab')
  if (canSide === true) keys.push('side')
  const tail = []
  if (canTerminal === true) tail.push('terminal')
  if (canFiles === true) tail.push('files')
  if (keys.length > 0 && tail.length > 0) keys.push('sep')
  return [...keys, ...tail]
}

// Muse: the tab row under a Bot's name, in order: its details and the browser. Side chat, Terminal, Files and Computer are the top bar's tools (`drawerTools`).
export function drawerTabs({ bot, room, canBrowse }) {
  // Muse: a group's drawer has its details alone; the browser is a Bot's own.
  if (bot !== true && room !== true) return []
  const keys = ['details']
  if (bot === true && canBrowse === true) keys.push('browser')
  return keys
}
// Muse: the tool buttons in the capsule beside the gear of a Bot's drawer, in order; Terminal
// only where it can open and Computer only where the desktop offers it.
export function drawerTools({ bot, canTerminal, computer }) {
  if (bot !== true) return []
  const keys = ['side']
  if (canTerminal === true) keys.push('terminal')
  keys.push('files')
  if (computer === true) keys.push('computer')
  return keys
}
export const DRAWER_TAB_LABELS = { details: 'Details', browser: 'Browser', side: 'Side chat', terminal: 'Terminal', files: 'Files', computer: 'Computer' }
// The drawer tab a panel shows: its details unless the state names another row tab, an open
// terminal (`terminal:<id>`) or an open file (`file:<key>`); a retired destination opens on Details.
export const drawerTabOf = tab => (typeof tab === 'string' && (Object.hasOwn(DRAWER_TAB_LABELS, tab) || tab.startsWith('terminal:') || tab.startsWith('file:')) ? tab : 'details')
// The open terminal a drawer tab key names, or null; `terminal` alone is the list of them.
export const terminalOfTab = tab => (typeof tab === 'string' && tab.startsWith('terminal:') ? tab.slice('terminal:'.length) : null)
// Muse: the Bot or group whose panel tabs (files, terminals) a panel subject shows: any part of
// either finds it, so its tabs stay when the conversation goes on in a new part; an id neither
// knows is its own.
export const tabOwnerOf = (roster, id) => roster?.byId?.[id]?.id ?? roster?.roomsById?.[id]?.id ?? id
// Muse: the open file tab a drawer tab key names, or null; `files` alone is the file tree.
export const fileOfTab = tab => (typeof tab === 'string' && tab.startsWith('file:') ? tab.slice('file:'.length) : null)
// The row tab the Bot's own strip tab goes back to: the list an opened terminal or file came from.
export const listTabOf = tab => (terminalOfTab(tab) !== null ? 'terminal' : fileOfTab(tab) !== null ? 'files' : drawerTabOf(tab))
// The cards of a Bot's Terminal tab: every terminal the Host lists for the conversation, then
// the open tabs whose terminal it has not listed. `terminalOf(tab)` is a tab's terminal id. A
// tab of an earlier part takes its terminal's details from `elsewhere`, the Host's lists of the
// parts its tabs run in; a tab whose terminal no list has yet is still starting.
export function terminalCards(listed, tabs, terminalOf, elsewhere = []) {
  const tabOf = new Map(tabs.map(tab => [terminalOf(tab), tab.key]))
  const known = new Set(listed.map(info => info.id))
  const infoOf = new Map(elsewhere.map(info => [info.id, info]))
  const card = (info, tab) => ({ id: info.id, title: info.title, cwd: info.cwd, state: info.state, agent: info.control === 'agent', tab })
  return [
    ...listed.map(info => card(info, tabOf.get(info.id) ?? null)),
    ...tabs.filter(tab => !known.has(terminalOf(tab))).map((tab) => {
      const info = infoOf.get(terminalOf(tab))
      return info === undefined ? { id: terminalOf(tab) ?? null, title: '', cwd: '', state: 'starting', agent: false, tab: tab.key } : card(info, tab.key)
    }),
  ]
}
