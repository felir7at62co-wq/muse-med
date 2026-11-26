/** Keeps this Muse's sign-in token and stored keys out of tool results before they are logged, shown or sent to a model. */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { PostToolDecision } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-credentials'

/** What stands where a sign-in token was. */
export const REDACTED_SECRET = '[redacted secret]'
// A stored key shorter than this is left alone: masking a short common string would damage ordinary output.
const MIN_KEY_LENGTH = 16
// The gateway cookie as the session file stores it and as a command prints it; the captured part is the token.
const MUSE_COOKIE = /__Host-muse=([A-Za-z0-9_-]{16,})/gu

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
  return result.replace(MUSE_COOKIE, `__Host-muse=${REDACTED_SECRET}`)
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

/** Mask the text blocks of a result; the same array comes back when nothing changed. */
function maskContent(content: ContentBlock[], tokens: readonly string[]): ContentBlock[] {
  const blocks = content.map((block) => {
    if (block.type !== 'text') return block
    const text = maskSecrets(block.text, tokens)
    return text === block.text ? block : { ...block, text }
  })
  return blocks.some((block, index) => block !== content[index]) ? blocks : content
}

/**
 * Mask the stored sign-in token in every tool result of this Host. A command or file tool run by an agent can read the
 * session file, because both run as the same system user; this keeps what it read out of the Session log and the model
 * request. It wraps every other `tools/post-execute` listener, so it sees the result they settled on. A successful
 * result that holds the token has its canonical value replaced, which the tool renders again; a replacement of the
 * content alone by another listener is then dropped. It does not stop the read itself, and a token an agent encodes
 * before printing it is not recognized.
 * Stored keys are masked the same way: `keys` lists their values, is read again after any credential changes, and
 * keeps its last answer when a read fails.
 * @param ctx - Host context with the tool service.
 * @param options - The session file whose token is masked, and the reader of every stored key value.
 */
export function mountMuseSecretRedaction(
  ctx: Context, options: { readonly sessionFile: string; readonly keys?: () => Promise<readonly string[]> },
): void {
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
      if (match[1] !== undefined) seen.add(match[1])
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
  ctx.on('tools/post-execute', async (_exec, result, next): Promise<PostToolDecision> => {
    const decision = await next()
    const tokens = [...await stored(), ...await storedKeys()].sort((a, b) => b.length - a.length)
    const contexts = decision.additionalContexts === undefined ? {} : { additionalContexts: decision.additionalContexts }
    if (decision.kind === 'block') {
      const feedback = maskContent(decision.feedback, tokens)
      return feedback === decision.feedback ? decision : { ...decision, feedback }
    }
    if (decision.value !== undefined) {
      const value = maskValue(decision.value, tokens)
      return value === decision.value ? decision : { kind: 'accept', value, ...contexts }
    }
    if (!result.isError) {
      const value = maskValue(result.value, tokens)
      if (value !== result.value) return { kind: 'accept', value, ...contexts }
    }
    const content = decision.content ?? result.content
    const masked = maskContent(content, tokens)
    return masked === content ? decision : { kind: 'accept', content: masked, ...contexts }
  }, { prepend: true })
}
