// @vitest-environment jsdom

import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { MuseFeedbackReceipt } from '@deepseek-ai/dsh-muse-account/types'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { FeedbackDelivery } from '@deepseek-ai/dsh-client-ui-message-feedback/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { MuseAccountSection } from '../src/client/MuseAccountSection.tsx'
import type { MuseAccountInjected } from '../src/client/MuseAccountSection.tsx'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MessageId } from '@deepseek-ai/dsh-api-remotes/client'
import { inject, mountMuseAccountSettings, NS } from '../src/client/mount.ts'
import { VideoBatchSource, type VideoBatchSourceInjected } from '../src/client/VideoBatchSource.tsx'
import { apply } from '../src/client/index.ts'

vi.mock('@deepseek-ai/dsh-muse-account/remote', () => ({
  default: { package: '@deepseek-ai/dsh-muse-account', descriptors: [] },
}))

usePinnedBrowserLanguages('zh-CN')
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
// The Host plugin publishes the page configuration before the Client mounts; tests replace it where they need another value.
beforeEach(() => { vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', { feedbackUrl: 'https://muse.example/feedback' }) })

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-muse-account', descriptors: [] }

async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const disposeMount = vi.fn(() => Promise.resolve())
  const mount = vi.fn(() => Promise.resolve(disposeMount))
  const status = vi.fn(async () => ({ ok: true as const, value: { state: 'signed-out' as const } }))
  const details = vi.fn(async () => ({ ok: false as const, error: { code: 'muse-account/gateway-unavailable', message: 'private detail' } }))
  const usage = vi.fn(async () => ({ ok: false as const, error: { code: 'muse-account/gateway-unavailable', message: 'private usage' } }))
  const login = vi.fn(async () => ({ ok: false as const, error: { code: 'muse-account/invalid-credentials', message: 'private' } }))
  const logout = vi.fn(async () => ({ ok: true as const, value: { state: 'signed-out' as const } }))
  const browser = {
    startBrowserLogin: vi.fn(async () => ({ ok: false as const, error: { code: 'muse-account/gateway-unavailable', message: 'private' } })),
    checkBrowserLogin: vi.fn(async (_id: string) => ({ ok: true as const, value: { state: 'pending' as const } })),
    cancelBrowserLogin: vi.fn(async (_id: string) => ({ ok: true as const, value: { state: 'signed-out' as const } })),
  }
  const feedback = vi.fn(async (_request: unknown): Promise<RemoteResult<MuseFeedbackReceipt>> => ({
    ok: true, value: { id: 'a'.repeat(32) as MuseFeedbackReceipt['id'], revision: 1 },
  }))
  const videos = {
    videoBatchActivity: vi.fn(async (_sessionIds: readonly SessionId[]) => ({ ok: true as const, value: { batches: [], more: 0 } })),
    videoBatchStop: vi.fn(async (_batchId: string) => ({ ok: false as const, error: { code: 'muse-gen/not-found', message: 'private' } })),
  }
  ctx.provide('remote', {
    $mount: mount,
    get museAccount() {
      return ctx.get('remote.museAccount') as {
        status: typeof status
        details: typeof details
        usage: typeof usage
        login: typeof login
        logout: typeof logout
        feedback: typeof feedback
      } & typeof browser & typeof videos
    },
  })
  ctx.provide('remote.museAccount', { status, details, usage, login, logout, feedback, ...browser, ...videos })
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    'settings.section': { kind: 'list', scope: 'root' },
    'settings.launcher': { kind: 'single', scope: 'root' },
    'settings.onboarding': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  return { ctx, slots, locale, mount, disposeMount, status, details, usage, login, logout, feedback, ...browser, ...videos }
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

  it('hands the configured retry interval to the account page and refuses to mount without the page configuration', async () => {
    vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', { feedbackUrl: 'https://muse.example/feedback', gatewayRetryMs: 7_000 })
    const b = await bench(), dispose = await mountMuseAccountSettings(b.ctx, REMOTE)
    expect(b.slots.entries('settings.section')[0]!.inject?.()).toMatchObject({ gatewayRetryMs: 7_000 })
    await dispose()
    vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', undefined)
    await expect(mountMuseAccountSettings(b.ctx, REMOTE)).rejects.toThrow()
    expect(b.slots.entries('settings.section')).toHaveLength(0)
    await b.ctx.fiber.dispose()
  })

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

  it('gives DS Bot\'s background bubble the video batch source once DS Bot declares its slot', async () => {
    vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', { feedbackUrl: 'https://muse.example/feedback', videoBatchPollMs: 2_000 })
    const b = await bench(), dispose = await mountMuseAccountSettings(b.ctx, REMOTE)
    expect(b.slots.entries('bot.background.source')).toHaveLength(0)
    b.slots.register({ name: 'settings.section', id: 'bot-page', children: { 'bot.background.source': { kind: 'list', scope: 'root' } } } as never, () => null)
    const entry = b.slots.entries('bot.background.source')[0]!
    expect([entry.component, entry.options, entry.locale]).toEqual([VideoBatchSource, expect.objectContaining({ id: 'muse-video-batches', order: 100 }), NS])
    const injected = entry.inject?.() as VideoBatchSourceInjected | undefined
    if (injected === undefined) throw new Error('The video batch source has no injected reads')
    const ids = ['chat-1' as SessionId]
    expect(injected.pollMs).toBe(2_000)
    expect(await injected.read(ids)).toEqual({ ok: true, value: { batches: [], more: 0 } })
    expect(b.videoBatchActivity).toHaveBeenCalledWith(ids)
    expect(await injected.stop('vb0000000001')).toEqual({ ok: false, code: 'muse-gen/not-found' })
    expect(b.videoBatchStop).toHaveBeenCalledWith('vb0000000001')
    await dispose()
    expect(b.slots.entries('bot.background.source')).toHaveLength(0)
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
    expect(await injected.usage({ period: '30d', offset: 0, limit: 50 })).toEqual({ ok: false, code: 'muse-account/gateway-unavailable' })
    expect(b.usage).toHaveBeenCalledWith({ period: '30d', offset: 0, limit: 50 })
    const refusal = await injected.login({ username: 'writer', password: 'private-password', registerIfMissing: false })
    await injected.logout()
    const id = 'attempt' as import('@deepseek-ai/dsh-muse-account/types').MuseBrowserLoginId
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
