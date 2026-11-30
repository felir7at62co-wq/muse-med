// @vitest-environment jsdom

import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel, type HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import { ConversationEventRegistry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LayoutFeatureEntry, LayoutFeatureEntryId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ResourceProtocol, ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type {
  MuseAccountLoginResult, MuseAccountStatus, MuseBrowserLoginId, MuseBrowserLoginResult, MuseDataBoardPreview, MuseFeedbackReceipt,
} from '@deepseek-ai/dsh-muse-account/types'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { FeedbackDelivery } from '@deepseek-ai/dsh-client-ui-message-feedback/client'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup, waitFor } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { MuseAccountSection } from '../src/client/MuseAccountSection.tsx'
import type { MuseAccountInjected } from '../src/client/MuseAccountSection.tsx'
import { SessionSeq, type SessionId } from '@deepseek-ai/dsh-session/types'
import type { MessageId } from '@deepseek-ai/dsh-api-remotes/client'
import { inject, mountMuseAccountSettings, NS } from '../src/client/mount.ts'
import { apply } from '../src/client/index.ts'

vi.mock('@deepseek-ai/dsh-muse-account/remote', () => ({
  default: { package: '@deepseek-ai/dsh-muse-account', descriptors: [] },
}))

usePinnedBrowserLanguages('zh-CN')
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-muse-account', descriptors: [] }

async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const disposeMount = vi.fn(() => Promise.resolve())
  const mount = vi.fn(() => Promise.resolve(disposeMount))
  const status = vi.fn(async (): Promise<RemoteResult<MuseAccountStatus>> => ({ ok: true, value: { state: 'signed-out' } }))
  const dataBoardRanking = vi.fn(async (): Promise<RemoteResult<MuseDataBoardPreview>> => ({
    ok: true, value: { boardName: '综合热播榜', date: null, rows: [] },
  }))
  const details = vi.fn(async () => ({ ok: false as const, error: { code: 'muse-account/gateway-unavailable', message: 'private detail' } }))
  const login = vi.fn(async (): Promise<RemoteResult<MuseAccountLoginResult>> => ({
    ok: false, error: new RemoteError('muse-account/invalid-credentials', 'private', {}),
  }))
  const logout = vi.fn(async () => ({ ok: true as const, value: { state: 'signed-out' as const } }))
  const browser = {
    startBrowserLogin: vi.fn(async () => ({ ok: false as const, error: { code: 'muse-account/gateway-unavailable', message: 'private' } })),
    checkBrowserLogin: vi.fn(async (_id: string): Promise<RemoteResult<MuseBrowserLoginResult>> => ({ ok: true, value: { state: 'pending' } })),
    cancelBrowserLogin: vi.fn(async (_id: string) => ({ ok: true as const, value: { state: 'signed-out' as const } })),
  }
  const feedback = vi.fn(async (_request: unknown): Promise<RemoteResult<MuseFeedbackReceipt>> => ({
    ok: true, value: { id: 'a'.repeat(32) as MuseFeedbackReceipt['id'], revision: 1 },
  }))
  ctx.provide('remote', {
    $mount: mount,
    get museAccount() {
      return ctx.get('remote.museAccount') as {
        status: typeof status
        details: typeof details
        login: typeof login
        logout: typeof logout
        feedback: typeof feedback
        dataBoardRanking: typeof dataBoardRanking
      } & typeof browser
    },
  })
  ctx.provide('remote.museAccount', { status, details, login, logout, feedback, dataBoardRanking, ...browser })
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    'settings.section': { kind: 'list', scope: 'root' },
    'settings.launcher': { kind: 'single', scope: 'root' },
    'settings.onboarding': { kind: 'list', scope: 'root' },
    'conversation.chat.node': { kind: 'keyed', scope: 'session' },
  } } as never, () => null)
  return { ctx, slots, locale, mount, disposeMount, status, details, login, logout, feedback, dataBoardRanking, ...browser }
}

async function featureBench() {
  vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', {
    feedbackUrl: 'https://muse.example/feedback',
    dataBoardUrl: 'https://muse.example/console/data',
    consoleUrl: 'https://muse.example/console',
  })
  const b = await bench()
  const entries = createSnapshotStore<readonly LayoutFeatureEntry[]>([])
  const events = new ConversationEventRegistry(b.ctx)
  const providers = new Map<ResourceProtocol, ResourceProvider<ResourceProtocol>>()
  b.ctx.provide('layout', { featureEntries: entries })
  b.ctx.provide('uiConversation', { events })
  b.ctx.provide('resources', { register(provider: ResourceProvider<ResourceProtocol>) {
    providers.set(provider.protocol, provider)
    return () => { providers.delete(provider.protocol) }
  } })
  const dispose = await mountMuseAccountSettings(b.ctx, REMOTE)
  await waitFor(() => { expect(events.entries()).toHaveLength(1) })
  return { ...b, entries, events, providers, dispose }
}

async function readResource(b: Awaited<ReturnType<typeof featureBench>>, protocol: 'muse-data-board' | 'muse-feature-admin',
  suffix: string, signal = new AbortController().signal): Promise<RemoteResult<unknown>[]> {
  const provider = b.providers.get(protocol)
  if (provider === undefined) throw new Error('Missing feature resource provider')
  const frames: RemoteResult<unknown>[] = []
  for await (const frame of provider.open('dsh-resource://' + protocol + '/' + suffix, { signal })) frames.push(frame)
  return frames
}

describe('MUSE account browser plugin', () => {
  it('refuses the generated Remote contribution without its explicit mock', async () => {
    await expect(vi.importActual('@deepseek-ai/dsh-muse-account/remote'))
      .rejects.toThrow('Generated Remote contribution requires an explicit owning-test mock')
  })

  it('binds the browser entry to its generated namespace contribution', async () => {
    const b = await bench(), dispose = await apply(b.ctx)
    expect(b.mount).toHaveBeenCalledExactlyOnceWith(REMOTE)
    expect(b.slots.entries('settings.section')).toHaveLength(1)
    await dispose()
    await b.ctx.fiber.dispose()
  })

  it('reports only a bounded code when feedback delivery is refused', async () => {
    vi.stubGlobal('dshDesktop', { productName: 'muse-med' })
    vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', { feedbackUrl: 'https://muse.example/feedback' })
    const b = await bench(), dispose = await mountMuseAccountSettings(b.ctx, REMOTE)
    b.feedback.mockResolvedValueOnce({
      ok: false, error: new RemoteError('muse-account/gateway-unavailable', 'private gateway credentials', {}),
    })
    const delivery = b.ctx.get('feedbackDelivery') as FeedbackDelivery
    expect(await delivery.submit('session-one' as SessionId, { kind: 'session' }, { category: 'other' }, false))
      .toEqual({ ok: false, error: { code: 'muse-account/gateway-unavailable', message: 'MUSE feedback was not confirmed' } })
    await dispose()
    await b.ctx.fiber.dispose()
  })

  it('releases the mounted Remote contribution when desktop configuration rejects', async () => {
    vi.stubGlobal('dshDesktop', { productName: 'muse-med' })
    vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', { feedbackUrl: 'http://muse.example/feedback' })
    const b = await bench()
    await expect(mountMuseAccountSettings(b.ctx, REMOTE)).rejects.toThrow()
    expect(b.disposeMount).toHaveBeenCalledOnce()
    expect(b.slots.entries('settings.section')).toHaveLength(0)
    expect(b.ctx.get('feedbackDelivery')).toBeUndefined()
    await b.ctx.fiber.dispose()
  })
  it('requires a feedback destination for the Muse Desktop launcher', async () => {
    vi.stubGlobal('dshDesktop', { productName: 'muse-med' })
    const b = await bench()
    await expect(mountMuseAccountSettings(b.ctx, REMOTE)).rejects.toThrow()
    expect(b.disposeMount).toHaveBeenCalledOnce()
    expect(b.slots.entries('settings.launcher')).toHaveLength(0)
  })
  it('delivers both feedback targets through Muse and releases the sender with the product scope', async () => {
    vi.stubGlobal('dshDesktop', { productName: 'muse-med' })
    vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', { feedbackUrl: 'https://muse.example/feedback' })
    const b = await bench(), dispose = await mountMuseAccountSettings(b.ctx, REMOTE)
    const delivery = b.ctx.get('feedbackDelivery') as FeedbackDelivery, sessionId = 'one-session' as SessionId
    expect(await delivery.submit(sessionId, { kind: 'session' }, { category: 'resource-cost', text: 'too much' }, false))
      .toEqual({ ok: true, receiptId: 'a'.repeat(32) })
    await delivery.submit(sessionId, { kind: 'message', messageId: 'one-message' as MessageId, rating: 'negative' }, { category: 'task-result' }, true)
    expect(b.feedback.mock.calls.map(([request]) => request)).toEqual([
      { sessionId, target: { kind: 'session' }, category: 'resource-cost', text: 'too much', includeDiagnostics: false },
      { sessionId, target: { kind: 'message', messageId: 'one-message', rating: 'negative' }, category: 'task-result', includeDiagnostics: true },
    ])
    await dispose(); expect(b.ctx.get('feedbackDelivery')).toBeUndefined(); await b.ctx.fiber.dispose()
  })
  it.each(['https://muse.example/feedback', 'http://localhost:19488/feedback'])(
    'owns the Muse desktop launcher and first-run account step (%s)', async (feedbackUrl) => {
      vi.stubGlobal('dshDesktop', { productName: 'muse-med' })
      vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', { feedbackUrl })
      const b = await bench()
      await mountMuseAccountSettings(b.ctx, REMOTE)
      expect(b.slots.entries('settings.launcher')).toHaveLength(1)
      expect(b.slots.entries('settings.launcher')[0]?.inject?.()).toEqual({ feedbackUrl })
      expect(b.slots.entries('settings.onboarding')[0]?.options).toMatchObject({ id: 'muse-account', order: -50 })
      await b.ctx.fiber.dispose()
    },
  )

  it('registers the account page in Settings and releases it on disposal', async () => {
    expect(inject).toEqual(['slots', 'locale', 'remote'])
    const b = await bench()
    const dispose = await mountMuseAccountSettings(b.ctx, REMOTE)

    expect(b.mount).toHaveBeenCalledWith(REMOTE)
    const entry = b.slots.entries('settings.section')[0]!
    expect(entry.component).toBe(MuseAccountSection)
    expect(entry.options).toMatchObject({ id: 'muse-account' })
    expect(entry.locale).toBe(NS)
    expect(resolveSlotLabel(entry.options.label)).toBe('MUSE')

    b.locale.setLocale('en')
    expect(resolveSlotLabel(entry.options.label)).toBe('MUSE')

    await dispose()
    expect(b.slots.entries('settings.section')).toHaveLength(0)
    expect(b.disposeMount).toHaveBeenCalledOnce()
    await b.ctx.fiber.dispose()
  })

  it('passes only bounded codes to the page on Remote failures', async () => {
    const b = await bench()
    await mountMuseAccountSettings(b.ctx, REMOTE)
    const injected = b.slots.entries('settings.section')[0]!.inject?.() as MuseAccountInjected | undefined
    if (injected === undefined) throw new Error('MUSE Settings section has no injected actions')

    await injected.status({ verify: false })
    expect(await injected.details({ period: '7d', offset: 50, limit: 50 })).toEqual({ ok: false, code: 'muse-account/gateway-unavailable' })
    expect(b.details).toHaveBeenCalledWith({ period: '7d', offset: 50, limit: 50 })
    const refusal = await injected.login({ username: 'writer', password: 'private-password', registerIfMissing: false })
    await injected.logout()
    const id = 'attempt' as MuseBrowserLoginId
    expect(await injected.startBrowserLogin()).toEqual({ ok: false, code: 'muse-account/gateway-unavailable' })
    expect(await injected.checkBrowserLogin(id)).toEqual({ ok: true, value: { state: 'pending' } })
    expect(await injected.cancelBrowserLogin(id)).toEqual({ ok: true, value: { state: 'signed-out' } })
    expect(b.checkBrowserLogin).toHaveBeenCalledWith(id)
    expect(b.cancelBrowserLogin).toHaveBeenCalledWith(id)

    expect(b.status).toHaveBeenCalledWith({ verify: false })
    expect(b.login).toHaveBeenCalledWith({ username: 'writer', password: 'private-password', registerIfMissing: false })
    expect(refusal).toEqual({
      ok: false,
      code: 'muse-account/invalid-credentials',
    })
    expect(b.logout).toHaveBeenCalledOnce()
    await b.ctx.fiber.dispose()
  })
})

describe('MUSE conversation feature registration', () => {
  it('refreshes the conversation definition as features change and releases its resources with the feature', async () => {
    const b = await featureBench()
    const first = b.events.entries()[0]
    const action: LayoutFeatureEntry = {
      id: 'open-library' as LayoutFeatureEntryId, title: () => 'Custom library', aliases: /library/u, open: vi.fn(),
    }
    b.entries.set([action])
    await waitFor(() => { expect(b.events.entries()[0]).not.toBe(first) })
    expect(b.slots.entries('conversation.chat.node')).toHaveLength(1)
    expect(b.slots.entries('conversation.chat.node')[0]?.inject?.()).toMatchObject({
      pages: { dataBoardUrl: 'https://muse.example/console/data' },
    })
    const next = b.events.entries()[0]
    expect(next?.match({
      type: 'user/message', seq: SessionSeq(5), time: 1, surfaceOp: 'append',
      data: { id: 'open-library-message' as MessageId, role: 'user',
        source: { kind: 'user' }, content: [{ type: 'text', text: 'Open Custom library' }] },
    })).toEqual({ id: 'open-library-message', role: 'start' })
    b.entries.set([{ ...action }])
    await Promise.resolve()
    expect(b.events.entries()[0]).toBe(next)

    const disposeSettings = b.ctx.reflect.provide('settingsNavigation', { hasSection: () => true, open: () => true })
    await waitFor(() => { expect(b.events.entries()[0]).not.toBe(next) })
    await disposeSettings()
    const tabs = createSnapshotStore<readonly string[]>([])
    b.ctx.provide('sidebarRightTabs', {
      subscribe: (listener: () => void) => tabs.subscribe(listener),
      get: (kind: string) => tabs.getSnapshot().includes(kind) ? { guide: [{ title: () => 'Terminal' }] } : undefined,
    })
    await Promise.resolve()
    const beforeTab = b.events.entries()[0]
    tabs.set(['terminal'])
    await waitFor(() => { expect(b.events.entries()[0]).not.toBe(beforeTab) })

    b.entries.set([])
    await b.dispose()
    expect(b.events.entries()).toHaveLength(0)
    expect(b.slots.entries('conversation.chat.node')).toHaveLength(0)
    expect(b.providers.size).toBe(0)
  })

  it('reads the exact board, omits invalid keys, and reports transport refusal without exposing an error message', async () => {
    const b = await featureBench()
    expect(await readResource(b, 'muse-data-board', 'wrong/request')).toEqual([])
    expect(b.dataBoardRanking).not.toHaveBeenCalled()
    const signal = new AbortController().signal
    expect(await readResource(b, 'muse-data-board', 'comic/request', signal))
      .toMatchObject([{ ok: true, value: { date: null, rows: [] } }])
    expect(b.dataBoardRanking).toHaveBeenCalledWith({ board: 'comic' }, signal)
    b.dataBoardRanking.mockRejectedValueOnce(new Error('private transport failure'))
    expect(await readResource(b, 'muse-data-board', 'comprehensive/request'))
      .toMatchObject([{ ok: false, error: { code: 'muse-data-board/unavailable', message: 'Muse Data Board preview unavailable' } }])
    b.dataBoardRanking.mockRejectedValueOnce(new Error('aborted'))
    expect(await readResource(b, 'muse-data-board', 'comprehensive/request', AbortSignal.abort())).toEqual([])
  })

  it('offers administrator links only to a verified current administrator', async () => {
    const b = await featureBench()
    const admin = { state: 'signed-in', username: 'editor', verified: true, admin: true } as const
    const readAdmin = (signal?: AbortSignal) => readResource(b, 'muse-feature-admin', 'current', signal)
    expect(await readAdmin()).toEqual([{ ok: true, value: false }])
    expect(b.status).toHaveBeenCalledWith({ verify: true })
    b.status.mockResolvedValueOnce({ ok: true, value: admin })
    expect(await readAdmin()).toEqual([{ ok: true, value: true }])
    for (const value of [{ ...admin, verified: false }, { ...admin, admin: false }]) {
      b.status.mockResolvedValueOnce({ ok: true, value })
      expect(await readAdmin()).toEqual([{ ok: true, value: false }])
    }
    b.status.mockResolvedValueOnce({ ok: false, error: new RemoteError('muse-account/gateway-unavailable', 'restricted', {}) })
    expect(await readAdmin()).toEqual([{ ok: true, value: false }])
    b.status.mockRejectedValueOnce(new Error('network'))
    expect(await readAdmin()).toEqual([{ ok: true, value: false }])
    expect(await readAdmin(AbortSignal.abort())).toEqual([])
    b.status.mockRejectedValueOnce(new Error('aborted'))
    expect(await readAdmin(AbortSignal.abort())).toEqual([])
  })

  it('requires a fresh privilege check after Settings commits a different account', async () => {
    const b = await featureBench()
    const hooks = b.slots.entries('conversation.chat.node')[0]?.inject?.().hooks as
      { accountRevision: HostObservable<number> } | undefined
    const account = b.slots.entries('settings.section')[0]?.inject?.() as MuseAccountInjected | undefined
    if (account === undefined || hooks === undefined) throw new Error('Missing account scopes')
    const revision = () => hooks.accountRevision.getSnapshot()
    const id = 'attempt' as MuseBrowserLoginId
    expect(revision()).toBe(0)
    await account.checkBrowserLogin(id)
    expect(revision()).toBe(0)
    b.checkBrowserLogin.mockResolvedValueOnce({ ok: false, error: new RemoteError('muse-account/gateway-unavailable', 'offline', {}) })
    await account.checkBrowserLogin(id)
    expect(revision()).toBe(0)
    const identity = { state: 'signed-in', username: 'editor', verified: true } as const
    b.checkBrowserLogin.mockResolvedValueOnce({ ok: true, value: { state: 'signed-in', status: identity } })
    await account.checkBrowserLogin(id)
    expect(revision()).toBe(1)
    await account.logout()
    expect(revision()).toBe(2)
    b.login.mockResolvedValueOnce({ ok: true, value: { outcome: 'signed-in', status: identity } })
    await account.login({ username: 'editor', password: 'fixture', registerIfMissing: false })
    expect(revision()).toBe(3)
  })
})
