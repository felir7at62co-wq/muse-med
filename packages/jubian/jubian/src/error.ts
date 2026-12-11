/**
 * The stable failure codes every Jubian call can produce.
 *
 * No provider message, provider body or nested transport cause ever reaches a
 * caller: a tool renders these codes, so a remote error text can never be
 * echoed into a model's context or a log. `INVALID_ARGUMENT` is the one code a
 * caller can act on without a network round trip, so it carries the argument
 * name the caller has to supply — a name this package owns, never remote text.
 */

/** Stable failure categories shared by every Jubian reader. */
export type JubianErrorCode =
  | 'AUTHENTICATION_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMITED'
  | 'CONTRACT_CHANGED'
  | 'VIDEO_TASK_EVIDENCE_INVALID'
  | 'INVALID_ARGUMENT'
  | 'NETWORK_ERROR'
  | 'BUDGET_EXCEEDED'
  | 'INSUFFICIENT_BALANCE'

const MESSAGES: Record<JubianErrorCode, string> = {
  AUTHENTICATION_REQUIRED: 'Jubian login is unavailable or expired. Tell the user plainly that the 剧变 token stopped working '
    + 'and that a new one goes right here: show a card in the chat for it (a request_secret tool with the connection "jubian", '
    + 'or the card of muse_connector_token with the connector "jubian", whichever is offered), or they save it under '
    + 'Settings → 连接 (Connect) → 连接器 (Connectors) → 剧变 (Jubian). No file needs editing and nothing restarts: '
    + 'the next 剧变 call reads the saved token, so carry on with the step that failed once it is saved. '
    + 'When this comes right after the user saved a new token, that token is wrong or already expired: say so and ask for a fresh one',
  PERMISSION_DENIED: 'Jubian account cannot access this resource',
  RATE_LIMITED: 'Jubian rate limit reached',
  CONTRACT_CHANGED: 'Jubian response did not match the expected envelope',
  VIDEO_TASK_EVIDENCE_INVALID: 'Jubian video task ownership could not be safely verified',
  INVALID_ARGUMENT: 'Jubian tool call is missing an argument it cannot run without',
  NETWORK_ERROR: 'Jubian request failed',
  BUDGET_EXCEEDED: 'Jubian spend is not covered by the authorization this deployment holds',
  INSUFFICIENT_BALANCE: 'Jubian account balance is insufficient for this paid call; '
    + 'top up the account or reduce the request, and treat the cost of any prior attempt as unknown',
}

/** One Jubian failure with a stable code and a local message, optionally including package-authored detail. */
export class JubianError extends Error {
  /** Stable category for callers and tool output. */
  readonly code: JubianErrorCode

  /** The package-authored detail this error carries, or undefined when it carries none. */
  readonly detail: string | undefined

  /** Redacted response identity for paid-write reconciliation; never includes a provider body. */
  readonly responseEvidence: {
    readonly httpStatus: number
    readonly applicationCode: number | null
    readonly responseSha256: string | null
    /** Verified response indicating the provider rejected before task creation. */
    readonly definitiveRejection?: 'subtitle_erase_missing_position'
  } | undefined

  /**
   * @param code - Stable failure category.
   * @param detail - Optional caller-facing detail this package authored, such as the name of a missing
   *   argument. Provider text must never be passed here: a remote message would then reach a model's
   *   context through the error, which is exactly what the codes exist to prevent.
   * @param responseEvidence - Numeric status and response hash when the provider did answer.
   */
  constructor(code: JubianErrorCode, detail?: string, responseEvidence?: JubianError['responseEvidence']) {
    super(detail === undefined ? MESSAGES[code] : `${MESSAGES[code]}: ${detail}`)
    this.name = 'JubianError'
    this.code = code
    this.detail = detail
    this.responseEvidence = responseEvidence
  }
}

/**
 * Translate an HTTP status into the stable code for it.
 *
 * A 401 rejects authentication. A 403 only establishes access denial; it does
 * not prove that the credential is expired or that signing in again will help.
 * @param status - Response status.
 * @returns The stable code for a non-2xx response.
 */
export function codeForHttpStatus(status: number): JubianErrorCode {
  if (status === 401) return 'AUTHENTICATION_REQUIRED'
  if (status === 403) return 'PERMISSION_DENIED'
  if (status === 429) return 'RATE_LIMITED'
  return 'NETWORK_ERROR'
}

/**
 * Translate an application envelope `code` into a failure, or null when it is a success code.
 *
 * Application refusals retain the same authentication/access distinction as
 * HTTP failures, including servers that carry those codes behind HTTP 2xx.
 * @param code - Numeric `code` field of a parsed envelope.
 * @returns The stable code, or null for the two success codes.
 */
export function failureForEnvelopeCode(code: number): JubianErrorCode | null {
  if (code === 0 || code === 200) return null
  if (code === 401) return 'AUTHENTICATION_REQUIRED'
  if (code === 403) return 'PERMISSION_DENIED'
  if (code === 429) return 'RATE_LIMITED'
  return 'CONTRACT_CHANGED'
}
