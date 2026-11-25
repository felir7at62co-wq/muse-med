// Who may have the services a generated card reads. A card is drawn by a Bot, and its sources answer as the Muse
// account signed in here, so a source asks who is behind the call: the bridge asks when a card is made, and again
// at every later read of it, about the conversation the Host recorded the card in.
import { askingSource } from './company.js'
import { viaOf } from '../shared/im-platforms.js'

// Muse's own pages name a message with a bare UUID. A chat app, the data station and other plugins put their own
// name before theirs, a message from a process carries none, and one from another person carries a principal.
const PAGE_MESSAGE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
export const typedInMuse = source => source?.kind === 'user' && source.principal === undefined
  && typeof source.rpcId === 'string' && PAGE_MESSAGE.test(source.rpcId)

// A message somebody else wrote here: another person, or a chat app DS Bot does not run. Chats it does run are
// judged by their binding (`imSharesChat`), because the owner's private chat may be one of them.
const outsider = source => source?.kind === 'user'
  && (source.principal !== undefined || (typeof source.rpcId === 'string' && !typedInMuse(source) && viaOf(source) === undefined && !source.rpcId.startsWith('station:')))

// Whether the conversation is the owner's alone now: a Bot's current own chat or a Session of no Bot, in no group,
// with no chat app sharing it and none being answered, and nobody else's message in it.
async function ownersAlone(rt, sessionId) {
  await rt.load()
  // Another Host owns this team, and who shares its chats is known there.
  if (typeof sessionId !== 'string' || rt.readOnly() !== undefined) return false
  if (rt.groupOwners.has(sessionId) || rt.roomOwners.has(sessionId) || rt.roomOf(sessionId) !== undefined) return false
  if (rt.imOriginOf?.(sessionId) !== undefined) return false
  const session = rt.ctx.sessions?.get?.(sessionId)
  const alone = session !== undefined && session.header?.origin !== 'subagent' && !session.deriveMessages().some(({ source }) => outsider(source))
  const botId = rt.selfOf(sessionId)
  // What shares a Bot's chat is kept with the team, so it is known of a chat that is not open; nothing else keeps it.
  if (botId === undefined) return alone
  return rt.chatOwners.get(sessionId) === botId && rt.imSharesChat?.(botId) !== true && (session === undefined || alone)
}

// A later read has no messages: the turn was asked about when it made the card.
const gate = (rt, rule, asked) => ({
  rule,
  admits: async ({ sessionId, messages }) => (messages === undefined || asked(askingSource(messages()))) && await ownersAlone(rt, sessionId),
})

// Money and productions: only what the owner typed in Muse.
export const ownerGate = rt => gate(rt, 'It is only for a message the owner typed in Muse, in a chat no chat app shares.', typedInMuse)

// Team progress and the script list, with no money and no account in them: also what the owner's schedules ask,
// which report to nobody but the owner.
export const teamGate = rt => gate(rt, 'It is only for the owner\'s messages and schedules in Muse, in a chat no chat app shares.', source => typedInMuse(source) || source?.kind === 'schedule')
