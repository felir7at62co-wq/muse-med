/**
 * Labels on account-gateway calls: the Bot and the Session a call was made for, and a generation batch. On paid calls the
 * gateway records them beside each charge in the money ledger; the payer is always the signed-in account, so a label never
 * changes who pays. Console reads and 剧壳 reads carry the Bot label too: a grading Bot named on the 对照考试名单 reads the
 * scripts the list holds from every other Bot (services/muse-accounts/exam-list.mjs, services/muse-console/exams.mjs).
 * The Bot comes from the Host's Bot team for the calling Session, never from tool arguments.
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'

/** The Bot a Session belongs to, as the Host's Bot team names it. */
export interface MuseCallBot {
  readonly id: string
  readonly name: string
}

/** What one paid call is labelled with; every field is optional. */
export interface MuseCallLabels {
  /** The DSH Session the call was made in; sent as a SHA-256 digest. */
  readonly sessionId?: string | undefined
  readonly bot?: MuseCallBot | undefined
  /** A video batch id (`vb…`). */
  readonly batch?: string | undefined
}

/** Header names the account gateway reads (services/muse-accounts `credit-labels.mjs`). */
export const MUSE_LABEL_HEADERS = Object.freeze({
  botId: 'x-muse-bot-id', botName: 'x-muse-bot-name', session: 'x-muse-session', batch: 'x-muse-batch',
} as const)

const OPAQUE = /^[A-Za-z0-9_.:-]{1,64}$/u
const NAME_MAX_CHARS = 40
const NAME_MAX_ENCODED = 400

/**
 * The digest a Session is reported as: the same 64 hex characters as the DeepSeek Flash route's session header.
 * @param sessionId - DSH Session id.
 * @returns Lowercase SHA-256 hex.
 */
export function opaqueSessionLabel(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex')
}

/** An id the gateway accepts as it is, or its SHA-256 hex when it has other characters or is longer than 64. */
function opaqueId(value: string): string {
  return OPAQUE.test(value) ? value : createHash('sha256').update(value).digest('hex')
}

/** The name percent-encoded: control characters removed, at most 40 characters and 400 encoded bytes, or nothing. */
function encodedName(name: string): string | undefined {
  const chars = Array.from(name.toWellFormed().replace(/[\u0000-\u001f\u007f]/gu, '').trim()).slice(0, NAME_MAX_CHARS)
  while (chars.length > 0 && encodeURIComponent(chars.join('')).length > NAME_MAX_ENCODED) chars.pop()
  return chars.length === 0 ? undefined : encodeURIComponent(chars.join(''))
}

/**
 * Label headers for one paid call; a label without a value is left out.
 * @param labels - The Session, Bot and batch of the call.
 * @returns Header names and values for the account gateway.
 */
export function museCallLabelHeaders(labels: MuseCallLabels): Record<string, string> {
  const headers: Record<string, string> = {}
  if (labels.sessionId !== undefined && labels.sessionId !== '') headers[MUSE_LABEL_HEADERS.session] = opaqueSessionLabel(labels.sessionId)
  if (labels.bot !== undefined && labels.bot.id !== '') {
    headers[MUSE_LABEL_HEADERS.botId] = opaqueId(labels.bot.id)
    const name = encodedName(labels.bot.name)
    if (name !== undefined) headers[MUSE_LABEL_HEADERS.botName] = name
  }
  if (labels.batch !== undefined && OPAQUE.test(labels.batch)) headers[MUSE_LABEL_HEADERS.batch] = labels.batch
  return headers
}

/**
 * The Bot a Session belongs to, read from the Host's `museCallLabels` service (DS Bot), when one is loaded.
 * @param ctx - Any context of this plugin.
 * @param sessionId - DSH Session id.
 * @returns The Bot, or undefined without the service or for a Session of no Bot.
 */
export function callBotOf(ctx: Pick<Context, 'get'>, sessionId: string | null | undefined): MuseCallBot | undefined {
  if (sessionId === null || sessionId === undefined) return undefined
  const service: unknown = ctx.get('museCallLabels')
  const bot: unknown = typeof service === 'object' && service !== null ? Reflect.get(service, 'bot') : undefined
  if (typeof bot !== 'function') return undefined
  let found: unknown
  // A failing service leaves the call unlabelled; labels never stop a call.
  try { found = Reflect.apply(bot, service, [sessionId]) } catch (_error) { return undefined }
  if (typeof found !== 'object' || found === null) return undefined
  const id: unknown = Reflect.get(found, 'id')
  const name: unknown = Reflect.get(found, 'name')
  return typeof id === 'string' && typeof name === 'string' ? { id, name } : undefined
}
