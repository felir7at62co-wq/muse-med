/** Desktop feedback access to the same authenticated Muse opinion inbox as the website. */
import type { Context } from '@deepseek-ai/cordis'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { HarnessError, type Message } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { readMuseSession, type MuseStoredSession } from './session.ts'
import type { MuseFeedbackId, MuseFeedbackReceipt, MuseFeedbackRequest, MuseFeedbackStatus } from './types.ts'

/** Bounded failures; uncertain POST outcomes must be checked in the inbox before another submission. */
export class MuseFeedbackError extends Error {
  constructor(readonly code: 'sign-in-required' | 'account-changed' | 'unconfirmed' | 'rejected' | 'rate-limited' | 'unavailable'
    | 'invalid-input' | 'request-conflict' | 'not-found') {
    super(`MUSE feedback: ${code}`)
  }
}

/** Attachment read, verification and local save failures. */
export type MuseFeedbackDownloadFailure = 'sign-in-required' | 'account-changed' | 'rate-limited' | 'unavailable' | 'invalid-input'
  | 'not-found' | 'file-too-large' | 'invalid-attachment' | 'workspace-required' | 'unsafe-path' | 'read-only' | 'exists'
  | 'write-failed' | 'cancelled' | 'sandbox-unavailable' | 'unconfirmed'

/** The attachment operation reports only this code and bounded guidance to the model. */
export class MuseFeedbackDownloadError extends HarnessError {
  constructor(readonly failure: MuseFeedbackDownloadFailure, cause?: unknown, readonly possiblePath?: string) {
    super('Muse feedback download failed', 'MUSE_FEEDBACK_' + failure.toUpperCase().replaceAll('-', '_'), { cause })
  }
}

/** Host-owned session, excerpt and credential readers; no cookie is passed by the browser. */
export interface MuseFeedbackOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly requestTimeoutMs: number
  readonly excerptChars: number
  /**
   * Read the live Session's maintained visible-message projection.
   * @param request - Feedback target whose Session must exist.
   * @returns Derived messages, or undefined when the Session is unavailable.
   */
  readonly readMessages: (request: MuseFeedbackRequest) => readonly Message[] | undefined
  /** @returns Local authentication values used only for redaction. */
  readonly secrets: () => Promise<readonly string[]>
  readonly fetcher?: typeof fetch
}

const CATEGORIES = new Set(['task-result', 'instruction-following', 'product-interaction', 'service-stability', 'resource-cost', 'security-privacy-permission', 'other'])
const RECEIPT_ID = /^[a-f0-9]{32}$/u
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024
// One record can contain 200 bounded history entries, including JSON-escaped replies.
const MAX_DETAIL_BYTES = 3 * 1024 * 1024
const attachmentExtensions = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'application/octet-stream': 'bin',
} as const
const attachmentDetail = z.object({
  id: z.string().regex(RECEIPT_ID),
  attachments: z.array(z.object({ type: z.enum(Object.keys(attachmentExtensions) as (keyof typeof attachmentExtensions)[]),
    size: z.number().int().positive(), name: z.string().min(1).max(120) })).max(3),
})
const feedbackStatus = z.object({
  id: z.string().regex(RECEIPT_ID), username: z.string().min(1).max(200),
  title: z.string().min(1).max(120), category: z.enum(['bug', 'suggestion', 'other']),
  status: z.enum(['new', 'reviewing', 'planned', 'resolved', 'closed']), reply: z.string().max(2000),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
})

/** Validated binary payload supplied only to the local save callback. */
export interface MuseFeedbackAttachment {
  readonly data: Uint8Array
  readonly mime: keyof typeof attachmentExtensions
  readonly extension: (typeof attachmentExtensions)[keyof typeof attachmentExtensions] | 'log' | 'txt'
}

/** Metadata for one attachment saved in the initiating Session's workspace. */
export interface MuseFeedbackAttachmentReceipt {
  readonly path: string
  readonly bytes: number
  readonly mime: MuseFeedbackAttachment['mime']
}

function attachmentExtension(mime: MuseFeedbackAttachment['mime'], name: string): MuseFeedbackAttachment['extension'] {
  if (mime !== 'application/octet-stream') return attachmentExtensions[mime]
  const lower = name.toLowerCase()
  if (lower.endsWith('.log')) return 'log'
  if (lower.endsWith('.txt')) return 'txt'
  return 'bin'
}

async function disposeBody(response: Response): Promise<void> {
  try { await response.body?.cancel() } catch (_error) { /* A failed transfer can reject cancellation after the original error. */ }
}

async function boundedBytes(response: Response, max: number, signal: AbortSignal): Promise<Buffer> {
  if (Number(response.headers.get('content-length')) > max) throw new MuseFeedbackDownloadError('file-too-large')
  if (response.body === null) throw new MuseFeedbackDownloadError('invalid-attachment')
  const reader = response.body.getReader()
  try {
    const chunks: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      if (chunk.done) return Buffer.concat(chunks, bytes)
      bytes += chunk.value.byteLength
      if (bytes > max) throw new MuseFeedbackDownloadError('file-too-large')
      chunks.push(chunk.value)
    }
  } finally { reader.releaseLock() }
}

function redact(text: string, secrets: readonly string[]): string {
  let result = text
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret.length >= 4) result = result.split(secret).join('[redacted]')
  }
  return result
    .replace(/\bBearer\s+[^\s"'<>]+/giu, 'Bearer [redacted]')
    .replace(/\b(?:sk-|__Host-muse=)[A-Za-z0-9_.=-]+/gu, '[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|secret|password|authorization|cookie)\s*[=:]\s*)[^\s,"'&<>]+/giu, '$1[redacted]')
    .replace(/\b[A-Za-z0-9_=-]{32,}\b/gu, '[redacted]')
}

function visibleText(message: Message | undefined): string {
  return message?.content.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
}

/** Account-bound feedback submissions, receipt lookups, and authorized attachment downloads. */
export class MuseFeedbackClient {
  constructor(private readonly options: MuseFeedbackOptions) {}

  /**
   * Capture the current account, verify the target and send optional related visible excerpts.
   * @param request - Transport-validated target, form fields and diagnostics choice.
   * @returns Confirmed inbox record ID and revision; no automatic retry is made.
   */
  async submit(request: MuseFeedbackRequest): Promise<MuseFeedbackReceipt> {
    const session = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (!session) throw new MuseFeedbackError('sign-in-required')
    if (typeof request.sessionId !== 'string' || request.sessionId.length > 200 || request.sessionId.length === 0
      || typeof request.includeDiagnostics !== 'boolean' || (request.text !== undefined && (typeof request.text !== 'string' || request.text.length > 5000))
      || (request.category !== undefined && !CATEGORIES.has(request.category))
      || (request.title !== undefined && (typeof request.title !== 'string' || !request.title.trim() || request.title.length > 120 || request.title.includes('\0')))
      || (request.kind !== undefined && !['bug', 'suggestion', 'other'].includes(request.kind))
      || (request.requestId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(request.requestId))
      || !['message', 'session'].includes(request.target.kind)) throw new MuseFeedbackError('invalid-input')
    const messages = this.options.readMessages(request)
    if (!messages) throw new MuseFeedbackError('invalid-input')
    let index = messages.length - 1
    if (request.target.kind === 'message') {
      const target = request.target
      index = messages.findIndex(message => message.id === target.messageId && message.role === 'assistant')
      if (index < 0) throw new MuseFeedbackError('invalid-input')
    } else {
      while (index >= 0 && messages[index]?.role !== 'assistant') index -= 1
    }
    const answer = messages[index]
    let userIndex = index < 0 ? messages.length - 1 : index - 1
    while (userIndex >= 0 && (messages[userIndex]?.role !== 'user' || messages[userIndex]?.source.kind !== 'user')) userIndex -= 1
    let secrets: readonly string[]
    try { secrets = await this.options.secrets() } catch { throw new MuseFeedbackError('unavailable') }
    const scrub = (text: string): string => redact(text, [session.cookie, session.cookie.slice('__Host-muse='.length), ...secrets])
    const category = request.kind ?? (request.category === 'other' || (request.target.kind === 'message' && request.target.rating === 'positive') ? 'other' : 'bug')
    const title = scrub(request.title ?? (request.target.kind === 'message' ? 'Muse Desktop · Message feedback' : 'Muse Desktop · Task feedback'))
    const body = [
      `Source: Muse Desktop\nTarget: ${request.target.kind}\nSession: ${request.sessionId}`,
      ...(request.kind === undefined ? [] : [`Product version: ${process.env.DSH_CLIENT_PRODUCT_VERSION ?? 'unavailable'}\nBuild version: ${process.env.DSH_CLIENT_VERSION ?? 'unavailable'}`]),
      ...(request.target.kind === 'message' ? [`Message: ${request.target.messageId}\nRating: ${request.target.rating}`] : []),
      `Category: ${request.category ?? request.kind ?? 'unspecified'}\nFeedback:\n${scrub(request.text?.trim() ?? '')}`,
      ...(request.includeDiagnostics ? [
        `Related user request (excerpt, up to ${this.options.excerptChars} characters):\n${scrub(visibleText(messages[userIndex])).slice(0, this.options.excerptChars)}`,
        `Related assistant answer (excerpt, up to ${this.options.excerptChars} characters):\n${scrub(visibleText(answer)).slice(0, this.options.excerptChars)}`,
      ] : []),
    ].join('\n\n')
    if (body.length > 8000) throw new MuseFeedbackError('invalid-input')
    if ((await readMuseSession(this.options.sessionFile, this.options.baseUrl))?.revision !== session.revision) throw new MuseFeedbackError('account-changed')
    let response: Response
    try {
      response = await (this.options.fetcher ?? fetch)(new URL('/api/muse.feedback', this.options.baseUrl), {
        method: 'POST', headers: { cookie: session.cookie, origin: this.options.baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify({ title, body, category, ...(request.requestId === undefined ? {} : { requestId: request.requestId }) }), redirect: 'manual', signal: AbortSignal.timeout(this.options.requestTimeoutMs),
      })
    } catch { throw new MuseFeedbackError('unconfirmed') }
    if (response.status === 303 || response.status === 401) throw new MuseFeedbackError('sign-in-required')
    if (response.status === 429) throw new MuseFeedbackError('rate-limited')
    if (response.status === 409) throw new MuseFeedbackError('request-conflict')
    if (response.status !== 201) throw new MuseFeedbackError(response.status >= 500 ? 'unconfirmed' : 'rejected')
    let value: unknown
    try { value = await response.json() } catch { throw new MuseFeedbackError('unconfirmed') }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new MuseFeedbackError('unconfirmed')
    const receipt = value as Record<string, unknown>
    if (typeof receipt.id !== 'string' || !/^[a-f0-9]{32}$/u.test(receipt.id) || !Number.isSafeInteger(receipt.revision) || typeof receipt.revision !== 'number' || receipt.revision < 1
      || (request.requestId === undefined && receipt.revision !== 1)
      || receipt.username !== session.username || receipt.title !== title || receipt.body !== body || receipt.category !== category) throw new MuseFeedbackError('unconfirmed')
    if (request.requestId !== undefined && receipt.requestId !== undefined && receipt.requestId !== request.requestId) throw new MuseFeedbackError('unconfirmed')
    try {
      if ((await readMuseSession(this.options.sessionFile, this.options.baseUrl))?.revision !== session.revision) throw new MuseFeedbackError('account-changed')
    } catch (error) {
      if (error instanceof MuseFeedbackError) throw error
      throw new MuseFeedbackError('unconfirmed')
    }
    return { id: brandString<MuseFeedbackId>(receipt.id), revision: receipt.revision,
      ...(request.requestId === undefined ? {} : { deduplication: receipt.requestId === request.requestId ? 'available' : 'unavailable' }) }
  }

  /**
   * Read a receipt only when its owner matches the current saved account, including administrator logins.
   * @param id - Durable feedback receipt ID.
   * @returns Validated status and reply without private submission contents.
   */
  async get(id: MuseFeedbackId): Promise<MuseFeedbackStatus> {
    if (!RECEIPT_ID.test(id)) throw new MuseFeedbackError('invalid-input')
    const session = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (!session) throw new MuseFeedbackError('sign-in-required')
    const response = await this.read(session, '/api/muse.feedback/' + id, 'application/json', AbortSignal.timeout(this.options.requestTimeoutMs))
    let value: unknown
    try { value = await response.json() } catch { throw new MuseFeedbackError('unavailable') }
    const parsed = feedbackStatus.safeParse(value)
    if (!parsed.success || parsed.data.id !== id) throw new MuseFeedbackError('unavailable')
    if (parsed.data.username !== session.username) throw new MuseFeedbackError('not-found')
    if ((await readMuseSession(this.options.sessionFile, this.options.baseUrl))?.revision !== session.revision) throw new MuseFeedbackError('account-changed')
    let secrets: readonly string[]
    try { secrets = await this.options.secrets() } catch { throw new MuseFeedbackError('unavailable') }
    if ((await readMuseSession(this.options.sessionFile, this.options.baseUrl))?.revision !== session.revision) throw new MuseFeedbackError('account-changed')
    const { username: _username, ...status } = parsed.data
    const privateValues = [session.cookie, session.cookie.slice('__Host-muse='.length), ...secrets]
    return { ...status, id, title: redact(status.title, privateValues), reply: redact(status.reply, privateValues) }
  }

  /**
   * Read one attachment through the same-origin inbox; the server checks the account's read access.
   * @param id - Durable feedback receipt ID.
   * @param index - Zero-based attachment index.
   * @param save - Publish validated bytes under the session writer lock and return the workspace-relative path.
   * @param caller - Tool cancellation for the transfer and local save.
   * @returns The local path, byte count and MIME after the account revision and downloaded bytes have been verified.
   */
  async download(id: MuseFeedbackId, index: number, save: (attachment: MuseFeedbackAttachment) => Promise<string>,
    caller: AbortSignal): Promise<MuseFeedbackAttachmentReceipt> {
    if (!RECEIPT_ID.test(id) || !Number.isInteger(index) || index < 0 || index > 2) throw new MuseFeedbackDownloadError('invalid-input')
    try {
      caller.throwIfAborted()
      const session = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
      if (session === null) throw new MuseFeedbackDownloadError('sign-in-required')
      const path = '/api/muse.feedback/' + id
      const signal = AbortSignal.any([caller, AbortSignal.timeout(this.options.requestTimeoutMs)])
      const detail = await this.read(session, path, 'application/json', signal)
      let value: unknown
      try { value = JSON.parse((await boundedBytes(detail, MAX_DETAIL_BYTES, signal)).toString('utf8')) }
      catch (error) { throw new MuseFeedbackDownloadError('unavailable', error) }
      finally { await disposeBody(detail) }
      const parsed = attachmentDetail.safeParse(value)
      if (!parsed.success || parsed.data.id !== id) throw new MuseFeedbackDownloadError('invalid-attachment')
      const item = parsed.data.attachments[index]
      if (item === undefined) throw new MuseFeedbackDownloadError('not-found')
      if (item.size > MAX_ATTACHMENT_BYTES) throw new MuseFeedbackDownloadError('file-too-large')
      await this.assertCurrent(session)
      const response = await this.read(session, `${path}/attachments/${index}`, item.type, signal)
      let data: Buffer
      try {
        if (response.headers.get('content-type') !== item.type) throw new MuseFeedbackDownloadError('invalid-attachment')
        data = await boundedBytes(response, MAX_ATTACHMENT_BYTES, signal)
        if (data.byteLength !== item.size) throw new MuseFeedbackDownloadError('invalid-attachment')
      } finally { await disposeBody(response) }
      return await withFileLock(this.options.sessionFile, async () => {
        await this.assertCurrent(session)
        caller.throwIfAborted()
        const path = await save({ data, mime: item.type, extension: attachmentExtension(item.type, item.name) })
        return { path, bytes: data.byteLength, mime: item.type }
      }, { signal: caller })
    } catch (error) {
      if (error instanceof MuseFeedbackDownloadError && error.failure === 'unconfirmed') throw error
      if (caller.aborted) throw new MuseFeedbackDownloadError('cancelled', error)
      if (error instanceof MuseFeedbackDownloadError) throw error
      if (error instanceof MuseFeedbackError && (error.code === 'sign-in-required' || error.code === 'not-found' || error.code === 'rate-limited')) {
        throw new MuseFeedbackDownloadError(error.code, error)
      }
      throw new MuseFeedbackDownloadError('unavailable', error)
    }
  }

  private async assertCurrent(session: MuseStoredSession): Promise<void> {
    if ((await readMuseSession(this.options.sessionFile, this.options.baseUrl))?.revision !== session.revision) {
      throw new MuseFeedbackDownloadError('account-changed')
    }
  }

  private async read(session: MuseStoredSession, path: string, accept: string, signal: AbortSignal): Promise<Response> {
    let response: Response
    try {
      response = await (this.options.fetcher ?? fetch)(new URL(path, this.options.baseUrl), {
        method: 'GET', headers: { cookie: session.cookie, accept }, redirect: 'manual', signal,
      })
    } catch (_error) { throw new MuseFeedbackError('unavailable') }
    if (response.status === 200) return response
    await disposeBody(response)
    if (response.status === 303 || response.status === 401) throw new MuseFeedbackError('sign-in-required')
    if (response.status === 404 || response.status === 403) throw new MuseFeedbackError('not-found')
    if (response.status === 429) throw new MuseFeedbackError('rate-limited')
    throw new MuseFeedbackError('unavailable')
  }
}

/**
 * Collect local authentication values only for removal from explicit feedback text.
 * @param ctx - Host services owning configured credentials.
 * @returns Values to redact; none are sent as diagnostic fields.
 */
export async function feedbackSecrets(ctx: Context): Promise<readonly string[]> {
  const secrets = Object.entries(process.env)
    .filter((entry): entry is [string, string] => /(?:TOKEN|SECRET|PASSWORD|API_?KEY|COOKIE)/iu.test(entry[0]) && typeof entry[1] === 'string')
    .map(([, value]) => value)
  const credentials = ctx.get('credentials')
  if (!credentials) return secrets
  for (const entry of await credentials.listRecords()) {
    const record = await credentials.readRecord(entry.key)
    if (record?.kind === 'api-key') {
      if (record.key) secrets.push(record.key)
      if (record.env) secrets.push(...Object.values(record.env))
    }
  }
  const settings = ctx.get('settings')
  for (const provider of ctx.llm.listConfigurableProviders()) {
    if (!settings) break
    let value: unknown = settings.describe({ redactSecrets: true }).find(row => row.ns === provider.settingsNs)?.value
    for (const part of provider.settingsPath) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined
    if (value && typeof value === 'object' && 'apiKeyEnv' in value && typeof value.apiKeyEnv === 'string') {
      const resolved = await credentials.resolve(credentialRef(value.apiKeyEnv))
      if (resolved) secrets.push(resolved.value)
    }
  }
  return secrets
}
