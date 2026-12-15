import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { MuseAccountController } from '../src/account.ts'
import { MuseGatewayError, type MuseAccountGateway } from '../src/gateway.ts'
import { readMuseSession, writeMuseSession } from '../src/session.ts'

const homes: string[] = []

afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

async function accountHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-muse-account-'))
  homes.push(home)
  return home
}

it('does not use a production session left in an existing development home', async () => {
  const file = join(await accountHome(), 'session.json')
  await writeMuseSession(file, { baseUrl: 'https://muse.aigc-pipeline.cn', cookie: '__Host-muse=old-fixture', username: 'writer' })
  let identityCalls = 0
  const gateway: MuseAccountGateway = {
    details: async () => { throw new Error('unexpected details') },
    usage: async () => { throw new Error('unexpected usage') },
    signIn: async () => { throw new Error('unexpected sign-in') },
    register: async () => { throw new Error('unexpected registration') },
    identity: async () => { identityCalls += 1; throw new Error('production cookie must not be sent') },
    signOut: async () => { throw new Error('unexpected sign-out') },
  }
  const account = new MuseAccountController({ baseUrl: 'https://dev.muse.aigc-pipeline.cn', sessionFile: file, gateway })
  expect(await account.status({ verify: true })).toEqual({ state: 'signed-out' })
  expect(identityCalls).toBe(0)
  expect(await readMuseSession(file, 'https://muse.aigc-pipeline.cn')).toMatchObject({ cookie: '__Host-muse=old-fixture' })
})

it('keeps the password out of the stored session and login result', async () => {
  const home = await accountHome()
  const file = join(home, 'session.json')
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => '__Host-muse=private-cookie',
    register: async () => { throw new Error('unexpected registration') },
    identity: async () => ({ username: 'writer', environment: 'development' }),
    signOut: async () => {},
  }
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway })

  const result = await account.login({ username: 'writer', password: 'secret-password', registerIfMissing: false })

  expect(result).toEqual({
    outcome: 'signed-in',
    status: { state: 'signed-in', username: 'writer', environment: 'development', verified: true },
  })
  expect(JSON.stringify(result)).not.toContain('secret-password')
  const stored = await readFile(file, 'utf8')
  expect(stored).toContain('__Host-muse=private-cookie')
  expect(stored).not.toContain('secret-password')
})

it('does not register after a rejected password unless the caller explicitly requests it', async () => {
  const home = await accountHome()
  let registrations = 0
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new MuseGatewayError('invalid-credentials') },
    register: async () => { registrations += 1; return '__Host-muse=new-cookie' },
    identity: async () => ({ username: 'writer' }),
    signOut: async () => {},
  }
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: join(home, 'session.json'), gateway })

  await expect(account.login({ username: 'writer', password: 'wrong', registerIfMissing: false }))
    .rejects.toMatchObject({ code: 'invalid-credentials' })
  expect(registrations).toBe(0)

  const created = await account.login({ username: 'writer', password: 'chosen', registerIfMissing: true })
  expect(created.outcome).toBe('registered')
  expect(registrations).toBe(1)
})

it('does not remove a newer login when an older verification is rejected', async () => {
  const home = await accountHome()
  const file = join(home, 'session.json')
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=old', username: 'old' })
  let signalEntered!: () => void
  let finishCheck!: () => void
  const entered = new Promise<void>((resolve) => { signalEntered = resolve })
  const paused = new Promise<void>((resolve) => { finishCheck = resolve })
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new Error('unused') },
    register: async () => { throw new Error('unused') },
    identity: async () => { signalEntered(); await paused; throw new MuseGatewayError('invalid-credentials') },
    signOut: async () => {},
  }
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway })

  const verifying = account.status({ verify: true })
  await entered
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=new', username: 'new' })
  finishCheck()

  await expect(verifying).resolves.toMatchObject({ state: 'signed-in', username: 'new' })
  expect((await readMuseSession(file, 'https://muse.example'))?.cookie).toBe('__Host-muse=new')
})

it('does not remove a newer login when an older logout completes', async () => {
  const home = await accountHome()
  const file = join(home, 'session.json')
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=old', username: 'old' })
  let signalEntered!: () => void
  let finishLogout!: () => void
  const entered = new Promise<void>((resolve) => { signalEntered = resolve })
  const paused = new Promise<void>((resolve) => { finishLogout = resolve })
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new Error('unused') },
    register: async () => { throw new Error('unused') },
    identity: async () => { throw new Error('unused') },
    signOut: async () => { signalEntered(); await paused },
  }
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway })

  const signingOut = account.logout()
  await entered
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=new', username: 'new' })
  finishLogout()

  await expect(signingOut).resolves.toMatchObject({ state: 'signed-in', username: 'new' })
  expect((await readMuseSession(file, 'https://muse.example'))?.cookie).toBe('__Host-muse=new')
})

it('distinguishes locally saved identity from a current gateway verification and confirmed logout', async () => {
  const file = join(await accountHome(), 'session.json')
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') }, signIn: async () => '__Host-muse=fixture', register: async () => '__Host-muse=fixture',
    identity: async () => ({ username: 'writer', workspaceLabel: 'Studio' }), signOut: async () => {} }
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway })
  expect(await account.status()).toEqual({ state: 'signed-out' })
  expect(await account.logout()).toEqual({ state: 'signed-out' })
  await account.login({ username: 'writer', password: 'password', registerIfMissing: false })
  expect(await account.status()).toEqual({ state: 'signed-in', username: 'writer', workspaceLabel: 'Studio', verified: false })
  expect(await account.status({ verify: true })).toEqual({ state: 'signed-in', username: 'writer', workspaceLabel: 'Studio', verified: true })
  expect(await account.logout()).toEqual({ state: 'signed-out' })
})

it('returns administrator navigation only from current verification and never stores it in the session', async () => {
  const file = join(await accountHome(), 'session.json'), baseUrl = 'https://muse.example'
  let admin = true
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => '__Host-muse=owner', register: async () => '', signOut: async () => {},
    identity: async () => ({ username: 'owner', ...(admin ? { admin: true, adminUrl: baseUrl + '/admin' } : {}) }),
  }
  const account = new MuseAccountController({ baseUrl, sessionFile: file, gateway })
  const verified = { state: 'signed-in', username: 'owner', verified: true, admin: true, adminUrl: baseUrl + '/admin' }
  expect((await account.login({ username: 'owner', password: 'synthetic', registerIfMissing: false })).status).toEqual(verified)
  expect(await readFile(file, 'utf8')).not.toMatch(/"(?:admin|adminUrl|verified)"/u)
  const cached = { state: 'signed-in', username: 'owner', verified: false }
  expect(await account.status()).toEqual(cached)
  expect(await account.status({ verify: true })).toEqual(verified)
  const stored = await readMuseSession(file, baseUrl)
  if (stored === null) throw new Error('Expected synthetic saved session')
  await writeFile(file, JSON.stringify({ ...stored, admin: true, adminUrl: 'https://evil.test/admin' }))
  expect(await account.status()).toEqual(cached)
  admin = false
  expect(await account.status({ verify: true })).toEqual({ ...cached, verified: true })
})

it.each([{ username: 'a', password: 'password' }, { username: 'x'.repeat(33), password: 'password' },
  { username: 'writer', password: '' }, { username: 'writer', password: 'x'.repeat(129) }])(
  'refuses invalid login field lengths before dispatch (%j)', async (fields) => {
    const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') }, signIn: async () => { throw new Error('credentials dispatched') }, register: async () => '',
      identity: async () => ({ username: 'writer' }), signOut: async () => {} }
    const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: join(await accountHome(), 'session.json'), gateway })
    await expect(account.login({ ...fields, registerIfMissing: false })).rejects.toMatchObject({ code: 'invalid-input' })
  },
)

it.each(['username-taken', 'registration-disabled'] as const)(
  'keeps password rejection distinct from registration failure (%s)', async (failure) => {
    const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') }, signIn: async () => { throw new MuseGatewayError('invalid-credentials') },
      register: async () => { throw new MuseGatewayError(failure) }, identity: async () => ({ username: 'writer' }), signOut: async () => {} }
    const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: join(await accountHome(), 'session.json'), gateway })
    await expect(account.login({ username: 'writer', password: 'password', registerIfMissing: true }))
      .rejects.toMatchObject({ code: failure === 'username-taken' ? 'invalid-credentials' : failure })
  },
)

it('retains a saved login when verification fails because the gateway is unavailable', async () => {
  const file = join(await accountHome(), 'session.json')
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=fixture', username: 'writer' })
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => '', register: async () => '', identity: async () => { throw new MuseGatewayError('gateway-unavailable') }, signOut: async () => {},
  } })
  await expect(account.status({ verify: true })).rejects.toMatchObject({ code: 'gateway-unavailable' })
  expect((await readMuseSession(file, 'https://muse.example'))?.cookie).toBe('__Host-muse=fixture')
})

it('retains a saved login when an unexpected verification failure occurs', async () => {
  const file = join(await accountHome(), 'session.json')
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=fixture', username: 'writer' })
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => '', register: async () => '', identity: async () => { throw new Error('unexpected gateway failure') }, signOut: async () => {},
  } })
  await expect(account.status({ verify: true })).rejects.toThrow('unexpected gateway failure')
  expect(await account.status()).toMatchObject({ state: 'signed-in', verified: false })
})

it('returns the replacement login when an older successful verification finishes', async () => {
  const file = join(await accountHome(), 'session.json')
  const baseUrl = 'https://muse.example'
  await writeMuseSession(file, { baseUrl, cookie: '__Host-muse=old', username: 'old' })
  let entered!: () => void, release!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const account = new MuseAccountController({ baseUrl, sessionFile: file, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => '', register: async () => '', signOut: async () => {},
    identity: async () => { entered(); await gate; return { username: 'old', admin: true, adminUrl: baseUrl + '/admin' } },
  } })
  const checking = account.status({ verify: true })
  await started
  await writeMuseSession(file, { baseUrl, cookie: '__Host-muse=new', username: 'new' })
  release()
  expect(await checking).toEqual({ state: 'signed-in', username: 'new', verified: false })
})

const PIN = 'a1b2c3d4e5f60718'

async function pinnedFixture(identity: { username: string; accountId?: string }, pin: string | null) {
  const home = await accountHome()
  const pinFile = join(home, 'pin')
  if (pin !== null) await writeFile(pinFile, pin)
  const signedOut: string[] = []
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => '__Host-muse=pinned-cookie', register: async () => '',
    identity: async () => identity, signOut: async (cookie) => { signedOut.push(cookie) } }
  const file = join(home, 'session.json')
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway, accountPinFile: pinFile })
  return { account, file, signedOut, pinFile }
}

it('saves the session when the gateway account matches the pin and keeps the id off the result', async () => {
  const f = await pinnedFixture({ username: 'writer', accountId: PIN }, PIN + '\n')
  const result = await f.account.login({ username: 'writer', password: 'pw', registerIfMissing: false })
  expect(result.status).toEqual({ state: 'signed-in', username: 'writer', verified: true })
  expect(JSON.stringify(result)).not.toContain(PIN)
  expect((await readMuseSession(f.file, 'https://muse.example'))?.cookie).toBe('__Host-muse=pinned-cookie')
})

it.each([
  ['a different account', { username: 'owner', accountId: 'ffffffffffffffff' }, PIN],
  ['a missing pin file', { username: 'writer', accountId: PIN }, null],
  ['a malformed pin file', { username: 'writer', accountId: PIN }, 'not-an-id'],
  ['an empty pin file', { username: 'writer', accountId: PIN }, ''],
  ['an identity without an account id', { username: 'writer' }, PIN],
] as const)('refuses %s, signs the cookie out and saves nothing', async (_name, identity, pin) => {
  const f = await pinnedFixture(identity, pin)
  await expect(f.account.login({ username: 'writer', password: 'pw', registerIfMissing: false }))
    .rejects.toMatchObject({ code: 'account-not-allowed' })
  expect(f.signedOut).toEqual(['__Host-muse=pinned-cookie'])
  expect(await readMuseSession(f.file, 'https://muse.example')).toBeNull()
})

it('still refuses when the sign-out of the refused cookie fails', async () => {
  const f = await pinnedFixture({ username: 'owner', accountId: 'ffffffffffffffff' }, PIN)
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: f.file, accountPinFile: f.pinFile,
    gateway: { details: async () => { throw new Error('unused') }, usage: async () => { throw new Error('unused') }, signIn: async () => '__Host-muse=c', register: async () => '',
      identity: async () => ({ username: 'owner', accountId: 'ffffffffffffffff' }), signOut: async () => { throw new MuseGatewayError('gateway-unavailable') } } })
  await expect(account.login({ username: 'owner', password: 'pw', registerIfMissing: false })).rejects.toMatchObject({ code: 'account-not-allowed' })
})

it('reads the pin fresh, so a pin written after start applies at the next sign-in', async () => {
  const f = await pinnedFixture({ username: 'writer', accountId: PIN }, null)
  await expect(f.account.login({ username: 'writer', password: 'pw', registerIfMissing: false })).rejects.toMatchObject({ code: 'account-not-allowed' })
  await writeFile(f.pinFile, PIN)
  await expect(f.account.login({ username: 'writer', password: 'pw', registerIfMissing: false })).resolves.toMatchObject({ outcome: 'signed-in' })
})

it('behaves as before when no pin option is set, even for an identity without an account id', async () => {
  const home = await accountHome()
  const file = join(home, 'session.json')
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway: { details: async () => { throw new Error('unused') }, usage: async () => { throw new Error('unused') },
    signIn: async () => '__Host-muse=c', register: async () => '', identity: async () => ({ username: 'writer' }), signOut: async () => {} } })
  await expect(account.login({ username: 'writer', password: 'pw', registerIfMissing: false })).resolves.toMatchObject({ outcome: 'signed-in' })
})

it('clears a stored session whose verified identity is not the pinned account', async () => {
  const f = await pinnedFixture({ username: 'owner', accountId: 'ffffffffffffffff' }, PIN)
  await writeMuseSession(f.file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=old', username: 'owner' })
  expect(await f.account.status({ verify: true })).toEqual({ state: 'signed-out' })
  expect(await readMuseSession(f.file, 'https://muse.example')).toBeNull()
})

it('keeps a stored session that matches the pin on verification', async () => {
  const f = await pinnedFixture({ username: 'writer', accountId: PIN }, PIN)
  await writeMuseSession(f.file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=old', username: 'writer' })
  expect(await f.account.status({ verify: true })).toEqual({ state: 'signed-in', username: 'writer', verified: true })
  expect(await readMuseSession(f.file, 'https://muse.example')).not.toBeNull()
})

it('derives a private login identity that changes when the saved session is replaced', async () => {
  const home = await accountHome()
  const file = join(home, 'session.json')
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new Error('unused') }, register: async () => { throw new Error('unused') },
    identity: async () => { throw new Error('local identity must not verify') }, signOut: async () => {},
  }
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway })
  await expect(account.loginIdentity()).rejects.toMatchObject({ code: 'invalid-credentials' })
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=first', username: 'writer' })
  const first = await account.loginIdentity()
  expect(first).toMatch(/^[0-9a-f]{64}$/u)
  expect(first).not.toContain('first')
  expect(await account.loginIdentity()).toBe(first)
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=first', username: 'writer' })
  expect(await account.loginIdentity()).not.toBe(first)
})

it('admits a saved login without a network request when no pin is set', async () => {
  const home = await accountHome()
  const file = join(home, 'session.json')
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway: { details: async () => { throw new Error('unused') }, usage: async () => { throw new Error('unused') },
    signIn: async () => '', register: async () => '', identity: async () => { throw new Error('No identity request without a pin') }, signOut: async () => {} } })
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=old', username: 'writer' })
  const stored = await readMuseSession(file, 'https://muse.example')
  if (stored === null) throw new Error('Missing fixture session')
  expect(await account.admits(stored)).toBe(true)
})

it.each([
  ['the pinned account', PIN, true],
  ['another account', 'ffffffffffffffff', false],
] as const)('admits a saved login of %s only, removing the other', async (_name, accountId, admitted) => {
  const f = await pinnedFixture({ username: 'writer', accountId }, PIN)
  await writeMuseSession(f.file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=old', username: 'writer' })
  const stored = await readMuseSession(f.file, 'https://muse.example')
  if (stored === null) throw new Error('Missing fixture session')
  expect(await f.account.admits(stored)).toBe(admitted)
  expect(await readMuseSession(f.file, 'https://muse.example') !== null).toBe(admitted)
})

it('keeps a pinned saved login when the gateway cannot confirm it', async () => {
  const home = await accountHome()
  const file = join(home, 'session.json'), pinFile = join(home, 'pin')
  await writeFile(pinFile, PIN)
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, accountPinFile: pinFile,
    gateway: { details: async () => { throw new Error('unused') }, usage: async () => { throw new Error('unused') }, signIn: async () => '', register: async () => '',
      identity: async () => { throw new MuseGatewayError('gateway-unavailable') }, signOut: async () => {} } })
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=old', username: 'writer' })
  const stored = await readMuseSession(file, 'https://muse.example')
  if (stored === null) throw new Error('Missing fixture session')
  await expect(account.admits(stored)).rejects.toMatchObject({ code: 'gateway-unavailable' })
  expect(await readMuseSession(file, 'https://muse.example')).not.toBeNull()
})

it('reports a saved login the gateway refused as expired until a login is saved again or the user signs out', async () => {
  const file = join(await accountHome(), 'session.json')
  let accepted = false
  const gateway: MuseAccountGateway = { details: async () => { throw new MuseGatewayError('invalid-credentials') },
    usage: async () => { throw new Error('unused') },
    signIn: async () => '__Host-muse=fresh', register: async () => { throw new Error('unused') },
    identity: async () => { if (!accepted) throw new MuseGatewayError('invalid-credentials'); return { username: 'writer' } },
    signOut: async () => {} }
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway })
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=dead', username: 'writer' })

  expect(await account.status({ verify: true })).toEqual({ state: 'signed-out', expired: true })
  expect(await readMuseSession(file, 'https://muse.example')).toBeNull()
  expect(await account.status()).toEqual({ state: 'signed-out', expired: true })
  accepted = true
  await account.login({ username: 'writer', password: 'password', registerIfMissing: false })
  expect(await account.status()).toMatchObject({ state: 'signed-in', username: 'writer' })

  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=dead-again', username: 'writer' })
  await expect(account.details({})).rejects.toMatchObject({ code: 'invalid-credentials' })
  expect(await account.status()).toEqual({ state: 'signed-out', expired: true })
  expect(await account.logout()).toEqual({ state: 'signed-out' })
  expect(await account.status()).toEqual({ state: 'signed-out' })
})

it('does not report expiry when a newer login replaced the refused one', async () => {
  const file = join(await accountHome(), 'session.json')
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=old', username: 'old' })
  let signalEntered!: () => void
  let finishCheck!: () => void
  const entered = new Promise<void>((resolve) => { signalEntered = resolve })
  const paused = new Promise<void>((resolve) => { finishCheck = resolve })
  const gateway: MuseAccountGateway = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new Error('unused') }, register: async () => { throw new Error('unused') },
    identity: async () => { signalEntered(); await paused; throw new MuseGatewayError('invalid-credentials') },
    signOut: async () => {} }
  const account = new MuseAccountController({ baseUrl: 'https://muse.example', sessionFile: file, gateway })

  const verifying = account.status({ verify: true })
  await entered
  await writeMuseSession(file, { baseUrl: 'https://muse.example', cookie: '__Host-muse=new', username: 'new' })
  finishCheck()
  await verifying
  await rm(file)
  expect(await account.status()).toEqual({ state: 'signed-out' })
})
