import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, before, beforeEach, test } from 'node:test'

let hooks: ReturnType<typeof registerHooks>
let ensureUnlock: (endpoint: string) => Promise<void>
const auth = { level: 1, success: true, prompts: 0 }

before(async () => {
  ;(globalThis as any).__gateTestAuth = auth
  hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'expo-local-authentication' || specifier === '../ui/i18n.ts') return { url: `gate-test:${specifier}`, shortCircuit: true }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'gate-test:expo-local-authentication') return { format: 'module', shortCircuit: true, source: `
        export const SecurityLevel = { NONE: 0 }
        export const getEnrolledLevelAsync = async () => globalThis.__gateTestAuth.level
        export const authenticateAsync = async () => {
          globalThis.__gateTestAuth.prompts += 1
          return { success: globalThis.__gateTestAuth.success }
        }
      ` }
      if (url === 'gate-test:../ui/i18n.ts') return { format: 'module', shortCircuit: true, source: 'export const t = text => text' }
      return nextLoad(url, context)
    },
  })
  ;({ ensureUnlock } = await import('./gate.ts'))
})

beforeEach(() => {
  auth.level = 1
  auth.success = true
  auth.prompts = 0
})

after(() => {
  hooks.deregister()
  delete (globalThis as any).__gateTestAuth
})

test('answering a learning card and reading state need no unlock', async () => {
  await ensureUnlock('state')
  await ensureUnlock('learning-answer')
  assert.equal(auth.prompts, 0)
})

test('changing a model key always asks for the unlock, including cancellation and no screen lock', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  await ensureUnlock('provider-key')
  await ensureUnlock('provider-key')
  assert.equal(auth.prompts, 2)
  auth.success = false
  await assert.rejects(ensureUnlock('provider-key'), { code: 'unlock/canceled' })
  assert.equal(auth.prompts, 3)
  auth.level = 0
  await assert.rejects(ensureUnlock('provider-key'), { code: 'unlock/unavailable' })
  assert.equal(auth.prompts, 3)
})

test('letting a Bot use a saved key asks once, then not again for 15 minutes', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: 50_000_000 })
  await ensureUnlock('secret-allow')
  assert.equal(auth.prompts, 1)
  context.mock.timers.tick(14 * 60_000)
  await ensureUnlock('secret-allow')
  assert.equal(auth.prompts, 1)
  // A model key change inside the window still asks.
  await ensureUnlock('provider-key')
  assert.equal(auth.prompts, 2)
  context.mock.timers.tick(10 * 60_000)
  await ensureUnlock('secret-allow')
  assert.equal(auth.prompts, 2, 'the provider-key unlock restarted the window')
  context.mock.timers.tick(5 * 60_000)
  await ensureUnlock('secret-allow')
  assert.equal(auth.prompts, 3)
})

test('a canceled unlock does not open the 15-minute window, and a clock set back asks again', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: 90_000_000 })
  auth.success = false
  await assert.rejects(ensureUnlock('secret-allow'), { code: 'unlock/canceled' })
  await assert.rejects(ensureUnlock('secret-allow'), { code: 'unlock/canceled' })
  assert.equal(auth.prompts, 2)
  auth.success = true
  await ensureUnlock('secret-allow')
  assert.equal(auth.prompts, 3)
  context.mock.timers.setTime(80_000_000)
  await ensureUnlock('secret-allow')
  assert.equal(auth.prompts, 4)
})
