// @vitest-environment jsdom
/** The actual Settings registration, with local account events and a keyless Remote double. */
import { Context } from '@deepseek-ai/cordis'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ConnectionGeneration } from '@deepseek-ai/dsh-client-connection/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { JubianTokenSection, type JubianTokenInjected, type JubianTokenSectionProps } from '../src/client/JubianTokenSection.tsx'
import { mountJubianTokenSettings } from '../src/client/mount.ts'
import { zh } from '../src/client/locales.ts'
import type { OfficialStatus } from '../src/types.ts'

afterEach(cleanup)

const owner = 'opaque-login-fixture'
const missing: OfficialStatus = { state: 'missing', owner }
const configured: OfficialStatus = { state: 'configured', owner, selected: true }
const verified: OfficialStatus = { state: 'verified', owner, selected: true, toolCount: 17 }
const t = makeTranslate(zh)
const success = (value: OfficialStatus): RemoteResult<OfficialStatus> => ({ ok: true, value })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const field = () => screen.getByLabelText<HTMLInputElement>(zh.officialField)

/** Exercise the real registration with no Gateway, account or Jubian service. */
async function settings(initial: OfficialStatus, recovery = false) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: { 'settings.section': { kind: 'list', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' } },
  } as never, () => null)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const generation = createSnapshotStore<ConnectionGeneration | undefined>({ id: 1, host: { home: '/fixture' } })
  ctx.provide('connection', { generation })
  let change = (): void => {}
  const off = vi.fn()
  const token = {
    officialStatus: vi.fn(async () => success(initial)),
    officialSet: vi.fn(async () => success(configured)),
    officialCheck: vi.fn(async () => success(verified)),
    officialUnset: vi.fn(async () => success({ ...missing, selected: true })),
    describe: vi.fn(async () => ({ ok: true, value: { configured: false, writable: true } })),
    set: vi.fn(), unset: vi.fn(),
  }
  const consoleSave = vi.fn(async () => ({ ok: true, value: { state: 'signed-out' } }))
  ctx.provide('remote.museAccount', { jubianConsoleSave: consoleSave })
  ctx.provide('remote.jubianToken', token)
  const jubianVideoRecovery = { status: vi.fn(async () => ({ ok: true, value: {
    enabled: false, configurable: true, decoderAvailable: true, projectDir: null, reports: [],
  } })) }
  if (recovery) ctx.provide('remote.jubianVideoRecovery', jubianVideoRecovery)
  ctx.provide('remote', {
    $mount: async () => async () => {},
    $on: (event: string, notify: () => void) => {
      expect(event).toBe('muse-account/session-changed')
      change = notify
      return off
    },
    jubianToken: token,
    jubianVideoRecovery,
  })
  const dispose = await mountJubianTokenSettings(ctx, { package: '@deepseek-ai/dsh-tool-jubian', descriptors: [] }, 1000)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const entry = slots.entries('settings.section').find(e => e.options.id === 'jubian')!
  expect(entry.component).toBe(JubianTokenSection)
  const { hooks, ...actions } = entry.inject!() as JubianTokenInjected & Record<string, unknown>
  const props = {
    ...actions, t, close: vi.fn(),
    useCredentialSession: bindSnapshotSelector(hooks.credentialSession),
    useRecoveryState: bindSnapshotSelector(hooks.recoveryState),
    useEpisodeState: bindSnapshotSelector(hooks.episodeState),
    useResource: () => ({ status: 'none', value: undefined, failure: undefined }),
  } as JubianTokenSectionProps
  const view = render(<JubianTokenSection {...props} />)
  return { token, consoleSave, view, generation, off, dispose, change: () => { change() } }
}

it('asks for Muse sign-in and does not expose an input without a current login guard', async () => {
  const { token } = await settings({ state: 'signed-out' })
  await screen.findByText(zh.officialSignIn)
  expect(screen.queryByLabelText(zh.officialField)).toBeNull()
  token.officialStatus.mockResolvedValueOnce(success({ state: 'configured' }))
  fireEvent.click(button(zh.officialRefresh))
  await screen.findByText(zh.officialUnavailable)
  expect(screen.queryByLabelText(zh.officialField)).toBeNull()
  expect(token.officialCheck).not.toHaveBeenCalled()
  expect(token.officialSet).not.toHaveBeenCalled()
})

it('separates local save, one explicit directory check and clearing from the legacy connector', async () => {
  const { token, view, consoleSave } = await settings(missing)
  await screen.findByText(zh.officialMissing)
  const password = field()
  expect(password.type).toBe('password')
  expect(password.autocomplete).toBe('off')
  expect(password.placeholder).toContain('剧变 API Key')
  expect(view.container.querySelectorAll('input')).toHaveLength(1)
  expect(view.container.textContent).toContain('已内置剧变官方 MCP')
  expect(view.container.textContent).not.toMatch(/token|令牌/i)
  expect(screen.queryByRole('button', { name: zh.officialCheck })).toBeNull()
  fireEvent.change(password, { target: { value: '   ' } })
  expect(button(zh.officialSave).disabled).toBe(true)
  fireEvent.change(password, { target: { value: '  test-only-draft  ' } })
  expect(view.container.innerHTML).not.toContain('test-only-draft')
  expect(view.container.innerHTML).not.toContain(owner)
  expect(JSON.stringify(localStorage)).not.toContain('test-only-draft')
  fireEvent.click(button(zh.officialSave))
  expect(password.value).toBe('')
  await screen.findByText(zh.officialConfigured)
  expect(field().placeholder).toContain('剧变 API Key')
  expect(token.officialSet).toHaveBeenCalledWith('test-only-draft', owner)
  expect(token.officialCheck).not.toHaveBeenCalled()
  fireEvent.click(button(zh.officialCheck))
  await screen.findByText(t('officialVerified', { count: 17 }))
  expect(token.officialCheck).toHaveBeenCalledExactlyOnceWith(owner)
  expect(screen.getByText(zh.officialScope)).toBeDefined()
  fireEvent.click(button(zh.officialClear))
  expect(token.officialUnset).not.toHaveBeenCalled()
  fireEvent.click(button(zh.officialConfirm))
  await screen.findByText(zh.officialCleared)
  expect(token.officialUnset).toHaveBeenCalledExactlyOnceWith(owner)
  expect(screen.queryByRole('button', { name: zh.officialCheck })).toBeNull()
  expect(token.describe).not.toHaveBeenCalled()
  expect(token.set).not.toHaveBeenCalled()
  expect(token.unset).not.toHaveBeenCalled()
  expect(consoleSave).not.toHaveBeenCalled()
  expect(view.container.querySelector('details')).toBeNull()
  expect(view.container.querySelectorAll('input')).toHaveLength(1)
  expect(screen.queryByText(zh.recoveryTitle)).toBeNull()
  expect(screen.queryByText(zh.episodeTitle)).toBeNull()
  expect(view.container.querySelectorAll('input[type=password]')).toHaveLength(1)
  expect(view.container.textContent).not.toContain('Admin Token')
  expect(screen.getByText(zh.officialCleared)).toBeDefined()
})

it('scrubs drafts on account change, retires a late check and disposes the remote listener', async () => {
  const { token, change, view, off, dispose } = await settings(configured)
  await screen.findByText(zh.officialConfigured)
  const old = field()
  fireEvent.change(old, { target: { value: 'old-draft' } })
  expect(button(zh.officialCheck).disabled).toBe(true)
  expect(screen.queryByRole('button', { name: zh.officialClear })).toBeNull()
  token.officialStatus.mockResolvedValueOnce(success({ ...configured, owner: 'second' }))
  await act(async () => { change() })
  await screen.findByText(zh.officialConfigured)
  expect(old.value).toBe('')
  expect(field().value).toBe('')
  const answer = Promise.withResolvers<ReturnType<typeof success>>()
  token.officialCheck.mockReturnValueOnce(answer.promise)
  fireEvent.click(button(zh.officialCheck))
  expect(token.officialCheck).toHaveBeenCalledExactlyOnceWith('second')
  expect(button(zh.officialCheck).disabled).toBe(true)
  expect(screen.getByText(zh.officialChecking)).toBeDefined()
  token.officialStatus.mockResolvedValueOnce(success({ state: 'signed-out' }))
  await act(async () => { change() })
  await screen.findByText(zh.officialSignIn)
  await act(async () => { answer.resolve(success({ ...verified, owner: 'second' })) })
  expect(screen.queryByLabelText(zh.officialField)).toBeNull()
  expect(screen.queryByText(t('officialVerified', { count: 17 }))).toBeNull()
  view.unmount()
  await dispose()
  expect(off).toHaveBeenCalledOnce()
})

it('requires a fresh read after disconnect and cannot silently fall back after the key was removed', async () => {
  const { token, generation } = await settings(configured)
  await screen.findByText(zh.officialConfigured)
  const draft = field()
  fireEvent.change(draft, { target: { value: 'retired' } })
  await act(async () => { generation.set(undefined) })
  await screen.findByText(zh.officialOffline)
  expect(draft.value).toBe('')
  expect(screen.queryByLabelText(zh.officialField)).toBeNull()
  token.officialStatus.mockResolvedValueOnce(success({ ...missing, selected: true }))
  await act(async () => { generation.set({ id: 2, host: { home: '/fixture' } }) })
  await screen.findByText(zh.officialCleared)
  expect(field().value).toBe('')
  expect(token.describe).not.toHaveBeenCalled()
  expect(token.officialCheck).not.toHaveBeenCalled()
})

it('discards a different owner’s positive answer and masks a subsequent Remote refusal', async () => {
  const { token, view } = await settings(configured)
  await screen.findByText(zh.officialConfigured)
  token.officialCheck.mockResolvedValueOnce(success({ ...verified, owner: 'retired-fixture' }))
  fireEvent.click(button(zh.officialCheck))
  await screen.findByText(zh.officialCheckFailed)
  expect(screen.queryByText(t('officialVerified', { count: 17 }))).toBeNull()
  token.officialStatus.mockResolvedValueOnce({
    ok: false, error: new RemoteError('gateway/internal', 'hidden-read-diagnostic', {}),
  })
  fireEvent.click(button(zh.officialRefresh))
  await screen.findByText(zh.officialUnavailable)
  expect(view.container.innerHTML).not.toContain('hidden-read-diagnostic')
  expect(view.container.innerHTML).not.toContain('retired-fixture')
  expect(token.officialCheck).toHaveBeenCalledOnce()
  expect(token.describe).not.toHaveBeenCalled()
})

it('never displays remote diagnostics or repeats a check or uncertain write', async () => {
  const { token, view } = await settings(configured)
  await screen.findByText(zh.officialConfigured)
  token.officialCheck.mockRejectedValueOnce(new Error('test-only-diagnostic'))
  fireEvent.click(button(zh.officialCheck))
  await screen.findByText(zh.officialCheckFailed)
  expect(token.officialCheck).toHaveBeenCalledOnce()
  expect(token.officialStatus).toHaveBeenCalledOnce()
  expect(view.container.innerHTML).not.toContain('test-only-diagnostic')
  expect(screen.queryByLabelText(zh.officialField)).toBeNull()
  fireEvent.click(button(zh.officialRefresh))
  await screen.findByText(zh.officialConfigured)
  token.officialSet.mockResolvedValueOnce(success({ state: 'unavailable' }))
  fireEvent.change(field(), { target: { value: 'test-only-draft' } })
  fireEvent.click(button(zh.officialReplace))
  await screen.findByText(zh.officialWriteUnknown)
  expect(token.officialSet).toHaveBeenCalledOnce()
  expect(token.officialStatus).toHaveBeenCalledTimes(2)
  expect(token.officialCheck).toHaveBeenCalledOnce()
  expect(token.set).not.toHaveBeenCalled()
  expect(token.describe).not.toHaveBeenCalled()
  expect(view.container.innerHTML).not.toContain('test-only-draft')
})

it('explains a disabled host without offering a legacy alternative', async () => {
  const { token } = await settings({ state: 'disabled' })
  await screen.findByText(zh.officialDisabled)
  expect(screen.queryByLabelText(zh.officialField)).toBeNull()
  expect(token.officialStatus).toHaveBeenCalledOnce()
  expect(token.officialSet).not.toHaveBeenCalled()
  expect(token.officialCheck).not.toHaveBeenCalled()
})

it('keeps project recovery and episode export on standalone Hosts without offering a legacy credential form', async () => {
  const { token, consoleSave, view } = await settings({ state: 'disabled' }, true)
  await screen.findByRole('region', { name: zh.recoveryTitle })
  expect(screen.getByRole('region', { name: zh.episodeTitle })).toBeDefined()
  expect(screen.getByLabelText(zh.episodeNumber)).toBeDefined()
  expect(view.container.querySelector('input[type=password]')).toBeNull()
  expect(screen.queryByText(zh.officialTitle)).toBeNull()
  expect(token.describe).not.toHaveBeenCalled()
  expect(consoleSave).not.toHaveBeenCalled()
})

it.each([missing, configured, { state: 'unavailable' } as const, { state: 'signed-out' } as const])(
  'does not switch to a standalone project on an official $state response', async (status) => {
    const { token, consoleSave } = await settings(status, true)
    await screen.findByText(status.state === 'missing' ? zh.officialMissing : status.state === 'configured'
      ? zh.officialConfigured : status.state === 'signed-out' ? zh.officialSignIn : zh.officialUnavailable)
    expect(screen.queryByText(zh.recoveryTitle)).toBeNull()
    expect(screen.queryByText(zh.episodeTitle)).toBeNull()
    expect(token.describe).not.toHaveBeenCalled()
    expect(consoleSave).not.toHaveBeenCalled()
  })
