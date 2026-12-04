/**
 * What the `muse` command and the Muse Host say to each other on the Host's local socket inside a turn.
 *
 * One connection carries one request and one reply, each a single line of JSON. The request names the credential the
 * Host gave the shell call (`DSH_MUSE_TURN`) and one read; the reply is the console's answer or a refusal whose
 * `guidance` the Host wrote. Both sides validate what they receive, because the socket is a process boundary.
 *
 * @module
 */
import { z } from 'zod'

/** The managed variable holding the credential minted for one shell call. */
export const MUSE_TURN_ENV = 'DSH_MUSE_TURN'
/** The managed variable holding the Host's local socket path or pipe name. */
export const MUSE_SOCKET_ENV = 'DSH_MUSE_SOCKET'

/** The largest request line the Host reads; a request is a name and a few arguments. */
export const TURN_REQUEST_MAX_BYTES = 64 * 1024
/** The largest reply the command reads; a script with all its episodes is the largest console answer. */
export const TURN_REPLY_MAX_BYTES = 32 * 1024 * 1024

const argument = z.union([z.string().max(1000), z.number(), z.boolean()])

/** One request: `abilities` or a read, with the credential of the shell call it runs in. */
export const turnRequest = z.object({
  version: z.literal(1),
  turn: z.string().min(1).max(200),
  do: z.string().min(1).max(100),
  args: z.record(z.string().max(100), argument),
})
/** One request as sent. */
export type MuseTurnRequest = z.infer<typeof turnRequest>

const me = z.object({ id: z.string().max(64), name: z.string().max(4000), role: z.enum(['owner', 'admin', 'lead', 'member']) })
const ability = z.object({
  name: z.string().max(80), kind: z.enum(['read', 'change']), title: z.string().max(4000), summary: z.string().max(4000),
  available: z.boolean(), reason: z.string().max(4000).optional(),
  asker: z.enum(['owner', 'account']).optional(), args: z.record(z.string(), z.string().max(1000)).optional(),
  confirm: z.enum(['card', 'none']).optional(),
})

/** The ability list as the turn may see it: `me` is absent in a turn this account did not ask. */
const abilities = z.object({
  outside: z.boolean(), at: z.number(), moneyUnit: z.literal('fen').optional(), me: me.optional(),
  abilities: z.array(ability).max(200),
})

/**
 * The refusals and failures a reply may carry: the console's own failures, plus `turn-ended` (the credential is not
 * one this Host holds now), `not-your-turn`, `not-found`, `not-available`, `change-not-in-v1`, `not-in-v1`,
 * `unreadable` and `invalid-request`.
 */
const failure = z.object({
  ok: z.literal(false), code: z.string().max(40), reason: z.string().max(4000).optional(), guidance: z.string().max(4000),
})

/** One reply. */
export const turnReply = z.union([
  z.object({ ok: z.literal(true), abilities }),
  z.object({ ok: z.literal(true), answer: z.object({ version: z.literal(2), at: z.number(), do: z.string(), result: z.unknown() }) }),
  failure,
])
/** One reply as sent. */
export type MuseTurnReply = z.infer<typeof turnReply>
/** The ability list in a reply. */
export type MuseTurnAbilities = z.infer<typeof abilities>
