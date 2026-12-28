import { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, vi } from 'vitest'
import { createMuseAccountGateway, MuseGatewayError } from '../src/gateway.ts'
import { MuseAccountController, MuseAccountInputError } from '../src/account.ts'
import { MuseFeedbackError } from '../src/feedback.ts'
import { MuseAdminError } from '../src/admin-console.ts'
import { MuseAdministratorError } from '../src/administrators.ts'
import { MuseDataError } from '../src/data-station.ts'
import { MuseGenerationError } from '../src/generation.ts'
import { MuseGenerationRecordsError } from '../src/generation-records.ts'
import { MuseConnectorError, type MuseConnectorState } from '../src/connectors.ts'
import { MuseCreditError } from '../src/credit.ts'
import { MuseAccountService, type MuseAccountServiceOptions } from '../src/service.ts'
import { MuseAsrClient } from '../src/asr.ts'
import { museSessionIdentity, readMuseSession, writeMuseSession } from '../src/session.ts'
import type { MuseAccountStatus, MuseRankFilter, MuseRankOptions } from '../src/types.ts'

const contexts: Context[] = []
const homes: string[] = []

it('reports an unsupported usage period without classifying it as a storage failure', async () => {
  const context = new Context()
  contexts.push(context)
  const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  await context.plugin(MuseAccountService, { controller: {
    status, logout: status, login: async () => { throw new Error('Unused fixture login') },
    details: async () => { throw new MuseGatewayError('unsupported-period') },
    usage: async () => { throw new Error('Unused fixture usage') },
  } })
  const service = context.get('museAccount') as MuseAccountService
  await expect(service.details({ period: 'all' })).rejects.toMatchObject({
    code: 'muse-account/unsupported-period', message: 'MUSE account usage period is unavailable', details: {},
  })
})

it('sums what the account spent on every device from the ledger, and reads failures as fixed codes', async () => {
  const signedOut = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status: signedOut, logout: signedOut, login: async () => { throw new Error('Unused fixture login') },
    details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') } }
  const without = new Context(); contexts.push(without)
  await without.plugin(MuseAccountService, { controller })
  await expect((without.get('museAccount') as MuseAccountService).creditSpent({ from: 1, to: 2 })).rejects.toMatchObject({ code: 'muse-credit/not-configured' })

  const unused = async (): Promise<never> => { throw new Error('Unused fixture ledger call') }
  const summary = vi.fn(async (query: { readonly from?: number; readonly to?: number }) => ({ by: 'kind' as const, from: query.from ?? 0, to: query.to ?? 0,
    rows: [{ key: 'chat', calls: 9, fen: 2345 }, { key: 'image', calls: 1, fen: 60 }, { key: null, calls: 1, fen: 5 }] }))
  const me = vi.fn(async () => { throw new MuseCreditError('rate-limited') })
  const context = new Context(); contexts.push(context)
  await context.plugin(MuseAccountService, { controller, credit: { me, summary, wallets: unused, transfers: unused, transfer: unused } })
  const service = context.get('museAccount') as MuseAccountService
  expect(await service.creditSpent({ from: 1000, to: 5000 })).toEqual({ fen: 2410, chatFen: 2345, from: 1000, to: 5000 })
  expect(summary).toHaveBeenCalledWith({ by: 'kind', who: 'me', from: 1000, to: 5000 })
  await expect(service.credit()).rejects.toMatchObject({ code: 'muse-credit/rate-limited', details: {} })
  for (const code of ['forbidden', 'login-changed'] as const) {
    me.mockRejectedValueOnce(new MuseCreditError(code, 'private gateway detail'))
    await expect(service.credit()).rejects.toMatchObject({ code: `muse-credit/${code}`, message: `Muse money ledger: ${code}`, details: {} })
    summary.mockRejectedValueOnce(new MuseCreditError(code))
    await expect(service.creditSpent({ from: 1, to: 2 })).rejects.toMatchObject({ code: 'muse-credit/unavailable', details: {} })
  }
  summary.mockRejectedValueOnce(new MuseCreditError('sign-in-required'))
  await expect(service.creditSpent({ from: 1, to: 2 })).rejects.toMatchObject({ code: 'muse-credit/sign-in-required', message: 'Muse money ledger: sign-in-required' })
  summary.mockRejectedValueOnce(new Error('socket closed'))
  await expect(service.creditSpent({ from: 1, to: 2 })).rejects.toMatchObject({ code: 'muse-credit/unavailable', details: {} })
})

it('serves the 数据 tab through the data-station client, with fixed failure codes', async () => {
  const signedOut = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status: signedOut, logout: signedOut, login: async () => { throw new Error('Unused fixture login') },
    details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') } }
  const without = new Context(); contexts.push(without)
  await without.plugin(MuseAccountService, { controller })
  await expect((without.get('museAccount') as MuseAccountService).dataCollector()).rejects.toMatchObject({ code: 'muse-data/unavailable', details: {} })

  const boards = { boards: ['综合热播榜'], defaultBoard: '综合热播榜' }
  const period = { platform: 'hongguo' as const, board: '综合热播榜', period: 'week' as const, date: '2026-11-20', items: [] }
  const summary = { stock: 0, queued: 1, active: 0, failures: 0, rejected: 0, candidates: 1 }
  const stock = { summary, items: [], total: 0, page: 1, limit: 50 }
  const works = { items: [], total: 0, page: 1, limit: 20 }
  const rankOptions: MuseRankOptions = { categories: [], defaults: { platform: 'hongguo', list: 'all' }, maxRangeDays: 92, platforms: [{ id: 'hongguo', label: '红果',
    categories: true, defaultList: 'all', lists: [{ id: 'all', label: '全部收录', kind: 'collected', category: null }, { id: '综合收藏榜', label: '综合收藏', kind: 'board', category: null }] }] }
  const filter: MuseRankFilter = { platform: 'hongguo', list: 'all', category: null, from: null, to: null, q: '', page: 1, limit: 20 }
  const data = {
    boards: vi.fn(async () => boards), period: vi.fn(async () => period), stock: vi.fn(async () => stock),
    rush: vi.fn(async () => { throw new MuseDataError('sign-in-required') }), collector: vi.fn(async () => { throw new Error('socket closed') }),
    work: vi.fn(async () => { throw new MuseDataError('invalid-input') }), works: vi.fn(async () => works),
    rankOptions: vi.fn(async () => rankOptions), rankBoard: vi.fn(async () => { throw new MuseDataError('not-found') }),
    catalog: vi.fn(async () => ({ ...works, items: [] })), douyinGain: vi.fn(), douyinCollection: vi.fn(),
  }
  const context = new Context(); contexts.push(context)
  await context.plugin(MuseAccountService, { controller, data })
  const service = context.get('museAccount') as MuseAccountService
  expect(await service.dataBoards('hongguo')).toBe(boards)
  expect(await service.dataPeriod({ platform: 'hongguo', board: '综合热播榜', period: 'week' })).toBe(period)
  expect(await service.dataStock({ filter: 'all', page: 1, limit: 50 })).toBe(stock)
  expect(data.boards).toHaveBeenCalledWith('hongguo')
  expect(await service.dataWorks({ q: '乖乖女', page: 1, limit: 20 })).toBe(works)
  expect(data.works).toHaveBeenCalledWith({ q: '乖乖女', page: 1, limit: 20 })
  await expect(service.dataWork('fanqie:1')).rejects.toMatchObject({ code: 'muse-data/invalid-input', details: {} })
  await expect(service.dataRush('hongguo:1')).rejects.toMatchObject({ code: 'muse-data/sign-in-required', message: 'MUSE data station: sign-in-required', details: {} })
  await expect(service.dataCollector()).rejects.toMatchObject({ code: 'muse-data/unavailable', details: {} })
  expect(await service.dataRankOptions()).toBe(rankOptions)
  expect(await service.dataRank(filter)).toMatchObject({ kind: 'collected', period: 'all', labels: { platform: '红果', list: '全部收录', category: null }, total: 0, items: [] })
  expect(data.catalog).toHaveBeenCalledWith({ platform: 'hongguo', q: '', page: 1, limit: 20 })
  await expect(service.dataRank({ ...filter, list: '综合收藏榜' })).rejects.toMatchObject({ code: 'muse-data/not-found', details: {} })
  await expect(service.dataRank({ ...filter, limit: 51 })).rejects.toMatchObject({ code: 'muse-data/invalid-input', details: {} })
})

it('reports local identity read failures without refreshing Desktop consumers or exposing storage details', async () => {
  const context = new Context()
  contexts.push(context)
  const refresh = vi.fn(async () => {})
  const status = vi.fn(async (): Promise<MuseAccountStatus> => { throw new Error('Private fixture path') })
  await context.plugin(MuseAccountService, { controller: { status, logout: status,
    login: async () => { throw new Error('Unused fixture login') }, details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
  }, models: { refresh } })
  await expect(context.museAccount.readLocalStatus()).rejects.toMatchObject({
    code: 'muse-account/storage-failed', message: 'MUSE account session could not be read or updated', details: {},
  })
  expect(status).toHaveBeenCalledExactlyOnceWith()
  expect(refresh).not.toHaveBeenCalled()
})

it('retains Desktop authority only for a continuous login and still announces the first status without credentials', async () => {
  const context = new Context()
  contexts.push(context)
  const signedIn = { state: 'signed-in', username: 'writer', verified: true } as const
  const initial = { username: signedIn.username, fingerprint: 'original' }
  const observe = vi.fn(async () => initial)
  const revoke = vi.fn(), changed = vi.fn()
  const status = vi.fn(async (): Promise<MuseAccountStatus> => signedIn)
  const unused = async (): Promise<never> => { throw new Error('unused') }
  context.on('muse-account/session-changed', changed)
  await context.plugin(MuseAccountService, {
    controller: { status, details: unused, usage: unused, login: async () => ({ status: signedIn, outcome: 'signed-in' as const }),
      logout: async () => ({ state: 'signed-out' }) },
    desktopLogin: { initial, observe, revoke },
  })
  const service = context.museAccount
  await service.status({ verify: true })
  await service.status({ verify: true })
  expect(changed.mock.calls).toEqual([[]])
  expect(revoke).not.toHaveBeenCalled()
  // A credential can change while the gateway checks the previous one, even for the same username.
  observe.mockResolvedValueOnce(initial).mockResolvedValue({ username: 'writer', fingerprint: 'replacement' })
  await service.status({ verify: true })
  expect(revoke).toHaveBeenCalledTimes(1)
  await service.status({ verify: true })
  expect(revoke).toHaveBeenCalledTimes(1)
  await service.login({ username: 'writer', password: 'unused', registerIfMissing: false })
  expect(revoke).toHaveBeenCalledTimes(2)
  await service.logout()
  expect(revoke).toHaveBeenCalledTimes(3)
  expect(changed.mock.calls).toEqual([[], [], []])
})

it('does not let a delayed status of the previous login revoke the replacement account', async () => {
  const context = new Context()
  contexts.push(context)
  const waiting = Promise.withResolvers<MuseAccountStatus>()
  const started = Promise.withResolvers<undefined>()
  const revoke = vi.fn(), changed = vi.fn()
  const initial = { username: 'first', fingerprint: 'first' }
  let saved = initial
  const replacement = { state: 'signed-in', username: 'next', verified: true } as const
  const unused = async (): Promise<never> => { throw new Error('unused') }
  context.on('muse-account/session-changed', changed)
  await context.plugin(MuseAccountService, {
    controller: {
      status: async () => { started.resolve(undefined); return await waiting.promise },
      login: async () => {
        saved = { username: replacement.username, fingerprint: 'new' }
        return { outcome: 'signed-in' as const, status: replacement }
      },
      details: unused, usage: unused, logout: unused,
    },
    desktopLogin: { initial, observe: async () => saved, revoke },
  })
  const old = context.museAccount.status({ verify: true })
  await started.promise
  await context.museAccount.login({ username: replacement.username, password: 'unused', registerIfMissing: false })
  waiting.resolve({ state: 'signed-in', username: initial.username, verified: true })
  await old
  expect(revoke).toHaveBeenCalledOnce()
  expect(changed.mock.calls).toEqual([[]])
})

it.each(['missing baseline', 'missing credential', 'different account', 'expired', 'not verified', 'verify failed'] as const)(
  'revokes the first Desktop observation for %s', async (condition) => {
    const context = new Context()
    contexts.push(context)
    const initial = { username: 'writer', fingerprint: 'original' }
    const revoke = vi.fn()
    const unused = async (): Promise<never> => { throw new Error('unused') }
    const status = async (): Promise<MuseAccountStatus> => {
      if (condition === 'verify failed') throw new MuseGatewayError('gateway-unavailable')
      if (condition === 'expired') return { state: 'signed-out', expired: true }
      return { state: 'signed-in', username: condition === 'different account' ? 'other' : 'writer',
        verified: condition !== 'not verified' }
    }
    await context.plugin(MuseAccountService, {
      controller: { status, details: unused, usage: unused, login: unused, logout: unused },
      desktopLogin: { initial: condition === 'missing baseline' ? undefined : initial,
        observe: async () => condition === 'missing credential' ? undefined : initial, revoke },
    })
    const observation = context.museAccount.status({ verify: true })
    if (condition === 'verify failed') await expect(observation).rejects.toMatchObject({ code: 'muse-account/gateway-unavailable' })
    else await observation
    expect(revoke).toHaveBeenCalledOnce()
  },
)

it('keeps account status authoritative when a notification observer throws', async () => {
  const context = new Context(); contexts.push(context)
  const status = { state: 'signed-out' } as const
  await context.plugin(MuseAccountService, { controller: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async () => status, logout: async () => status, login: async () => { throw Error('Unused login') },
  } })
  const service = context.get('museAccount') as MuseAccountService
  const error = Error('Notification observer offline')
  const observer = vi.fn(() => { throw error })
  const warn = vi.spyOn(context.logger, 'warn').mockImplementation(() => undefined)
  context.on('muse-account/session-changed', observer)
  await expect(service.status({ verify: false })).resolves.toEqual(status)
  expect(warn).toHaveBeenCalledWith('Muse account observer failed', error)
  await expect(service.status({ verify: false })).resolves.toEqual(status)
  expect(observer).toHaveBeenCalledOnce()
})

it('keeps browser redemption private, refreshes consumers after commit and cancels before manual authentication', async () => {
  const context = new Context(), operations: string[] = []
  contexts.push(context)
  const changes: unknown[][] = []
  context.on('muse-account/session-changed', (...args) => { changes.push(args) })
  const id = 'attempt' as import('../src/types.ts').MuseBrowserLoginId
  const attempt = { id, code: 'A1B2C3D4', authorizeUrl: 'https://muse.test/desktop-login', expiresAt: Date.now() + 60_000, pollIntervalMs: 2000 }
  const status = { state: 'signed-in', username: 'writer', verified: true } as const
  const check = vi.fn<NonNullable<import('../src/service.ts').MuseAccountServiceOptions['browserLogin']>['check']>()
    .mockResolvedValueOnce({ state: 'pending' }).mockResolvedValueOnce({ state: 'signed-in', status })
  const controller = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') }, status: async () => status, login: async () => { operations.push('login'); return { outcome: 'signed-in' as const, status } },
    logout: async () => { operations.push('logout'); return { state: 'signed-out' as const } } }
  await context.plugin(MuseAccountService, { controller, browserLogin: {
    start: async () => attempt, check, cancel: async () => { operations.push('cancel') },
  }, models: { refresh: async () => { operations.push('models') } }, remote: {
    refresh: async () => { operations.push('remote') }, pause: async () => { operations.push('pause') },
  } })
  const service = context.get('museAccount') as MuseAccountService
  expect(await service.startBrowserLogin()).toEqual(attempt)
  expect(await service.checkBrowserLogin(id)).toEqual({ state: 'pending' })
  expect(changes).toEqual([])
  expect(operations).toEqual([])
  expect(await service.checkBrowserLogin(id)).toEqual({ state: 'signed-in', status })
  expect(operations).toEqual(['remote', 'models'])
  expect(await service.cancelBrowserLogin(id)).toEqual(status)
  await service.login({ username: 'writer', password: 'password', registerIfMissing: false })
  await service.logout()
  expect(changes).toEqual([[], [], []])
  expect(operations).toEqual(['remote', 'models', 'cancel', 'cancel', 'login', 'remote', 'models', 'cancel', 'pause', 'logout', 'models'])
})

it('notifies credential-free account changes after real local session persistence and suppresses unchanged status reads', async () => {
  const context = new Context(), home = await mkdtemp(join(tmpdir(), 'muse-account-notifications-'))
  contexts.push(context); homes.push(home)
  const baseUrl = 'https://muse.example', sessionFile = join(home, 'session.json')
  const controller = new MuseAccountController({ baseUrl, sessionFile, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => '__Host-muse=notification-fixture', register: async () => '__Host-muse=notification-fixture',
    signOut: async () => {}, identity: async () => ({ username: 'writer' }),
  } })
  await context.plugin(MuseAccountService, { controller })
  const service = context.get('museAccount') as MuseAccountService
  const changes: unknown[][] = [], observations: ReturnType<typeof readMuseSession>[] = []
  const off = context.on('muse-account/session-changed', (...args) => {
    changes.push(args); observations.push(readMuseSession(sessionFile, baseUrl))
  })
  await service.status({ verify: false })
  expect(await observations.pop()).toBeNull()
  await service.status({ verify: false })
  expect(changes).toHaveLength(1)
  await service.login({ username: 'writer', password: 'private-password', registerIfMissing: false })
  expect(await observations.pop()).toMatchObject({ username: 'writer', cookie: '__Host-muse=notification-fixture' })
  await service.logout()
  expect(await observations.pop()).toBeNull()
  expect(changes).toEqual([[], [], []])
  off()
  await service.login({ username: 'writer', password: 'private-password', registerIfMissing: false })
  expect(changes).toHaveLength(3)
})

it('bounds browser login failures and reports unavailable Hosts without exposing errors', async () => {
  const context = new Context()
  contexts.push(context)
  const controller = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') }, status: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }),
    login: async () => { throw new Error('unused') }, logout: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }) }
  const id = 'attempt' as import('../src/types.ts').MuseBrowserLoginId
  const empty = await context.plugin(MuseAccountService, { controller })
  const service = context.get('museAccount') as MuseAccountService
  await expect(service.startBrowserLogin()).rejects.toMatchObject({ code: 'muse-account/gateway-unavailable' })
  await expect(service.checkBrowserLogin(id)).rejects.toMatchObject({ code: 'muse-account/gateway-unavailable' })
  expect(await service.cancelBrowserLogin(id)).toEqual({ state: 'signed-out' })
  await empty.dispose()
  await context.plugin(MuseAccountService, { controller, browserLogin: {
    start: async () => { throw new MuseGatewayError('rate-limited') },
    check: async () => { throw new MuseGatewayError('gateway-rejected') },
    cancel: async () => { throw new Error('private secret') },
  } })
  const failed = context.get('museAccount') as MuseAccountService
  await expect(failed.startBrowserLogin()).rejects.toMatchObject({ code: 'muse-account/rate-limited' })
  await expect(failed.checkBrowserLogin(id)).rejects.toMatchObject({ code: 'muse-account/gateway-rejected' })
  await expect(failed.cancelBrowserLogin(id)).rejects.toMatchObject({ code: 'muse-account/storage-failed', message: 'MUSE account session could not be read or updated' })
})

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(async context => context.fiber.dispose()))
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

it('returns live administrator navigation through status but omits it after unverified browser cancellation', async () => {
  const context = new Context(), home = await mkdtemp(join(tmpdir(), 'muse-admin-service-'))
  contexts.push(context); homes.push(home)
  const baseUrl = 'https://muse.example', sessionFile = join(home, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl, cookie: '__Host-muse=owner', username: 'owner' })
  const controller = new MuseAccountController({ baseUrl, sessionFile, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => '', register: async () => '', signOut: async () => {},
    identity: async () => ({ username: 'owner', admin: true, adminUrl: baseUrl + '/admin' }),
  } })
  await context.plugin(MuseAccountService, { controller })
  const service = context.get('museAccount') as MuseAccountService
  expect(await service.status({ verify: true })).toEqual({ state: 'signed-in', username: 'owner', verified: true, admin: true, adminUrl: baseUrl + '/admin' })
  expect(await service.status({ verify: false })).toEqual({ state: 'signed-in', username: 'owner', verified: false })
  expect(await service.cancelBrowserLogin('old-attempt' as import('../src/types.ts').MuseBrowserLoginId)).toEqual({ state: 'signed-in', username: 'owner', verified: false })
})

it('serves administrator reads and keeps refused ones to fixed codes', async () => {
  const controller = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }),
    login: async () => { throw new Error('unused') }, logout: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }) }
  const serve = async (admin?: MuseAccountServiceOptions['admin']) => {
    const context = new Context()
    contexts.push(context)
    await context.plugin(MuseAccountService, { controller, ...(admin === undefined ? {} : { admin }) })
    return context.get('museAccount') as MuseAccountService
  }
  const systems = { at: 1, services: [], routes: [] }
  const usage = vi.fn(async () => { throw new MuseAdminError('administrator-required') })
  const records = vi.fn(async () => { throw new Error('secret-value') })
  const service = await serve({ systems: async () => systems, people: async () => { throw new MuseAdminError('sign-in-required') }, usage, records })
  expect(await service.adminSystems()).toBe(systems)
  await expect(service.adminPeople()).rejects.toMatchObject({ code: 'muse-admin/sign-in-required', details: {} })
  await expect(service.adminUsage({ range: 'month' })).rejects.toMatchObject({ code: 'muse-admin/administrator-required' })
  await expect(service.adminRecords({ range: 'today', limit: 1 })).rejects.toMatchObject({ code: 'muse-admin/unavailable', message: 'MUSE admin console: unavailable' })
  expect(usage).toHaveBeenCalledWith({ range: 'month' })
  await expect((await serve()).adminSystems()).rejects.toMatchObject({ code: 'muse-admin/unavailable' })
})

it('refuses company reads by anyone but the owner of this Muse', async () => {
  const controller = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }),
    login: async () => { throw new Error('unused') }, logout: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }) }
  const systems = vi.fn(async () => ({ at: 1, services: [], routes: [] }))
  const unused = async () => { throw new Error('unused') }
  const context = new Context()
  contexts.push(context)
  await context.plugin(MuseAccountService, { controller, admin: { systems, people: unused, usage: unused, records: unused } })
  const called = (kind: string) => context.extend({ invocation: { peer: { principal: { kind } } } }).museAccount
  await expect(called('guest').adminSystems()).rejects.toMatchObject({ code: 'muse-admin/administrator-required' })
  expect(systems).not.toHaveBeenCalled()
  await called('owner').adminSystems()
  expect(systems).toHaveBeenCalledOnce()
})

it('changes administrators only for the owner of this Muse and keeps refusals to fixed codes', async () => {
  const controller = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }),
    login: async () => { throw new Error('unused') }, logout: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }) }
  const listed = { self: 'a'.repeat(16), ownerId: 'a'.repeat(16), available: true, administrators: [] }
  const list = vi.fn(async () => listed)
  const prepare = vi.fn(async () => { throw new MuseAdministratorError('role-changed') })
  const confirm = vi.fn(async () => { throw new Error('password=secret') })
  const context = new Context()
  contexts.push(context)
  await context.plugin(MuseAccountService, { controller, administrators: { list, prepare, confirm } })
  const service = context.get('museAccount') as MuseAccountService
  expect(await service.adminAdministrators()).toBe(listed)
  await expect(service.adminPrepareRole({ id: 'b'.repeat(16), admin: true, expected: false })).rejects.toMatchObject({ code: 'muse-admin/role-changed', details: {} })
  const refused = await service.adminConfirmRole({ confirmation: 'c'.repeat(48), password: 'secret' }).catch((error: unknown) => error)
  expect(refused).toMatchObject({ code: 'muse-admin/unavailable', message: 'MUSE administrators: unavailable' })
  expect(JSON.stringify(refused)).not.toContain('secret')
  const guest = context.extend({ invocation: { peer: { principal: { kind: 'guest' } } } }).museAccount
  await expect(guest.adminConfirmRole({ confirmation: 'c'.repeat(48), password: 'secret' })).rejects.toMatchObject({ code: 'muse-admin/administrator-required' })
  expect(confirm).toHaveBeenCalledOnce()
  const bare = new Context()
  contexts.push(bare)
  await bare.plugin(MuseAccountService, { controller })
  await expect((bare.get('museAccount') as MuseAccountService).adminAdministrators()).rejects.toMatchObject({ code: 'muse-admin/unavailable' })
})

it('publishes account setup and explicit inbox submission over the authenticated Remote namespace', async () => {
  const context = new Context()
  contexts.push(context)
  const controller = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }),
    login: async () => { throw new MuseGatewayError('invalid-credentials') },
    logout: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }),
  }
  await context.plugin(MuseAccountService, { controller })
  const service = context.get('museAccount') as MuseAccountService

  expect(remoteMethods(service).map(entry => entry.method)).toEqual(['dataBoards', 'dataPeriod', 'dataStock', 'dataRush', 'dataWork', 'dataWorks', 'dataRankOptions', 'dataRank', 'dataCollector', 'connectorStates', 'jubianConsoleSave', 'adminSystems', 'adminPeople', 'adminUsage', 'adminRecords', 'adminAdministrators', 'adminPrepareRole', 'adminConfirmRole', 'generationJobs', 'generationJob', 'generationMedia', 'videoModels', 'videoEstimate', 'videoBatch', 'videoBatchActivity', 'videoBatchStop', 'feedback', 'credit', 'creditSpent', 'status', 'details', 'usage', 'computers', 'login', 'logout', 'startBrowserLogin', 'checkBrowserLogin', 'cancelBrowserLogin'])
  await expect(service.feedback({ sessionId: 'session' as never, target: { kind: 'session' }, includeDiagnostics: false }))
    .rejects.toMatchObject({ code: 'muse-feedback/unavailable', details: {} })
  await expect(service.login({ username: 'writer', password: 'secret-value', registerIfMissing: false }))
    .rejects.toMatchObject({ code: 'muse-account/invalid-credentials', details: {} })
})

it('never forwards an unexpected storage error message across Remote', async () => {
  const context = new Context()
  contexts.push(context)
  const controller = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async () => { throw new Error('secret-value from a damaged session') },
    login: async () => { throw new Error('unexpected') },
    logout: async () => { throw new Error('unexpected') },
  }
  await context.plugin(MuseAccountService, { controller })
  const service = context.get('museAccount') as MuseAccountService

  await expect(service.status({ verify: false })).rejects.toMatchObject({
    code: 'muse-account/storage-failed',
    message: 'MUSE account session could not be read or updated',
  })
})

it('forwards the chosen transcription service and lists the services through the Host service', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-asr-service-'))
  const context = new Context(), id = randomUUID(), seen: Array<{ url: string; service: string | null }> = []
  const listing = { services: [{ service_version: 'flash', yuan_per_hour: 4.5 }, { service_version: 'standard-v2', yuan_per_hour: 0.8 }], default: 'flash', routes: { subtitles: 'flash', screenplay: 'standard-v2' } }
  try {
    const sessionFile = join(dir, 'session.json'), file = join(dir, 'clip.wav')
    await writeMuseSession(sessionFile, { baseUrl: 'https://muse.test', cookie: '__Host-muse=fixture-session', username: 'alice' })
    await writeFile(file, 'fixture audio')
    const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-in', username: 'alice', verified: false })
    const asr = new MuseAsrClient({ baseUrl: 'https://muse.test', sessionFile, requestTimeoutMs: 1000, fetcher: async (url, init) => {
      const path = new URL(url instanceof URL ? url.href : typeof url === 'string' ? url : url.url).pathname
      seen.push({ url: path, service: new Headers(init?.headers).get('x-muse-asr-service') })
      return Response.json(path === '/api/asr/services' ? listing : { id, status: 'processing', service_version: 'standard-v2', cost: { yuan_per_hour: 0.8, fen: 1, yuan: '0.01', state: 'quoted' } })
    } })
    await context.plugin(MuseAccountService, { controller: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') }, status, login: async () => { throw new Error('Unused fixture login') }, logout: status }, asr })
    const service = context.get('museAccount') as MuseAccountService
    expect(await service.audioServices()).toEqual(listing)
    expect(await service.submitAudio(file, id, 'a'.repeat(64), 'zh', undefined, undefined, 'standard-v2')).toMatchObject({ cost: { fen: 1, state: 'quoted' } })
    expect(seen).toEqual([{ url: '/api/asr/services', service: null }, { url: '/api/asr/jobs', service: 'standard-v2' }])
    const controller = new AbortController(), reason = new Error('cancelled service call')
    controller.abort(reason)
    await expect(service.audioServices(controller.signal)).rejects.toBe(reason)
  } finally {
    await context.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

it.each([undefined, 1000])('binds subtitle submission to the login that approved it across file open (idle %s)', async (idle) => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-asr-approval-'))
  homes.push(dir)
  const context = new Context(), id = randomUUID()
  contexts.push(context)
  const baseUrl = 'https://muse.test', sessionFile = join(dir, 'session.json'), file = join(dir, 'clip.wav')
  const saved = { baseUrl, username: 'alice', cookie: '__Host-muse=fixture-a' }
  await writeMuseSession(sessionFile, saved)
  await writeFile(file, 'fixture audio')
  const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-in', username: 'alice', verified: true })
  const unused = async (): Promise<never> => { throw new Error('Unused account call') }
  const sent: Headers[] = []
  const asr = new MuseAsrClient({ baseUrl, sessionFile, requestTimeoutMs: 2000,
    ...(idle === undefined ? {} : { uploadIdleTimeoutMs: idle }), fetcher: async (_url, init) => {
      sent.push(new Headers(init?.headers))
      return Response.json({ id, status: 'processing' })
    } })
  await context.plugin(MuseAccountService, { controller: { status, logout: status, login: unused, details: unused, usage: unused }, asr,
    loginIdentity: async () => museSessionIdentity((await readMuseSession(sessionFile, baseUrl))!) })
  const service = context.get('museAccount') as MuseAccountService
  const approved = await service.loginIdentity()
  const submit = () => service.submitAudio(file, id, 'a'.repeat(64), 'zh', 'subtitles', undefined, 'flash', approved)
  const pending = submit()
  // Replace the fixture before openAsBlob() resumes, after the caller's final identity check.
  writeFileSync(sessionFile, JSON.stringify({ baseUrl, username: 'bob', cookie: '__Host-muse=fixture-b', revision: randomUUID() }))
  await expect(pending).rejects.toMatchObject({ code: 'sign-in-required' })
  await writeMuseSession(sessionFile, saved)
  await expect(submit()).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(sent).toHaveLength(0)
  const fresh = await service.loginIdentity()
  await expect(service.submitAudio(file, id, 'a'.repeat(64), 'zh', 'subtitles', undefined, 'flash', fresh))
    .resolves.toMatchObject({ status: 'processing' })
  expect(sent).toHaveLength(1)
  expect(sent[0]?.get('cookie')).toBe(saved.cookie)
  expect(JSON.stringify([...sent[0]!])).not.toContain(fresh)
})

it('forwards the receipt purpose through the Host service without adding transcription to Remote', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-asr-service-'))
  const context = new Context(), id = randomUUID(), headers: Headers[] = []
  try {
    const sessionFile = join(dir, 'session.json'), file = join(dir, 'clip.wav')
    await writeMuseSession(sessionFile, { baseUrl: 'https://muse.test', cookie: '__Host-muse=fixture-session', username: 'alice' })
    await writeFile(file, 'fixture audio')
    const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-in', username: 'alice', verified: false })
    const asr = new MuseAsrClient({ baseUrl: 'https://muse.test', sessionFile, requestTimeoutMs: 1000,
      fetcher: async (_url, init) => { headers.push(new Headers(init?.headers)); return new Response(JSON.stringify({ id, status: 'processing', purpose: 'screenplay', service_version: 'standard-v2', app_key: 'private-provider-value' })) },
    })
    await context.plugin(MuseAccountService, { controller: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') }, status, login: async () => { throw new Error('Unused fixture login') }, logout: status }, asr })
    const service = context.get('museAccount') as MuseAccountService
    expect(await service.submitAudio(file, id, 'a'.repeat(64), 'zh', 'screenplay')).toEqual({ id, status: 'processing', purpose: 'screenplay', service_version: 'standard-v2' })
    await service.audioStatus(id)
    expect(headers.map(row => row.get('x-muse-asr-purpose'))).toEqual(['screenplay', null])
    expect(remoteMethods(service).map(entry => entry.method)).toEqual(['dataBoards', 'dataPeriod', 'dataStock', 'dataRush', 'dataWork', 'dataWorks', 'dataRankOptions', 'dataRank', 'dataCollector', 'connectorStates', 'jubianConsoleSave', 'adminSystems', 'adminPeople', 'adminUsage', 'adminRecords', 'adminAdministrators', 'adminPrepareRole', 'adminConfirmRole', 'generationJobs', 'generationJob', 'generationMedia', 'videoModels', 'videoEstimate', 'videoBatch', 'videoBatchActivity', 'videoBatchStop', 'feedback', 'credit', 'creditSpent', 'status', 'details', 'usage', 'computers', 'login', 'logout', 'startBrowserLogin', 'checkBrowserLogin', 'cancelBrowserLogin'])
    const controller = new AbortController(), reason = new Error('cancelled service call')
    controller.abort(reason)
    await expect(service.submitAudio(file, id, 'a'.repeat(64), 'zh', 'screenplay', controller.signal)).rejects.toBe(reason)
    await expect(service.audioStatus(id, controller.signal)).rejects.toBe(reason)
    expect(headers).toHaveLength(2)
  } finally {
    await context.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

it('orders account refresh and disconnect operations and returns an explicit feedback receipt', async () => {
  const context = new Context(), operations: string[] = []
  contexts.push(context)
  const signedOut = { state: 'signed-out' } as const
  await context.plugin(MuseAccountService, { controller: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async () => { operations.push('status'); return signedOut },
    login: async () => { operations.push('login'); return { outcome: 'signed-in', status: { state: 'signed-in', username: 'writer', verified: true } } },
    logout: async () => { operations.push('logout'); return signedOut },
  }, models: { refresh: async () => { operations.push('models') } }, remote: {
    refresh: async () => { operations.push('remote') }, pause: async () => { operations.push('pause') },
  }, feedback: { submit: async () => ({ id: 'feedback' as never, revision: 1 }) } })
  const service = context.get('museAccount') as MuseAccountService
  expect(await service.status({})).toEqual(signedOut)
  await service.login({ username: 'writer', password: 'password', registerIfMissing: false })
  expect(await service.logout()).toEqual(signedOut)
  expect(operations).toEqual(['status', 'remote', 'models', 'login', 'remote', 'models', 'pause', 'logout', 'models'])
  expect(await service.feedback({ sessionId: 'session' as never, target: { kind: 'session' }, includeDiagnostics: false }))
    .toEqual({ id: 'feedback', revision: 1 })
})

it('returns login success and keeps the saved session when the model catalog refresh fails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-login-refresh-'))
  const context = new Context()
  contexts.push(context)
  const warn = vi.spyOn(context.logger, 'warn').mockImplementation(() => undefined)
  const sessionFile = join(dir, 'session.json')
  const controller = new MuseAccountController({
    baseUrl: 'https://muse.test', sessionFile,
    gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
      signIn: async () => '__Host-muse=saved-session',
      register: async () => { throw new Error('unexpected registration') },
      identity: async () => ({ username: 'writer' }),
      signOut: async () => {},
    },
  })
  try {
    await context.plugin(MuseAccountService, { controller, models: {
      refresh: async () => { throw new MuseGatewayError('gateway-unavailable') },
    } })
    const service = context.get('museAccount') as MuseAccountService

    await expect(service.login({ username: 'writer', password: 'password', registerIfMissing: false }))
      .resolves.toEqual({ outcome: 'signed-in', status: { state: 'signed-in', username: 'writer', verified: true } })
    expect(await readMuseSession(sessionFile, 'https://muse.test')).toMatchObject({
      username: 'writer', cookie: '__Host-muse=saved-session',
    })
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'Muse model catalog refresh failed after login; the saved account remains signed in.',
      expect.objectContaining({ code: 'gateway-unavailable' }),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('continues to model refresh and returns login success when desktop refresh fails', async () => {
  const context = new Context(), operations: string[] = []
  contexts.push(context)
  const warn = vi.spyOn(context.logger, 'warn').mockImplementation(() => undefined)
  await context.plugin(MuseAccountService, { controller: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async () => ({ state: 'signed-out' }),
    login: async () => { operations.push('login'); return { outcome: 'signed-in', status: { state: 'signed-in', username: 'writer', verified: true } } },
    logout: async () => ({ state: 'signed-out' }),
  }, remote: {
    refresh: async () => { operations.push('remote'); throw new Error('private desktop refresh detail') },
    pause: async () => {},
  }, models: { refresh: async () => { operations.push('models') } } })
  const service = context.get('museAccount') as MuseAccountService

  await expect(service.login({ username: 'writer', password: 'password', registerIfMissing: false }))
    .resolves.toMatchObject({ outcome: 'signed-in', status: { state: 'signed-in', username: 'writer' } })
  expect(operations).toEqual(['login', 'remote', 'models'])
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    'Muse desktop connection refresh failed after login; the saved account remains signed in.',
    expect.objectContaining({ message: 'private desktop refresh detail' }),
  )
})

it('returns the saved account after restart when desktop and model refreshes fail', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-status-refresh-'))
  const context = new Context(), operations: string[] = []
  contexts.push(context)
  const warn = vi.spyOn(context.logger, 'warn').mockImplementation(() => undefined)
  const sessionFile = join(dir, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl: 'https://muse.test', cookie: '__Host-muse=saved-session', username: 'writer' })
  const controller = new MuseAccountController({ baseUrl: 'https://muse.test', sessionFile, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new Error('unused') }, register: async () => { throw new Error('unused') },
    identity: async () => { throw new Error('local status must not verify') }, signOut: async () => {},
  } })
  try {
    await context.plugin(MuseAccountService, { controller, remote: {
      refresh: async () => { operations.push('remote'); throw new Error('private desktop refresh detail') }, pause: async () => {},
    }, models: { refresh: async () => { operations.push('models'); throw new MuseGatewayError('gateway-unavailable') } } })
    const service = context.get('museAccount') as MuseAccountService

    await expect(service.status({ verify: false }))
      .resolves.toEqual({ state: 'signed-in', username: 'writer', verified: false })
    expect(operations).toEqual(['remote', 'models'])
    expect(await readMuseSession(sessionFile, 'https://muse.test')).toMatchObject({ username: 'writer' })
    expect(warn).toHaveBeenNthCalledWith(1,
      'Muse desktop connection refresh failed while reading account status; the saved account state remains authoritative.',
      expect.objectContaining({ message: 'private desktop refresh detail' }),
    )
    expect(warn).toHaveBeenNthCalledWith(2,
      'Muse model catalog refresh failed while reading account status; the saved account state remains authoritative.',
      expect.objectContaining({ code: 'gateway-unavailable' }),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('clears a session rejected by explicit identity verification even when follow-up refreshes fail', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-status-rejected-'))
  const context = new Context()
  contexts.push(context)
  vi.spyOn(context.logger, 'warn').mockImplementation(() => undefined)
  const sessionFile = join(dir, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl: 'https://muse.test', cookie: '__Host-muse=expired-session', username: 'writer' })
  const controller = new MuseAccountController({ baseUrl: 'https://muse.test', sessionFile, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new Error('unused') }, register: async () => { throw new Error('unused') },
    identity: async () => { throw new MuseGatewayError('invalid-credentials') }, signOut: async () => {},
  } })
  try {
    await context.plugin(MuseAccountService, { controller, remote: {
      refresh: async () => { throw new Error('desktop cleanup unavailable') }, pause: async () => {},
    }, models: { refresh: async () => { throw new MuseGatewayError('gateway-unavailable') } } })
    const service = context.get('museAccount') as MuseAccountService

    await expect(service.status({ verify: true })).resolves.toEqual({ state: 'signed-out', expired: true })
    expect(await readMuseSession(sessionFile, 'https://muse.test')).toBeNull()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps the saved session and skips refreshes when explicit identity verification cannot reach the gateway', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-status-unavailable-'))
  const context = new Context()
  contexts.push(context)
  const sessionFile = join(dir, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl: 'https://muse.test', cookie: '__Host-muse=saved-session', username: 'writer' })
  const controller = new MuseAccountController({ baseUrl: 'https://muse.test', sessionFile, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new Error('unused') }, register: async () => { throw new Error('unused') },
    identity: async () => { throw new MuseGatewayError('gateway-unavailable') }, signOut: async () => {},
  } })
  const remote = { refresh: vi.fn(async () => {}), pause: async () => {} }
  const models = { refresh: vi.fn(async () => {}) }
  try {
    await context.plugin(MuseAccountService, { controller, remote, models })
    const service = context.get('museAccount') as MuseAccountService

    await expect(service.status({ verify: true })).rejects.toMatchObject({ code: 'muse-account/gateway-unavailable' })
    expect(await readMuseSession(sessionFile, 'https://muse.test')).toMatchObject({ username: 'writer' })
    expect(remote.refresh).not.toHaveBeenCalled()
    expect(models.refresh).not.toHaveBeenCalled()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it.each(['username-taken', 'rate-limited', 'registration-disabled', 'gateway-unavailable', 'gateway-rejected', 'input'] as const)(
  'bounds login failure text for %s', async (failure) => {
    const context = new Context(); contexts.push(context)
    await context.plugin(MuseAccountService, { controller: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
      status: async () => ({ state: 'signed-out' }), logout: async () => ({ state: 'signed-out' }),
      login: async () => { throw failure === 'input' ? new MuseAccountInputError() : new MuseGatewayError(failure) },
    } })
    const service = context.get('museAccount') as MuseAccountService
    await expect(service.login({ username: 'writer', password: 'password', registerIfMissing: false }))
      .rejects.toMatchObject({ code: `muse-account/${failure === 'input' ? 'invalid-input' : failure === 'username-taken' ? 'invalid-credentials' : failure}`, details: {} })
  },
)

it('keeps logout and feedback failures fixed and reports missing cloud transcription explicitly', async () => {
  const context = new Context(); contexts.push(context)
  await context.plugin(MuseAccountService, { controller: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async () => ({ state: 'signed-out' }), login: async () => { throw new Error('unused') },
    logout: async () => { throw new Error('PRIVATE_STORAGE') },
  }, feedback: { submit: async () => { throw new Error('PRIVATE_RECEIPT') } } })
  const service = context.get('museAccount') as MuseAccountService
  await expect(service.logout()).rejects.toMatchObject({ code: 'muse-account/storage-failed' })
  await expect(service.feedback({ sessionId: 'session' as never, target: { kind: 'session' }, includeDiagnostics: false }))
    .rejects.toMatchObject({ code: 'muse-feedback/unavailable' })
  await expect(service.submitAudio('/missing', 'id', 'digest', 'zh')).rejects.toThrow('unavailable')
  await expect(service.audioStatus('id')).rejects.toThrow('unavailable')
  await expect(service.audioServices()).rejects.toThrow('unavailable')
})

it('preserves a recognized feedback refusal without forwarding its local detail', async () => {
  const context = new Context(); contexts.push(context)
  await context.plugin(MuseAccountService, { controller: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status: async () => ({ state: 'signed-out' }), login: async () => { throw new Error('unused') }, logout: async () => ({ state: 'signed-out' }),
  }, feedback: { submit: async () => { throw new MuseFeedbackError('account-changed') } } })
  const service = context.get('museAccount') as MuseAccountService
  await expect(service.feedback({ sessionId: 'session' as never, target: { kind: 'session' }, includeDiagnostics: false }))
    .rejects.toMatchObject({ code: 'muse-feedback/account-changed' })
})

it('keeps voice coordination Host-only and explicitly reports a missing provider', async () => {
  const context = new Context(); contexts.push(context)
  const controller = { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') }, status: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }),
    login: async () => { throw new Error('Unused') }, logout: async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' }) }
  await context.plugin(MuseAccountService, { controller })
  const service = context.get('museAccount') as MuseAccountService
  const request = { action: 'read' as const, script_id: 2708, character_id: 'zhou', voice_period_id: 'adult', operation_key: 'original-key' }
  await expect(service.requestVoiceSlot(request, 'private-provider')).rejects.toMatchObject({ code: 'not-configured' })
  expect(remoteMethods(service).map(row => row.method)).not.toContain('requestVoiceSlot')
  const next = new Context(); contexts.push(next)
  const calls: string[] = []
  await next.plugin(MuseAccountService, { controller, voiceSlots: { request: async (value, token) => {
    expect(value).toEqual(request); calls.push(token); return { state: 'available' }
  } } })
  expect(await next.museAccount.requestVoiceSlot(request, 'private-provider')).toEqual({ state: 'available' })
  expect(calls).toEqual(['private-provider'])
})

it('verifies the login owner through a single identity request without Remote exposure, model or device refresh', async () => {
  const context = new Context(), home = await mkdtemp(join(tmpdir(), 'muse-verified-login-'))
  contexts.push(context); homes.push(home)
  const baseUrl = 'http://127.0.0.1:4590', sessionFile = join(home, 'session.json')
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ username: 'writer', accountId: '0123456789abcdef' }))
  const controller = new MuseAccountController({ baseUrl, sessionFile, gateway: createMuseAccountGateway(baseUrl, 5_000, fetcher) })
  const refresh = vi.fn(async () => {})
  await context.plugin(MuseAccountService, { controller, loginIdentity: () => controller.loginIdentity(),
    models: { refresh }, remote: { refresh, pause: async () => {} } })
  const service = context.museAccount
  expect(remoteMethods(service).map(row => row.method)).not.toContain('verifiedLoginOwner')
  expect(await service.verifiedLoginOwner()).toBeUndefined()
  expect(fetcher).not.toHaveBeenCalled()
  await writeMuseSession(sessionFile, { baseUrl, username: 'writer', cookie: '__Host-muse-dev=synthetic' })
  expect(await service.verifiedLoginOwner()).toEqual({
    id: '0123456789abcdef', username: 'writer', origin: baseUrl, login: await service.loginIdentity(),
  })
  expect(fetcher.mock.calls.map(([url]) => url instanceof Request ? url.url : String(url))).toEqual([baseUrl + '/api/muse.account'])
  expect(refresh).not.toHaveBeenCalled()
})

it('reads the saved login identity only where the product supplies one', async () => {
  const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status, logout: status, login: async () => { throw Error('Unused login') }, details: async () => { throw Error('Unused details') },
    usage: async () => { throw Error('Unused usage') } }
  const context = new Context()
  contexts.push(context)
  await context.plugin(MuseAccountService, { controller, loginIdentity: async () => 'host-private' })
  expect(await context.museAccount.loginIdentity()).toBe('host-private')
  expect(remoteMethods(context.museAccount).map(row => row.method)).not.toContain('loginIdentity')
  const none = new Context()
  contexts.push(none)
  await none.plugin(MuseAccountService, { controller })
  await expect(none.museAccount.loginIdentity()).rejects.toMatchObject({ code: 'gateway-unavailable' })
  await expect(context.museAccount.verifiedLoginOwner()).rejects.toMatchObject({ code: 'gateway-unavailable' })
})

it('reads generations through the clients it was given, and says what failed as fixed codes with the server\'s sentence', async () => {
  const context = new Context()
  contexts.push(context)
  const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status, logout: status, login: async () => { throw new Error('Unused fixture login') }, details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') } }
  const page = { items: [], next: null }
  const media = vi.fn(async () => [])
  const job = vi.fn(async () => { throw new MuseGenerationError('forbidden', '你没有权限看这条生成记录') })
  const records = vi.fn(async (): Promise<typeof page> => { throw new MuseGenerationRecordsError('cursor-mismatch') })
  await context.plugin(MuseAccountService, { controller, generation: { job, media }, generationRecords: { records } })
  const service = context.get('museAccount') as MuseAccountService
  await expect(service.generationJobs({ cursor: 'c1' })).rejects.toMatchObject({ code: 'muse-gen/cursor-mismatch', details: {} })
  await expect(service.generationJob('g1')).rejects.toMatchObject({ code: 'muse-gen/forbidden', details: { reason: '你没有权限看这条生成记录' } })
  expect(await service.generationMedia(['o1'], 'thumb')).toEqual([])
  expect(media).toHaveBeenCalledWith(['o1'], undefined, 'thumb')
  records.mockImplementationOnce(async () => page)
  expect(await service.generationJobs({})).toBe(page)
  const without = new Context()
  contexts.push(without)
  await without.plugin(MuseAccountService, { controller })
  await expect((without.get('museAccount') as MuseAccountService).generationJob('g1')).rejects.toMatchObject({ code: 'muse-gen/not-offered' })
})

it('reads video batches, their estimates and the video models through the batches it was given', async () => {
  const context = new Context()
  contexts.push(context)
  const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status, logout: status, login: async () => { throw new Error('Unused fixture login') }, details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') } }
  const view = { batch_id: 'vb0123456789', state: 'awaiting' }
  const activities = { batches: [], more: 0 }
  const batches = {
    view: vi.fn(() => view),
    activity: vi.fn(() => activities),
    stop: vi.fn(async () => 'dropped' as const),
    estimate: vi.fn(async () => view),
    models: vi.fn(async () => [{ id: 'seedance-2', status: 'available' }]),
    listing: vi.fn(async (): Promise<{ models: object[]; resolution_note?: string }> =>
      ({ models: [{ id: 'seedance-2', status: 'available' }], resolution_note: '480p 便宜，是常用的' })),
  }
  await context.plugin(MuseAccountService, { controller, videoBatches: batches as never })
  const service = context.get('museAccount') as MuseAccountService
  expect(await service.videoModels()).toEqual([{ id: 'seedance-2', status: 'available' }])
  // A card that shows the gateway's resolution remark reads it with the models.
  expect(await service.videoModelListing()).toEqual({ models: [{ id: 'seedance-2', status: 'available' }], resolution_note: '480p 便宜，是常用的' })
  batches.listing.mockResolvedValueOnce({ models: [] })
  expect(await service.videoModelListing()).toEqual({ models: [] })
  expect(await service.videoBatch('vb0123456789', '3')).toBe(view)
  expect(batches.view).toHaveBeenCalledWith('vb0123456789', '3')
  expect(await service.videoEstimate('vb0123456789', { ratio: '9:16', from_episode: '1', to_episode: '10' })).toBe(view)
  expect(batches.estimate).toHaveBeenCalledWith('vb0123456789', { ratio: '9:16', from_episode: '1', to_episode: '10' })
  // A card that still sends a sound choice has it dropped: sound is the model's own.
  expect(await service.videoEstimate('vb0123456789', { model: 'seedance-2', resolution: '480p', audio: false } as never)).toBe(view)
  expect(batches.estimate).toHaveBeenLastCalledWith('vb0123456789', { model: 'seedance-2', resolution: '480p' })
  await expect(service.videoEstimate('vb0123456789', { ratio: '5:4' })).rejects.toMatchObject({ code: 'muse-gen/invalid-input' })
  await expect(service.videoBatch('not-a-batch')).rejects.toMatchObject({ code: 'muse-gen/invalid-input' })
  expect(await service.videoBatchActivity([SessionId('chat-1'), SessionId('part-1')])).toBe(activities)
  expect(batches.activity).toHaveBeenCalledWith(new Set(['chat-1', 'part-1']))
  await service.videoBatchStop('vb0123456789')
  expect(batches.stop).toHaveBeenCalledWith('vb0123456789')
  await expect(service.videoBatchStop('not-a-batch')).rejects.toMatchObject({ code: 'muse-gen/invalid-input' })
  const without = new Context()
  contexts.push(without)
  await without.plugin(MuseAccountService, { controller })
  await expect((without.get('museAccount') as MuseAccountService).videoModels()).rejects.toMatchObject({ code: 'muse-gen/not-offered' })
  await expect((without.get('museAccount') as MuseAccountService).saveVideoSettings('chat-1', { model: 'seedance-2' }))
    .rejects.toMatchObject({ code: 'muse-gen/not-offered' })
})

it('saves the video settings the person picked as the Bot\'s, and refuses a pick the gateway does not offer or a Session of no Bot', async () => {
  const context = new Context()
  contexts.push(context)
  const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status, logout: status, login: async () => { throw new Error('Unused fixture login') }, details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') } }
  const batches = { models: vi.fn(async () => [{ id: 'seedance-2', status: 'available', resolutions: ['480p', '720p'] }]) }
  await context.plugin(MuseAccountService, { controller, videoBatches: batches as never })
  const service = context.get('museAccount') as MuseAccountService
  await expect(service.saveVideoSettings('chat-1', { model: 'seedance-2' })).rejects.toMatchObject({ code: 'muse-gen/unavailable' })
  let stored: unknown = { model: 'old', ratio: '9:16', seconds: 'script', saved_at: 'x' }
  const settings = { get: vi.fn(async () => stored),
    set: vi.fn(async (_session: string, _name: string, value: unknown) => { stored = value }) }
  context.provide('museBotSettings', settings)
  const time = expect.any(String) as string
  expect(await service.saveVideoSettings('chat-1', { model: 'seedance-2', resolution: '720p' }))
    .toEqual({ model: 'seedance-2', resolution: '720p', ratio: '9:16', seconds: 'script', saved_at: time })
  expect(settings.get).toHaveBeenCalledWith('chat-1', 'video')
  expect(settings.set).toHaveBeenCalledWith('chat-1', 'video', { model: 'seedance-2', resolution: '720p', ratio: '9:16', seconds: 'script', saved_at: time })
  await expect(service.saveVideoSettings('chat-1', { model: 'kling-9' })).rejects.toMatchObject({ code: 'muse-gen/invalid-input',
    details: { reason: '网关现在没有视频模型 kling-9。能用的：seedance-2。' } })
  await expect(service.saveVideoSettings('chat-1', { model: 'seedance-2', resolution: '1080p' })).rejects.toMatchObject({ code: 'muse-gen/invalid-input',
    details: { reason: 'seedance-2 没有 1080p，可选 480p、720p。' } })
  expect(settings.set).toHaveBeenCalledTimes(1)
  settings.set.mockRejectedValueOnce(Object.assign(new Error('not a Bot'), { code: 'bot/not-a-bot' }))
  await expect(service.saveVideoSettings('plain-1', { model: 'seedance-2' })).rejects.toMatchObject({ code: 'muse-gen/invalid-input',
    details: { reason: '这个对话不属于任何 Bot，存不了视频设置。' } })
  settings.set.mockRejectedValueOnce(new Error('disk full'))
  await expect(service.saveVideoSettings('chat-1', { model: 'seedance-2' })).rejects.toMatchObject({ code: expect.stringMatching(/^muse-gen\//u) as string })
})

it.each([
  ['a refused login is removed, reported as expired and announced once', new MuseGatewayError('invalid-credentials')],
  ['an accepted login stays saved without an announcement', undefined],
  ['an unconfirmed login stays saved and the failure is only logged', new MuseGatewayError('gateway-unavailable')],
] as const)('after the relay refuses the desktop connection, %s', async (_name, failure) => {
  const context = new Context(), home = await mkdtemp(join(tmpdir(), 'muse-account-refusal-'))
  contexts.push(context); homes.push(home)
  const baseUrl = 'https://muse.example', sessionFile = join(home, 'session.json')
  const controller = new MuseAccountController({ baseUrl, sessionFile, gateway: { details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    signIn: async () => { throw new Error('Unused fixture sign-in') }, register: async () => { throw new Error('Unused fixture registration') },
    signOut: async () => {}, identity: async () => { if (failure !== undefined) throw failure; return { username: 'writer' } },
  } })
  const refresh = vi.fn(async () => {})
  await context.plugin(MuseAccountService, { controller, remote: { refresh, pause: async () => {} } })
  const service = context.get('museAccount') as MuseAccountService
  await writeMuseSession(sessionFile, { baseUrl, cookie: '__Host-muse=saved', username: 'writer' })
  await service.status({ verify: false })
  const changes = vi.fn()
  context.on('muse-account/session-changed', changes)
  const warn = vi.spyOn(context.logger, 'warn').mockImplementation(() => undefined)
  refresh.mockClear()

  context.emit('muse-account/desktop-refused')
  await vi.waitFor(() => { expect(failure?.code === 'gateway-unavailable' ? warn : refresh).toHaveBeenCalled() })

  if (failure?.code === 'invalid-credentials') {
    expect(await readMuseSession(sessionFile, baseUrl)).toBeNull()
    expect(await service.status({ verify: false })).toEqual({ state: 'signed-out', expired: true })
    expect(changes).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    return
  }
  expect(await readMuseSession(sessionFile, baseUrl)).toMatchObject({ cookie: '__Host-muse=saved' })
  expect(changes).not.toHaveBeenCalled()
  if (failure === undefined) expect(warn).not.toHaveBeenCalled()
  else expect(warn).toHaveBeenCalledWith('Muse login could not be confirmed after the desktop connection was refused', expect.objectContaining({ code: 'muse-account/gateway-unavailable' }))
})

it('reports the gateway connectors with their web pages, and maps refusals to fixed codes', async () => {
  const signedOut = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status: signedOut, logout: signedOut, login: async () => { throw new Error('Unused fixture login') },
    details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') } }
  const states = vi.fn<() => Promise<MuseConnectorState[]>>(async () => [{ id: 'drama-shell', state: 'expired', checked_at: 1 }, { id: 'jubian', state: 'ready' }])
  const connectors = { states, pageUrl: (id?: string) => `https://muse.test/console/connectors?c=${id}` }
  const context = new Context(); contexts.push(context)
  await context.plugin(MuseAccountService, { controller, connectors })
  const service = context.get('museAccount') as MuseAccountService
  const caller = (kind: string) => context.extend({ invocation: { peer: { principal: { kind } } } }).museAccount
  await expect(caller('guest').connectorStates()).rejects.toMatchObject({ code: 'muse-connector/forbidden', details: {} })
  expect(states).not.toHaveBeenCalled()
  expect(await caller('owner').connectorStates()).toEqual({ connectors: [
    { id: 'nexus', state: 'none', page: 'https://muse.test/console/connectors?c=nexus' },
    { id: 'drama-shell', state: 'expired', page: 'https://muse.test/console/connectors?c=drama-shell' },
    { id: 'jubian', state: 'ready', page: 'https://muse.test/console/connectors?c=jubian' },
  ] })
  states.mockResolvedValueOnce([{ id: 'jubian-billing', state: 'failed', checked_at: 1, reason: '测试时连不上对方服务，稍后会再试' }])
  expect((await service.connectorStates()).connectors).toEqual([
    { id: 'nexus', state: 'none', page: 'https://muse.test/console/connectors?c=nexus' },
    { id: 'drama-shell', state: 'none', page: 'https://muse.test/console/connectors?c=drama-shell' },
    { id: 'jubian', state: 'none', page: 'https://muse.test/console/connectors?c=jubian' },
    { id: 'jubian-billing', state: 'failed', page: 'https://muse.test/console/connectors?c=jubian-billing', reason: '测试时连不上对方服务，稍后会再试' },
  ])
  states.mockRejectedValueOnce(new MuseConnectorError('sign-in-required'))
  await expect(service.connectorStates()).rejects.toMatchObject({ code: 'muse-connector/sign-in-required', details: {} })
  const without = new Context(); contexts.push(without)
  await without.plugin(MuseAccountService, { controller })
  await expect((without.get('museAccount') as MuseAccountService).connectorStates()).rejects.toMatchObject({ code: 'muse-connector/unavailable' })
  await expect((without.get('museAccount') as MuseAccountService).computers()).rejects.toMatchObject({ code: 'muse-account/gateway-unavailable' })
})

it('discards connector metadata from a replaced login and stops before any request after sign-out', async () => {
  const unused = async (): Promise<never> => { throw new Error('unexpected account operation') }
  const controller = { status: unused, logout: unused, login: unused, details: unused, usage: unused }
  const loginIdentity = vi.fn<() => Promise<string>>().mockResolvedValueOnce('before').mockResolvedValueOnce('after')
    .mockRejectedValueOnce(new MuseGatewayError('invalid-credentials'))
  const states = vi.fn<() => Promise<MuseConnectorState[]>>(async () => [{ id: 'jubian', state: 'ready' }])
  const pageUrl = vi.fn(() => 'https://muse.example/connectors')
  const context = new Context(); contexts.push(context)
  await context.plugin(MuseAccountService, { controller, loginIdentity, connectors: { states, pageUrl } })
  const owner = context.extend({ invocation: { peer: { principal: { kind: 'owner' } } } }).museAccount
  await expect(owner.connectorStates()).rejects.toMatchObject({ code: 'muse-connector/unavailable', details: {} })
  await expect(owner.connectorStates()).rejects.toMatchObject({ code: 'muse-connector/sign-in-required', details: {} })
  expect(states).toHaveBeenCalledOnce()
  expect(pageUrl).not.toHaveBeenCalled()
})

it('reports the latest copy of the desktop 剧变 token to the console, and is unavailable where no copy is made', async () => {
  const signedOut = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status: signedOut, logout: signedOut, login: async () => { throw new Error('Unused fixture login') },
    details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') } }
  const latest = vi.fn(async () => ({ state: 'saved' as const, connector: 'ready' as const }))
  const context = new Context(); contexts.push(context)
  await context.plugin(MuseAccountService, { controller, jubianConsole: { latest } })
  expect(await (context.get('museAccount') as MuseAccountService).jubianConsoleSave()).toEqual({ state: 'saved', connector: 'ready' })
  const without = new Context(); contexts.push(without)
  await without.plugin(MuseAccountService, { controller })
  await expect((without.get('museAccount') as MuseAccountService).jubianConsoleSave()).rejects.toMatchObject({ code: 'muse-connector/unavailable' })
})

it('exposes no fill-in card save method to an owner or a guest', async () => {
  const signedOut = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  const controller = { status: signedOut, logout: signedOut, login: async () => { throw new Error('Unused fixture login') },
    details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') } }
  const context = new Context(); contexts.push(context)
  await context.plugin(MuseAccountService, { controller })
  for (const kind of ['owner', 'guest'] as const) {
    const service = context.extend({ invocation: { peer: { principal: { kind } } } }).museAccount
    expect(remoteMethods(service).map(entry => entry.method)).not.toContain('connectorCardSave')
    expect('connectorCardSave' in service).toBe(false)
  }
})
