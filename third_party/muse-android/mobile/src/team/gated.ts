// Endpoints that require a native device unlock before leaving the phone.
// Must remain disjoint from BROWSER_ALLOWED in ds-bot/src/shared/browser-endpoints.js.
// Muse: answering a Bot's learning card (`learning-answer`) only lets the Bot keep one lesson and
// hands out no secret, so it needs no unlock.
export const GATED = new Set([
  'provider-key', 'provider-add', 'provider-remove',
  'secret-set', 'secret-update', 'secret-delete', 'secret-allow',
  'connector-connect', 'connector-disconnect', 'connector-retry',
  'connector-client', 'connector-sign-in-code',
  'capability-save', 'capability-delete', 'capability-approve', 'bot-capability',
  'update-install', 'dsh-update-install',
])

// Muse: gated endpoints that a recent unlock covers, with how long it covers them. After the
// person unlocks the phone in the app, letting a Bot use a saved key asks again only after
// 15 minutes; every other gated endpoint asks every time.
export const UNLOCK_REUSE_MS: ReadonlyMap<string, number> = new Map([
  ['secret-allow', 15 * 60_000],
])
