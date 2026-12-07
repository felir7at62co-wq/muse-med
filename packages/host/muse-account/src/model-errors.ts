/** Fixed Muse model diagnostics exclude supplier-controlled text from durable streams. */
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { LlmFailure, StreamChunk } from '@deepseek-ai/dsh-llm'

/** 剧变's content check refused the request; `part` names what it refused, such as 「（第 2 张图）」. */
function contentRefused(part: string): string {
  return `剧变内容审核拒收${part}；原样重发不会过：去掉或换掉最近读进来的图、改写敏感描写，或换模型`
}

/** The request size was refused; `what` says by whom and how large, such as 「请求超过 24 MB 上限」. */
function tooLarge(what: string): string {
  return `${what}；原样重发不会过：去掉或压缩最近读进来的图和文件，或先压缩上下文再试`
}

const messages = {
  AUTH: 'Upstream authentication failed. Please contact the Muse administrator.',
  QUOTA: 'Upstream quota exhausted. Please contact the Muse administrator.',
  RATE_LIMIT: 'Upstream rate limit exceeded. Please retry later.',
  CONTEXT_WINDOW_EXCEEDED: 'Upstream context window exceeded. Please reduce the request context.',
  INVALID_REQUEST: 'Upstream rejected the model request. Please check the model parameters.',
  CONTENT_FILTER: contentRefused(''),
  REQUEST_TOO_LARGE: tooLarge('请求太大，被拒收'),
  SERVER: 'Upstream model service failed. Please retry later.',
  TIMEOUT: 'Upstream model request timed out. Please retry later.',
  TRANSPORT: 'Upstream model connection interrupted. Please retry later.',
  STREAM_CLOSED: 'Upstream model stream ended before completion. Please retry later.',
  EMPTY_RESPONSE: 'Upstream model returned no content. Please retry later.',
  INVALID_TOOL_ARGUMENTS: 'Upstream model returned invalid tool arguments. No tool from this reply ran; please retry.',
  MALFORMED_RESPONSE: 'Upstream model returned a malformed response. No tool from this reply ran; please retry.',
  ABORTED: 'Muse model request cancelled.',
  MISSING_CREDENTIAL: 'Please sign in to Muse and refresh the model list.',
  INVALID_CREDENTIAL: 'Muse model credential is invalid. Please contact the administrator.',
  INVALID_CONFIG: 'Muse model configuration is invalid. Please check the model settings.',
  UNKNOWN_MODEL: 'Muse model is unavailable. Please refresh the model list.',
  NO_ADAPTER: 'Muse model provider is unavailable. Please refresh the model list.',
  UNSUPPORTED_OPTION: 'Muse model does not support a requested option.',
  UNSUPPORTED_CONTENT: 'Muse model does not support the supplied content.',
  INVALID_REPLAY_STATE: 'Muse model history cannot be replayed. Please select a compatible model.',
  IMAGE_OFFLOAD_REQUIRED: 'Muse model request requires image offloading.',
  MODEL_ACCESS_UNCERTAIN: 'Muse model access could not be confirmed. Please retry later or contact the Muse administrator.',
  MODEL_ACCESS_CHECK_FAILED: 'Muse model access check failed during the request. Check account access before continuing; do not automatically repeat the interrupted request.',
  MODEL_REQUEST_DEADLINE: 'Muse model request reached its access deadline. Check its result before continuing; do not automatically repeat the interrupted request.',
  PI_AI_ERROR: 'Upstream model ended with an unclassified error. Check provider diagnostics before repeating the request.',
  UNKNOWN: 'Muse model request failed. Please retry or contact the Muse administrator.',
} as const

type FixedCode = keyof typeof messages

/**
 * Content-free facts about a failure that the fixed diagnostics report as `UNKNOWN`.
 * Supplier text, reply text, tool arguments, headers and credentials are never included.
 */
export interface UnknownMuseModelFailure {
  /** `thrown` for a value thrown by the adapter stream; `finish` for an in-band error or aborted finish. */
  readonly source: 'thrown' | 'finish'
  /** `name` of a thrown Error, or `typeof` another thrown value; absent for a finish. */
  readonly errorClass?: string
  /** The original code when it is an upper-snake identifier, such as `ECONNRESET` or an unlisted Harness code. */
  readonly code?: string
  /**
   * A thrown value's message: its first line, cut at the first quotation mark because parser and
   * validation messages quote the rejected input, with opaque runs of 24 or more token characters
   * replaced, and at most 160 characters. Absent for a thrown non-Error value and for a finish,
   * whose message is supplier text.
   */
  readonly message?: string
}

const DIAGNOSTIC_MESSAGE_MAX_CHARS = 160
const IDENTIFIER = /^[A-Za-z_$][\w$]{0,63}$/u
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/u

function fixedCode(code: string): FixedCode {
  return Object.hasOwn(messages, code) ? code as FixedCode : 'UNKNOWN'
}

/** Connection codes an adapter appends to a failure whose request never reached the server. */
const CONNECTION_CODE = new RegExp(String.raw`\[(${['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_CONNECT', 'ECONNREFUSED', 'ECONNRESET',
  'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH'].join('|')})\]`, 'u')

/** The fixed text for a code; a connection that never opened names its connection code instead of a vague interruption. */
function fixedMessage(failure: LlmFailure, code: FixedCode): string {
  const connection = code === 'TRANSPORT' ? CONNECTION_CODE.exec(failure.message)?.[1] : undefined
  return connection === undefined ? messages[code]
    : `Could not connect to the Muse model server (${connection}). Check this computer's network or proxy, then retry.`
}

/** A model id or route as the gateway writes it in its own refusal: plain characters only, never free text. */
const MODEL_ID = '[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}'
/**
 * The account gateway's own two refusals for a model its route cannot serve (`upstream_unavailable`): the company's
 * balance there ran out, or the supplier has no channel for it. Each names the model and a model to use instead.
 */
const GATEWAY_UNAVAILABLE = [
  { pattern: new RegExp(`^(?:503 )?公司在剧变的 (${MODEL_ID}) 额度用完了，请换 (${MODEL_ID}) 再试$`, 'u'),
    words: (model: string, instead: string) => `公司在剧变的 ${model} 额度用完了，请换 ${instead} 再试` },
  { pattern: new RegExp(`^(?:503 )?剧变暂时没有 (${MODEL_ID}) 的通道，请换 (${MODEL_ID}) 再试$`, 'u'),
    words: (model: string, instead: string) => `剧变暂时没有 ${model} 的通道，请换 ${instead} 再试` },
] as const

/**
 * The gateway's named refusal for an unavailable model, rebuilt from its two ids only; any other text gives undefined.
 * @param failure - The failure as the adapter reported it.
 * @returns Words naming the model and the model to use instead, or undefined.
 */
function unavailableModel(failure: LlmFailure): string | undefined {
  if (failure.status !== 503) return undefined
  for (const known of GATEWAY_UNAVAILABLE) {
    const found = known.pattern.exec(failure.message.trim())
    if (found?.[1] !== undefined && found[2] !== undefined) return known.words(found[1], found[2])
  }
  return undefined
}

/** Adapter-built refusal endings (`providerRefusal` in `@deepseek-ai/dsh-llm/provider-refusal`); they hold no supplier text. */
const REFUSED_IMAGE = / \(image (\d{1,4})\)$/u
const REFUSED_TEXT = / \(text\)$/u
const SIZE_STATED = / \((limit|request) (\d{1,15}) bytes\)$/u

function megabytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024 * 10) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * Which part the content check refused, or the size limit the gateway stated, from the adapter's fixed ending.
 * @param failure - The failure as the adapter reported it.
 * @param code - Its fixed code.
 * @returns The fixed words with that part or limit, or undefined when the ending names neither.
 */
function refusalWords(failure: LlmFailure, code: FixedCode): string | undefined {
  if (code === 'CONTENT_FILTER') {
    const image = REFUSED_IMAGE.exec(failure.message)?.[1]
    if (image !== undefined) return contentRefused(`（第 ${Number(image)} 张图）`)
    return REFUSED_TEXT.test(failure.message) ? contentRefused('（文字）') : undefined
  }
  const stated = code === 'REQUEST_TOO_LARGE' ? SIZE_STATED.exec(failure.message) : null
  if (stated?.[2] === undefined) return undefined
  const size = megabytes(Number(stated[2]))
  return tooLarge(stated[1] === 'limit' ? `请求超过 ${size} 上限，模型网关拒收` : `请求 ${size}，超过了供应商的请求大小上限`)
}

/**
 * Failure code of the account gateway's money-ledger refusal. The gateway answers it before any model is called and
 * pays every model from the same money, so the request is never repeated and never moved to another model.
 */
export const MUSE_QUOTA_EXHAUSTED = 'MUSE_QUOTA_EXHAUSTED'

/** Shown when the refusal's own sentence is missing or does not read as the gateway's. */
const QUOTA_EXHAUSTED_TEXT = '你的额度不够了，这次没有调用模型；请找组长或管理员加额度后再试'
const QUOTA_SENTENCE_MAX_CHARS = 200

/**
 * The sentence of a refusal message: the `message` of the gateway's error object (`402: {"message": …, "code":
 * "quota_exhausted", …}`), or the text after the status (`402 <sentence>`).
 */
function quotaSentence(message: string): string {
  const rest = message.trim().replace(/^402:?\s*/u, '')
  if (!rest.startsWith('{')) return rest
  let body: unknown
  // An unreadable object names no sentence; the fixed text stands in.
  try { body = JSON.parse(rest) } catch (_unreadable) { return '' }
  if (typeof body !== 'object' || body === null) return ''
  const sentence: unknown = Reflect.get(body, 'message')
  const code: unknown = Reflect.get(body, 'code')
  return typeof sentence === 'string' && code === 'quota_exhausted' ? sentence.trim() : ''
}

/**
 * The money ledger's refusal, with the gateway's Chinese sentence as written. On an account route HTTP 402 is only the
 * ledger's: the gateway answers a supplier's 402 as 503 `upstream_unavailable`.
 * @param failure - The failure as the adapter reported it.
 * @returns The refusal, or undefined for any other failure.
 */
function quotaRefusal(failure: LlmFailure): LlmFailure | undefined {
  if (failure.code !== 'QUOTA' || failure.status !== 402) return undefined
  const sentence = quotaSentence(failure.message)
  const readable = sentence.length <= QUOTA_SENTENCE_MAX_CHARS && sentence.includes('额度')
    && !/[\u0000-\u001f\u007f]/u.test(sentence)
  return { code: MUSE_QUOTA_EXHAUSTED, message: readable ? sentence : QUOTA_EXHAUSTED_TEXT, status: 402 }
}

function safeFailure(failure: LlmFailure, code: FixedCode): LlmFailure {
  const named = code === 'SERVER' ? unavailableModel(failure) : refusalWords(failure, code)
  return { code, message: named ?? fixedMessage(failure, code),
    ...(failure.status === undefined ? {} : { status: failure.status }),
    ...(failure.providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs: failure.providerRetryAfterMs }),
    ...(code === 'IMAGE_OFFLOAD_REQUIRED' && failure.offloadImages !== undefined ? { offloadImages: failure.offloadImages } : {}),
  }
}

function diagnosticMessage(text: string): string {
  const end = text.search(/[\r\n]/u)
  const line = end === -1 ? text : text.slice(0, end)
  const quote = line.search(/["'`]/u)
  const unquoted = (quote === -1 ? line : `${line.slice(0, quote)}…`).replace(/[A-Za-z0-9+/_=-]{24,}/gu, '…')
  return unquoted.length <= DIAGNOSTIC_MESSAGE_MAX_CHARS ? unquoted : `${unquoted.slice(0, DIAGNOSTIC_MESSAGE_MAX_CHARS - 1)}…`
}

function knownCode(value: unknown): { code: string } | Record<string, never> {
  return typeof value === 'string' && CODE.test(value) ? { code: value } : {}
}

function thrownFailure(error: unknown): UnknownMuseModelFailure {
  if (!(error instanceof Error)) return { source: 'thrown', errorClass: typeof error }
  const code: unknown = Reflect.get(error, 'code')
  return { source: 'thrown', errorClass: IDENTIFIER.test(error.name) ? error.name : 'Error',
    ...knownCode(code), message: diagnosticMessage(error.message) }
}

function notify(report: (failure: UnknownMuseModelFailure) => void, describe: () => UnknownMuseModelFailure): void {
  // Description reads thrown-value properties; neither it nor the sink may replace the model outcome.
  try { report(describe()) }
  catch (_diagnosticFailure) { /* The fixed UNKNOWN failure is still delivered to the caller. */ }
}

/**
 * Keep model output intact while replacing failed and cancelled supplier diagnostics.
 * @param source - Deferred stream creation, including synchronous adapter failures.
 * @param report - Receives content-free facts each time a failure becomes `UNKNOWN`; its own failure is ignored.
 * @returns Stream with fixed error text and routing facts; thrown failures carry no upstream cause or request ID.
 */
export async function* safeMuseModelStream(
  source: () => AsyncIterable<StreamChunk>,
  report: (failure: UnknownMuseModelFailure) => void,
): AsyncGenerator<StreamChunk> {
  try {
    for await (const chunk of source()) {
      if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
        const original = chunk.reason.failure.code
        const code = fixedCode(original)
        if (code === 'UNKNOWN') notify(report, () => ({ source: 'finish', ...knownCode(original) }))
        const failure = quotaRefusal(chunk.reason.failure) ?? safeFailure(chunk.reason.failure, code)
        yield { ...chunk, reason: { ...chunk.reason, failure } }
      } else yield chunk
    }
  } catch (error) {
    const failure: LlmFailure = error instanceof LlmError ? error.failure : { code: 'UNKNOWN', message: '' }
    const code = fixedCode(failure.code)
    if (code === 'UNKNOWN') notify(report, () => thrownFailure(error))
    throw LlmError.fromFailure(quotaRefusal(failure) ?? safeFailure(failure, code))
  }
}
