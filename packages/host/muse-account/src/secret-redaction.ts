/** Keeps this Muse's sign-in token and stored keys out of tool results before they are logged, shown or sent to a model. */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock, UserMessage } from '@deepseek-ai/dsh-llm'
import type { PostToolDecision, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-credentials'

/** What stands where a sign-in token was. */
export const REDACTED_SECRET = '[redacted secret]'
// A stored key shorter than this is left alone: masking a short common string would damage ordinary output.
const MIN_KEY_LENGTH = 16
// The gateway cookie, under either sign-in name, as the session file stores it and as a command prints it; the first
// captured part is the name and the second the token.
const MUSE_COOKIE = /(__Host-muse(?:-dev)?)=([A-Za-z0-9_-]{16,})/gu

/**
 * Replace every known token, and any Muse gateway cookie value, in one text.
 * @param text - Text a tool produced.
 * @param tokens - Tokens this Muse has stored, longest first.
 * @returns The text without them; the same string when nothing matched.
 */
export function maskSecrets(text: string, tokens: readonly string[]): string {
  let result = text
  for (const token of tokens) {
    if (result.includes(token)) result = result.split(token).join(REDACTED_SECRET)
  }
  return result.replace(MUSE_COOKIE, `$1=${REDACTED_SECRET}`)
}

/** Credential names, matched anywhere in a name and in any letter case, whose assigned value a diagnostic never shows. */
export const SECRET_NAME = /api[_-]?key|access[_-]?token|secret|password|authorization|cookie/iu
const SECRET_ASSIGNMENT = new RegExp(`((?:${SECRET_NAME.source})\\s*[=:]\\s*)[^\\s,"'&<>]+`, 'giu')

/**
 * Remove credentials from one diagnostic text that leaves this Host: the given values, bearer tokens, `sk-` keys, the
 * gateway cookie, values assigned to a {@link SECRET_NAME} name, and opaque runs of 32 or more characters.
 * @param text - Diagnostic text.
 * @param secrets - Known secret values; each of at least four characters is replaced, longest first.
 * @returns The text with every match replaced by `[redacted]`.
 */
export function redactDiagnosticText(text: string, secrets: readonly string[]): string {
  let result = text
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret.length >= 4) result = result.split(secret).join('[redacted]')
  }
  return result
    .replace(/\bBearer\s+[^\s"'<>]+/giu, 'Bearer [redacted]')
    .replace(/\b(?:sk-|__Host-muse(?:-dev)?=)[A-Za-z0-9_.=-]+/gu, '[redacted]')
    .replace(SECRET_ASSIGNMENT, '$1[redacted]')
    .replace(/\b[A-Za-z0-9_=-]{32,}\b/gu, '[redacted]')
}

/** Mask every string of a JSON value; the same value comes back when nothing changed. */
function maskValue(value: JsonValue, tokens: readonly string[]): JsonValue {
  if (typeof value === 'string') return maskSecrets(value, tokens)
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const items = value.map(item => maskValue(item, tokens))
    return items.some((item, index) => item !== value[index]) ? items : value
  }
  const entries = Object.entries(value).map(([key, item]) => [key, maskValue(item, tokens)] as const)
  return entries.some(([key, item]) => item !== value[key]) ? Object.fromEntries(entries) : value
}

/** Mask text blocks; undefined when nothing changed. */
function maskBlocks(content: readonly ContentBlock[], tokens: readonly string[]): ContentBlock[] | undefined {
  const blocks = content.map((block) => {
    if (block.type !== 'text') return block
    const text = maskSecrets(block.text, tokens)
    return text === block.text ? block : { ...block, text }
  })
  return blocks.some((block, index) => block !== content[index]) ? blocks : undefined
}

/** Mask the context messages a result attaches for the next request; undefined when nothing changed. */
function maskContexts(contexts: readonly UserMessage[] | undefined, tokens: readonly string[]): UserMessage[] | undefined {
  if (contexts === undefined) return undefined
  const messages = contexts.map((message) => {
    const content = maskBlocks(message.content, tokens)
    return content === undefined ? message : { ...message, content }
  })
  return messages.some((message, index) => message !== contexts[index]) ? messages : undefined
}

/** Mask one dispatch outcome; the same object comes back when nothing changed. */
function maskResult(result: ToolExecutionResult, tokens: readonly string[]): ToolExecutionResult {
  const additionalContexts = maskContexts(result.additionalContexts, tokens)
  const contexts = additionalContexts === undefined ? {} : { additionalContexts }
  const content = maskBlocks(result.content, tokens)
  if (!result.isError) {
    const value = maskValue(result.value, tokens)
    if (value === result.value && content === undefined && additionalContexts === undefined) return result
    // A new object is not the tool's own result, so the pipeline validates the value and the tool renders it again.
    return { ...result, value, content: content ?? result.content, ...contexts }
  }
  const message = maskSecrets(result.error.message, tokens)
  if (content === undefined && message === result.error.message && additionalContexts === undefined) return result
  return { ...result, content: content ?? result.content, error: { ...result.error, message }, ...contexts }
}

/**
 * Mask the stored sign-in token in every tool result of this Host. A command or file tool run by an agent can read the
 * session file, because both run as the same system user; this keeps what it read out of the Session log, the model
 * request and every later step. The masking happens twice:
 * - in `tools/execute`, around the tool body: the canonical value, a failure's text and message, and attached contexts
 *   are masked before any `tools/post-execute` listener runs, so output limits and spill files only ever see the masked
 *   result, and the tool renders the masked value itself;
 * - in `tools/post-execute`, around the other listeners: whatever they put in place (content, a value, contexts or the
 *   feedback of a block) is masked in place, keeping their replacement.
 * It does not stop the read itself, and a token an agent encodes before printing it is not recognized. Output that
 * reaches the agent outside a tool result, such as a background job's completion notice with inline output, is not
 * masked here: Muse presets turn that inline output off.
 * Stored keys are masked the same way: `keys` lists their values, is read again after any credential changes, and
 * keeps its last answer when a read fails.
 * @param ctx - Host context with the tool service.
 * @param options - The session file whose token is masked, and the reader of every stored key value.
 * @returns The reader of every value masked at this moment, longest first, for other diagnostics of this Host.
 */
export function mountMuseSecretRedaction(
  ctx: Context, options: { readonly sessionFile: string; readonly keys?: () => Promise<readonly string[]> },
): () => Promise<readonly string[]> {
  // Every token read since this Host started: one replaced by a new sign-in stays masked.
  const seen = new Set<string>()
  const stored = async (): Promise<readonly string[]> => {
    let text = ''
    try {
      text = await readFile(options.sessionFile, 'utf8')
    } catch (error) {
      // Signed out is the usual reason. Any other failure leaves the tokens already seen and the cookie pattern.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') ctx.logger.warn('Muse sign-in file could not be read to mask its token in tool results.')
    }
    for (const match of text.matchAll(MUSE_COOKIE)) {
      if (match[2] !== undefined) seen.add(match[2])
    }
    return [...seen]
  }
  let keys: readonly string[] = []
  let stale = options.keys !== undefined
  const changed = (): void => { stale = options.keys !== undefined }
  ctx.on('credentials/record-updated', changed)
  ctx.on('credentials/reference-updated', changed)
  const storedKeys = async (): Promise<readonly string[]> => {
    if (!stale || options.keys === undefined) return keys
    stale = false
    try {
      keys = [...new Set((await options.keys()).filter(key => key.length >= MIN_KEY_LENGTH))]
    } catch (_error) {
      // The values could not be listed: keep masking the last list and read again at the next result.
      stale = true
      ctx.logger.warn('Muse stored keys could not be listed to mask them in tool results.')
    }
    return keys
  }
  const secrets = async (): Promise<readonly string[]> => [...await stored(), ...await storedKeys()].sort((a, b) => b.length - a.length)
  ctx.on('tools/execute', async (_exec, next) => maskResult(await next(), await secrets()))
  ctx.on('tools/post-execute', async (_exec, _result, next): Promise<PostToolDecision> => {
    const decision = await next()
    const tokens = await secrets()
    const additionalContexts = maskContexts(decision.additionalContexts, tokens)
    const contexts = additionalContexts === undefined ? {} : { additionalContexts }
    if (decision.kind === 'block') {
      const feedback = maskBlocks(decision.feedback, tokens)
      if (feedback === undefined && additionalContexts === undefined) return decision
      return { ...decision, ...feedback === undefined ? {} : { feedback }, ...contexts }
    }
    if (decision.value !== undefined) {
      const value = maskValue(decision.value, tokens)
      return value === decision.value && additionalContexts === undefined ? decision : { kind: 'accept', value, ...contexts }
    }
    const content = decision.content === undefined ? undefined : maskBlocks(decision.content, tokens)
    if (content === undefined && additionalContexts === undefined) return decision
    return { kind: 'accept', ...content === undefined ? (decision.content === undefined ? {} : { content: decision.content }) : { content }, ...contexts }
  }, { prepend: true })
  return secrets
}
