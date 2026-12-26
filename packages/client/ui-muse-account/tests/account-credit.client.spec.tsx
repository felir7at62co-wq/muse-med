// @vitest-environment jsdom
/** Personal credit uses the current login and never reveals an amount in the sidebar. */

import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import * as UiRenderer from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { StandardSourceBinding } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createAccountCredit, personalCredit, profileCredit, type AccountCredit } from '../src/client/account-credit.ts'
import { CreditAvatar } from '../src/client/CreditAvatar.tsx'
import { MuseAccountBalance } from '../src/client/MuseAccountBalance.tsx'
import { MuseAccountSection, type MuseAccountSectionProps } from '../src/client/MuseAccountSection.tsx'
import { mountMuseAccountSettings } from '../src/client/mount.ts'
import { zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const account = { state: 'signed-in', username: 'writer', verified: true } as const
const other = { ...account, username: 'editor' }
const labels: Readonly<Record<string, string>> = zh
const copy: MuseAccountSectionProps['t'] = key => labels[key] ?? key
const ledger = (left: number) => ({ mode: 'enforce' as const, left_fen: left, total_fen: 10_000 })
const balance = (left: number) => ({ ok: true as const, value: ledger(left) })
type Outcome = ReturnType<typeof balance> | { ok: false; error: { code: string; message: string } }

function countDots(svg: Element): number {
  return svg.querySelectorAll('circle[opacity="1"]').length
}

it.each([23, 40])('gradually drains the %ipx sphere down to no dark dots at zero', (size) => {
  const view = (left: number, visible = true) => <CreditAvatar size={size} credit={personalCredit(ledger(left))} visible={visible} />
  const { container, rerender } = render(view(12_000))
  const sphere = container.querySelector('svg')!
  expect(sphere.getAttribute('width')).toBe(String(size))
  expect(sphere.getAttribute('aria-hidden')).toBe('true')
  expect(sphere.getAttribute('data-moving')).toBe('true')
  const dots = [...sphere.querySelectorAll('circle')]
  const full = dots.length
  expect(full).toBeGreaterThan(100)
  expect(countDots(sphere)).toBe(full)
  const counts = [10_000, 5_000, 800, 1, 0, -1].map((left) => {
    rerender(view(left))
    return countDots(sphere)
  })
  expect(counts).toEqual([full, Math.ceil(full / 2), Math.ceil(full * 0.08), 1, 0, 0])
  expect(sphere.querySelectorAll('circle[opacity="0.19"]')).toHaveLength(full)
  expect(sphere.getAttribute('data-moving')).toBe('false')
  rerender(view(5_000, false))
  expect(sphere.getAttribute('data-moving')).toBe('false')
  expect(countDots(sphere)).toBe(Math.ceil(full / 2))
  const half = [...sphere.querySelectorAll('circle[opacity="1"]')]
  expect(half.reduce((sum, dot) => sum + Number(dot.getAttribute('cy')), 0)).toBeGreaterThan(0)
  expect([...sphere.querySelectorAll('circle')].every((dot, i) => dot === dots[i])).toBe(true)
})

it.each([
  [personalCredit({ ...ledger(0), mode: 'off' }), zh.creditOff],
  [personalCredit({ ...ledger(-5), mode: 'record' }), zh.creditRecord],
  [personalCredit({ ...ledger(0), total_fen: 0 }), zh.creditUnallocated],
  [personalCredit({ ...ledger(1), total_fen: 0 }), zh.creditUnknown],
  [personalCredit({ ...ledger(5), total_fen: -1 }), zh.creditUnknown],
  [personalCredit(ledger(Number.NaN)), zh.creditUnknown],
  [{ state: 'signedOut' }, zh.creditSignedOut],
  [{ state: 'offline' }, zh.creditOffline],
  [{ state: 'denied' }, zh.creditDenied],
  [{ state: 'limited' }, zh.creditLimited],
  [{ state: 'pending' }, zh.creditPending],
  [{ state: 'changed' }, zh.creditUnknown],
  [undefined, zh.creditUnknown],
] satisfies [AccountCredit | undefined, string][])('preserves the neutral mark without inventing a balance for %o', (credit, label) => {
  const { container } = render(<><CreditAvatar credit={credit} /><MuseAccountBalance credit={credit} t={copy} /></>)
  expect(screen.getByText(label)).toBeDefined()
  expect(container.textContent).not.toContain('¥')
  expect(container.querySelector('svg')?.getAttribute('data-moving')).toBe('false')
  const total = container.querySelectorAll('circle').length
  expect(total).toBeGreaterThan(100)
  expect(countDots(container)).toBeGreaterThan(0)
  expect(countDots(container)).toBeLessThan(total / 2)
})

it.each([23, 40])('keeps the %ipx halftone legible and distinct from unavailable credit', (size) => {
  const view = (credit: AccountCredit) => <CreditAvatar size={size} credit={credit} />
  const { container, rerender } = render(view(personalCredit(ledger(10_000))))
  const circles = [...container.querySelectorAll('circle')].map(c => ({
    x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')), r: Number(c.getAttribute('r')),
  }))
  const gaps = circles.flatMap((a, i) => circles.slice(0, i).map(b => Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r))
  expect(Math.min(...gaps) * size / 32).toBeGreaterThan(0.2)
  rerender(view({ state: 'off' }))
  const neutral = countDots(container)
  expect(neutral).toBeGreaterThan(circles.length / 4)
  rerender(view({ state: 'record' }))
  expect(countDots(container)).toBe(neutral)
  rerender(view({ state: 'unknown' }))
  expect(countDots(container)).toBe(3)
  rerender(view(personalCredit(ledger(0))))
  expect(countDots(container)).toBe(0)
})

it('renders available yuan directly, including zero and fractional fen', () => {
  const { rerender } = render(<MuseAccountBalance t={copy} credit={personalCredit(ledger(0))} />)
  expect(screen.getByText('¥0.00')).toBeDefined()
  rerender(<MuseAccountBalance t={copy} credit={personalCredit(ledger(0.5))} />)
  expect(screen.getByText('¥0.005')).toBeDefined()
  rerender(<MuseAccountBalance t={copy} credit={personalCredit({ ...ledger(342), mode: 'record' })} />)
  expect(screen.getByText('¥3.42')).toBeDefined()
})

it('clears the desktop avatar if the profile reports an expired development login', async () => {
  const observeCredit = vi.fn()
  const props = {
    t: copy, developmentLogin: true,
    status: async () => ({ ok: false, code: 'muse-account/invalid-credentials' }),
  } as MuseAccountSectionProps
  render(<MuseAccountSection {...props} observeCredit={observeCredit} />)
  expect(await screen.findByText(zh.developmentExpired)).toBeDefined()
  expect(observeCredit).toHaveBeenCalledExactlyOnceWith({ state: 'signed-out' })
  expect(document.querySelector('[data-muse-account-balance]')).toBeNull()
})

function transport() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const credit = vi.fn<() => Promise<Outcome>>().mockResolvedValue(balance(8_000))
  const detailsResult = Promise.withResolvers<{ ok: false; error: { code: string; message: string } }>()
  const details = vi.fn(() => detailsResult.promise)
  const host = { credit, details, status: async () => ({ ok: true, value: account }) }
  const events = new Map<string, (id?: string, running?: boolean) => void>()
  ctx.provide('remote.museAccount', host)
  ctx.provide('remote', {
    museAccount: host, $mount: async () => async () => {},
    $on: (name: string, handle: (id?: string, running?: boolean) => void) => {
      events.set(name, handle)
      return () => { events.delete(name) }
    },
  })
  const session = (running = false): void => { events.get('api-session/status')!('session', running) }
  const changed = (): void => { events.get('muse-account/session-changed')!() }
  return { ctx, credit, details, detailsResult, changed, session, events }
}

it('leaves credit unavailable when the older host offers no personal ledger', async () => {
  const ctx = new Context()
  ctx.provide('remote', { museAccount: {} })
  const { source, observe } = createAccountCredit(ctx)
  const unsubscribe = source.subscribe(vi.fn())
  observe(account)
  expect(source.getSnapshot().credit.state).toBe('unknown')
  expect(profileCredit(undefined, account)).toBeUndefined()
  unsubscribe()
  await ctx.fiber.dispose()
})

it('keeps a replacement profile private while its own ledger is loading', async () => {
  const fake = transport()
  const { source, observe } = createAccountCredit(fake.ctx)
  source.subscribe(vi.fn())
  await Promise.resolve()
  observe({ ...account, verified: false })
  expect(profileCredit(source.getSnapshot(), account)).toEqual({ state: 'unknown' })
  observe(account)
  await Promise.resolve()
  expect(profileCredit(source.getSnapshot(), account)).toMatchObject({ leftFen: 8_000 })
  const deferred = Promise.withResolvers<Outcome>()
  fake.credit.mockReturnValueOnce(deferred.promise)
  observe(other)
  expect(profileCredit(source.getSnapshot(), account)).toEqual({ state: 'unknown' })
  expect(profileCredit(source.getSnapshot(), other)).toEqual({ state: 'pending' })
  observe({ state: 'signed-out' })
  deferred.reject(new Error('private old reply'))
  await deferred.promise.catch(() => undefined)
  expect(source.getSnapshot().credit).toEqual({ state: 'signedOut' })
  await fake.ctx.fiber.dispose()
  observe(other)
  expect(source.getSnapshot().credit).toEqual({ state: 'signedOut' })
})

it('drops stale reads and revocations across login changes, logout and disposal', async () => {
  const fake = transport()
  const first = Promise.withResolvers<Outcome>(), pending = Promise.withResolvers<Outcome>()
  fake.credit.mockReturnValueOnce(first.promise)
  const { source, observe, revoke } = createAccountCredit(fake.ctx)
  const notify = vi.fn(), unsubscribe = source.subscribe(notify)
  observe(account)
  const oldIdentity = source.getSnapshot().verifiedFor
  expect(source.getSnapshot().credit.state).toBe('pending')
  fake.changed()
  expect(source.getSnapshot().verifiedFor).toBeUndefined()
  observe(other)
  await Promise.resolve()
  expect(profileCredit(source.getSnapshot(), other)).toMatchObject({ leftFen: 8_000 })
  expect(profileCredit(source.getSnapshot(), account)).toEqual({ state: 'unknown' })
  first.resolve(balance(1))
  await first.promise
  revoke(undefined)
  revoke(oldIdentity)
  expect(profileCredit(source.getSnapshot(), other)).toMatchObject({ leftFen: 8_000 })
  revoke(source.getSnapshot().verifiedFor)
  expect(source.getSnapshot().credit.state).toBe('signedOut')
  fake.session()
  expect(fake.credit).toHaveBeenCalledTimes(2)
  fake.credit.mockReturnValueOnce(pending.promise)
  fake.changed()
  unsubscribe()
  await fake.ctx.fiber.dispose()
  expect(fake.events.size).toBe(0)
  pending.resolve(balance(1))
  await pending.promise
  expect(source.getSnapshot().credit.state).toBe('pending')
})

it.each([
  ['sign-in-required', 'signedOut'], ['forbidden', 'denied'], ['rate-limited', 'limited'], ['login-changed', 'changed'],
])('halts automatic credit reads after %s, including reconnects', async (code, expected) => {
  const fake = transport()
  fake.credit.mockResolvedValueOnce({ ok: false, error: { code: `muse-credit/${code}`, message: 'private' } })
  const { source } = createAccountCredit(fake.ctx)
  source.subscribe(vi.fn())
  await Promise.resolve()
  expect(source.getSnapshot().credit).toEqual({ state: expected })
  fake.session()
  fake.ctx.emit('connection/reset')
  window.dispatchEvent(new Event('offline'))
  window.dispatchEvent(new Event('online'))
  expect(fake.credit).toHaveBeenCalledTimes(1)
  fake.changed()
  await Promise.resolve()
  expect(source.getSnapshot().credit).toMatchObject({ state: 'funded' })
})

it('shares reads, coalesces overlapping completions, clears failures and suspends while hidden', async () => {
  const fake = transport()
  const { source } = createAccountCredit(fake.ctx)
  const pending = Promise.withResolvers<Outcome>()
  fake.credit.mockReturnValueOnce(pending.promise)
  const hidden = vi.spyOn(document, 'hidden', 'get')
  const off1 = source.subscribe(vi.fn()), off2 = source.subscribe(vi.fn())
  fake.session(true)
  fake.session()
  fake.session()
  expect(fake.credit).toHaveBeenCalledTimes(1)
  pending.resolve(balance(5_000))
  await pending.promise
  await Promise.resolve()
  expect(fake.credit).toHaveBeenCalledTimes(2)
  expect(source.getSnapshot().credit).toMatchObject({ leftFen: 8_000 })
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  fake.session()
  expect(source.getSnapshot().visible).toBe(false)
  expect(fake.credit).toHaveBeenCalledTimes(2)
  hidden.mockReturnValue(false)
  fake.credit.mockRejectedValueOnce(new Error('private'))
  document.dispatchEvent(new Event('visibilitychange'))
  await Promise.resolve()
  expect(source.getSnapshot().credit).toEqual({ state: 'unknown' })
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  fake.session()
  expect(source.getSnapshot().credit.state).toBe('offline')
  online.mockReturnValue(true)
  fake.credit.mockResolvedValueOnce({ ok: false, error: { code: 'muse-credit/unavailable', message: 'private' } })
  window.dispatchEvent(new Event('online'))
  await Promise.resolve()
  expect(source.getSnapshot().credit.state).toBe('unknown')
  fake.ctx.emit('connection/reset')
  await Promise.resolve()
  expect(source.getSnapshot().credit.state).toBe('funded')
  off1(); off2()
  fake.session()
  expect(fake.credit).toHaveBeenCalledTimes(5)
})

function AccountRoot({ renderSlot }: PropsRenderSlots<'settings.section' | 'settings.launcher'>) {
  return <>{renderSlot('settings.launcher', { wide: true, settingsOpen: false, openSettings: vi.fn(), openOnboarding: vi.fn() })}
    {renderSlot('settings.section', { close: vi.fn() })}</>
}

it('binds both real desktop slots to one source and shows the balance before usage details arrive', async () => {
  vi.stubGlobal('dshDesktop', { productName: 'muse-med' })
  vi.stubGlobal('__MUSE_FEEDBACK_CONFIG__', { feedbackUrl: 'https://muse.example/feedback' })
  const fake = transport()
  const { ctx } = fake
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  await ctx.plugin({ inject: [...UiRenderer.inject], apply: UiRenderer.apply }).await()
  ctx.slots.installLocale(locale)
  const absent: StandardSourceBinding = { key: undefined, hooks: {}, keyedHooks: {}, props: {} }
  const current = { getSnapshot: () => absent, subscribe: () => () => {} }
  ctx.slots.installScope('session', { current, bindingSource: () => current })
  ctx.slots.register({ name: 'root', children: {
    'settings.launcher': { kind: 'single', scope: 'root' },
    'settings.section': { kind: 'list', scope: 'root' },
    'settings.onboarding': { kind: 'list', scope: 'root' },
  } }, AccountRoot)
  const dispose = await mountMuseAccountSettings(ctx, { package: '@deepseek-ai/dsh-muse-account', descriptors: [] })
  const container = document.createElement('div')
  document.body.append(container)
  let unmount: (() => void) | undefined
  try {
    await act(async () => { unmount = ctx.uiRenderer.mount(container) })
    expect(fake.details).toHaveBeenCalledOnce()
    const button = screen.getByRole('button', { name: zh.space })
    expect(button.getAttribute('aria-description')).toBe(zh.creditAvailable)
    expect(within(button).queryByText('¥80.00')).toBeNull()
    expect(button.outerHTML).not.toContain('¥')
    expect(container.querySelector('[data-muse-account-balance]')?.textContent).toBe('剩余金额¥80.00')
    const before = countDots(button)
    fake.credit.mockResolvedValue(balance(200))
    await act(async () => { fake.session() })
    expect(countDots(button)).toBeLessThan(before)
    expect(screen.getByText('¥2.00')).toBeDefined()
    fake.credit.mockResolvedValue(balance(0))
    await act(async () => { fake.session() })
    expect(button.getAttribute('aria-description')).toBe(zh.creditEmpty)
    expect(countDots(button)).toBe(0)
    expect(screen.getByText('¥0.00')).toBeDefined()
    fireEvent.click(button)
    expect(screen.getByRole('button', { name: zh.space })).toBe(button)
    await act(async () => {
      fake.detailsResult.resolve({
        ok: false, error: { code: 'muse-account/invalid-credentials', message: 'private credential detail' },
      })
    })
    expect(container.querySelector('[data-muse-account-balance]')).toBeNull()
    expect(button.getAttribute('aria-description')).toBe(zh.creditSignedOut)
    expect(container.textContent).not.toContain('private credential detail')
  } finally {
    act(() => { unmount?.() })
    await dispose()
    container.remove()
  }
})
