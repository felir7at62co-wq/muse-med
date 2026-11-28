// What went wrong in this browser, for Settings → Feedback and the report it builds.
// Calls whose failures the interface swallows (polls, previews) still land here.
import { t, language } from './i18n.js'

const MAX = 30
// The same failure again within this window bumps a count instead of a new line.
const REPEAT_MS = 5 * 60 * 1000
const entries = []
// An API failure is noted where it happens; the menu or form that shows it must not add it again.
const noted = new WeakSet()
export const markNoted = (error) => {
  if (error !== null && typeof error === 'object') noted.add(error)
  return error
}

export function noteClientError(where, error) {
  if (error !== null && typeof error === 'object') {
    if (noted.has(error)) return
    noted.add(error)
  }
  const message = String(error?.message ?? error ?? 'error').slice(0, 300)
  const code = typeof error?.code === 'string' ? error.code : undefined
  const text = `${where}: ${message}`
  const now = Date.now()
  const last = entries.at(-1)
  if (last && last.text === text && now - last.time < REPEAT_MS) {
    last.time = now
    last.count = (last.count ?? 1) + 1
    return
  }
  entries.push({ time: now, level: 'error', text, ...(code ? { code } : {}) })
  if (entries.length > MAX) entries.splice(0, entries.length - MAX)
}

// A catch handler that keeps the failure without bothering the user.
export const quietly = where => error => noteClientError(where, error)

export const clearClientErrors = () => { entries.length = 0 }

export const clientErrors = () => entries.map(entry => (entry.count > 1 ? { ...entry, text: `${entry.text} (×${entry.count})` } : { ...entry }))

// Muse: what a failed start sends to the administrator: the reason, this window's facts and
// its recent errors, newest kept when it runs long. The account plugin redacts keys, tokens
// and cookies on the way and attaches the account.
export const START_REPORT_MAX = 4000
/** Where a failed start's frozen report and its request id are kept. */
export const START_REPORT_KEY = 'ds-bot:start-report'
/**
 * Read the report a failed start already sent, so pressing again sends the same one.
 * The text is frozen at the first press: the report carries this window's error log,
 * which changes while a start keeps failing, and the inbox refuses one request id with
 * two different texts.
 * @param storage - the window's storage, or undefined where the page has none
 * @returns the frozen report and its request id, or null when nothing was sent
 */
export function keptStartReport(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(START_REPORT_KEY) ?? 'null')
    if (saved === null || typeof saved !== 'object' || typeof saved.text !== 'string' || typeof saved.requestId !== 'string') return null
    return { requestId: saved.requestId, text: saved.text, sent: saved.sent === true }
  } catch {
    return null
  }
}

/**
 * Freeze a report under its request id before the first send, so a later press sends this text again.
 * @param storage - the window's storage, or undefined where the page has none
 * @param requestId - the id every press of this hint sends under
 * @param text - the report as it stood at the first press
 * @param sent - whether the inbox already took it
 * @returns the frozen report
 */
export function keepStartReport(storage, requestId, text, sent = false) {
  const kept = { requestId, text, sent }
  try {
    storage?.setItem(START_REPORT_KEY, JSON.stringify(kept))
  } catch {
    // A page without storage still sends once: the press after it builds a new report.
  }
  return kept
}

export function startFailureReport(reason) {
  const facts = clientFacts()
  const head = [reason, `Surface: ${facts.surface}`, `Language: ${facts.language}`, `User agent: ${facts.userAgent}`, 'Recent errors in this window:'].join('\n')
  const lines = clientErrors().map(entry => `- ${new Date(entry.time).toISOString()} ${entry.text}${entry.code ? ` [${entry.code}]` : ''}`)
  const kept = []
  let size = head.length
  for (const line of [...lines].reverse()) {
    if (size + line.length + 1 > START_REPORT_MAX) break
    kept.unshift(line)
    size += line.length + 1
  }
  return [head, ...(kept.length > 0 ? kept : ['- none'])].join('\n').slice(0, START_REPORT_MAX)
}

export function clientFacts() {
  return {
    surface: globalThis.dsBotApp ? 'DS Bot Desktop' : window.dshDesktop ? 'DSH Desktop' : 'DSH Web',
    language: language(),
    userAgent: navigator.userAgent,
  }
}

// Short words for the provider-neutral failure codes of DSH's LLM layer.
const FAILURES = {
  MISSING_CREDENTIAL: 'The model has no API key',
  INVALID_CREDENTIAL: 'The API key is not in the right format',
  AUTH: 'The API key was rejected',
  CONTENT_POLICY: 'The model service blocked the content',
  CONTENT_REFUSED: 'The model service refused the content',
  QUOTA: 'The account is out of quota',
  ACCOUNT_QUOTA: 'The account is out of quota',
  ACCOUNT_SIGN_IN_REQUIRED: 'The DeepSeek account needs a sign-in',
  ACCOUNT_SIGNED_OUT: 'The DeepSeek account is signed out',
  ACCOUNT_TOKEN_INVALID: 'The DeepSeek account sign-in has expired',
  RATE_LIMIT: 'Too many requests to the model',
  CONTEXT_WINDOW_EXCEEDED: 'The conversation is too long for the model',
  LOCAL_AGENT_SESSION_LOST: 'The local agent session could not be resumed',
  INVALID_REQUEST: 'The model service refused the request',
  SERVER: 'The model service failed',
  NO_ADAPTER: 'The model service this Bot is set to no longer exists',
  TIMEOUT: 'The model took too long to answer',
  TRANSPORT: 'Could not reach the model service',
  MODEL_SWITCH_COMPACTION_FAILED: "The conversation could not be compacted for the model switch",
  TURN_PAUSED_LOOP: 'Paused to prevent a repeating loop',
  TURN_PAUSED_SWITCH_LIMIT: 'Paused after repeated automatic part switches',
  SESSION: 'Its group conversation could not open',
  SESSION_RESET: 'Its group conversation could not open, so it starts a new one next time',
}

// The short words for a known code, or undefined.
export const knownFailure = code => (Object.hasOwn(FAILURES, code ?? '') ? t(FAILURES[code]) : undefined)

export function failureLabel(code, message) {
  return knownFailure(code) ?? (message || code || t('Unknown error'))
}

// GitHub refuses very long addresses; past this the diagnostics go by the clipboard.
const URL_LIMIT = 7000
export const WHAT_MAX = 2000
const PASTE_NOTE = 'DS Bot copied the diagnostics to the clipboard. Paste them here.'
const REST_NOTE = 'The recent errors do not fit in the link. DS Bot copied the diagnostics to the clipboard: paste them below this line.'

export function issueUrl(base, { what = '', diagnostics }) {
  const text = what.trim().slice(0, WHAT_MAX)
  const title = text.split('\n')[0].slice(0, 80)
  const build = body => `${base}?${new URLSearchParams({ template: 'bug.yml', ...(title ? { title } : {}), ...(text ? { what: text } : {}), diagnostics: body })}`
  const full = build(diagnostics)
  if (full.length <= URL_LIMIT) return { url: full, inline: true }
  // The versions table leads the report and stays short; only the errors make it
  // long, and a report that lost the versions is hard to act on.
  const facts = build(`${diagnostics.split('\n\n')[0]}\n\n${REST_NOTE}`)
  return { url: facts.length <= URL_LIMIT ? facts : build(PASTE_NOTE), inline: false }
}
