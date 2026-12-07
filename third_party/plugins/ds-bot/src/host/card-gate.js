// Who may have the services a generated card reads. A card is drawn by a Bot, and its sources answer as the Muse
// account signed in here, so a source asks who is behind the call: the bridge asks when a card is made, and again
// at every later read of it, about the conversation the Host recorded the card in.
import { askedBy, ownerInChatApp, typedInMuse } from './company.js'
import { viaOf } from '../shared/im-platforms.js'

// What a message of the owner's own, typed in Muse, looks like is decided where company data is, once.
export { typedInMuse }

// A message somebody else wrote here: another person, or a chat app DS Bot does not run. Chats it does run are
// judged by their binding (`imSharesChat`), because the owner's private chat may be one of them.
const outsider = source => source?.kind === 'user'
  && (source.principal !== undefined || (typeof source.rpcId === 'string' && !typedInMuse(source) && viaOf(source) === undefined && !source.rpcId.startsWith('station:')))

// Whether the conversation is the owner's alone now: a Bot's current own chat or a Session of no Bot, in no group,
// with no chat app sharing it and none being answered, and nobody else's message in it.
async function ownersAlone(rt, sessionId, ownersChatApp) {
  await rt.load()
  // Another Host owns this team, and who shares its chats is known there.
  if (typeof sessionId !== 'string' || rt.readOnly() !== undefined) return false
  if (rt.groupOwners.has(sessionId) || rt.roomOwners.has(sessionId) || rt.roomOf(sessionId) !== undefined) return false
  // A turn a chat app asked is the owner's alone only where the gate allows the owner's own private chat and the turn is that
  // chat's (`ownersChatApp`); a later read, which has no messages, cannot tell and refuses.
  if (rt.imOriginOf?.(sessionId) !== undefined && ownersChatApp !== true) return false
  const session = rt.ctx.sessions?.get?.(sessionId)
  const alone = session !== undefined && session.header?.origin !== 'subagent' && !session.deriveMessages().some(({ source }) => outsider(source))
  const botId = rt.selfOf(sessionId)
  // What shares a Bot's chat is kept with the team, so it is known of a chat that is not open; nothing else keeps it.
  if (botId === undefined) return alone
  return rt.chatOwners.get(sessionId) === botId && rt.imSharesChat?.(botId) !== true && (session === undefined || alone)
}

// A later read has no messages: the turn was asked about when it made the card.
const gate = (rt, rule, accepts, { ownerChatApp = false } = {}) => ({
  rule,
  admits: async ({ sessionId, messages }) => {
    // The owner's own private chat in a chat app, where the gate takes it: the turn must be that chat's, whole.
    const inChatApp = ownerChatApp && messages !== undefined && ownerInChatApp(rt, sessionId, messages())
    return (messages === undefined || inChatApp || askedBy(messages(), accepts)) && await ownersAlone(rt, sessionId, inChatApp)
  },
})

// Spending: only what the owner typed in Muse.
export const ownerGate = rt => gate(rt, 'It is only for a message the owner typed in Muse, in a chat no chat app shares.', typedInMuse)

// Team progress, with no money and no account in it: also what the owner's schedules ask,
// which report to nobody but the owner.
// The owner's own private chat in a chat app counts as well (owner decision 2026-12-07); `ownersAlone` checks that chat.
export const teamGate = rt => gate(rt, 'It is only for the owner\'s messages and schedules, in Muse or in the owner\'s own private chat, in a chat no one else\'s chat app shares.',
  source => typedInMuse(source) || source?.kind === 'schedule', { ownerChatApp: true })
