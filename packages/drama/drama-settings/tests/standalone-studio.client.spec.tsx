// @vitest-environment jsdom
/** The embedded studio takes readiness only from its own loopback frame. */
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { registerStandaloneStudio } from '../src/client/StandaloneStudio.tsx'
import { NS } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'

const origin = 'http://127.0.0.1:48871'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function mount() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('en')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.stubGlobal('dshDesktop', { productName: 'muse-med', standaloneStudioOrigin: origin })
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' } },
    ({ renderSlot }) => <>{renderSlot('main', {}, { entryKey: 'muse-standalone-studio' })}
      {renderSlot('sidebar.panellist', { size: 16, active: false })}</>)
  await runtime.mount({ inject: ['slots', 'locale'], apply: (ctx) => {
    ctx.effect(() => locale.register(NS, { zh, en }))
    registerStandaloneStudio(ctx, locale.bind(NS))
  } })
  vi.useFakeTimers()
  const timeouts = vi.spyOn(globalThis, 'setTimeout')
  return { view: runtime.renderRoot(), timeouts }
}

function frame(): HTMLIFrameElement {
  const entry = screen.getByTitle(en.studioPanel)
  if (!(entry instanceof HTMLIFrameElement)) throw new Error('Expected a studio frame')
  return entry
}

it('checks the origin, window and version before replacing the loading state', async () => {
  const { view, timeouts } = await mount()
  const entry = frame()
  const child = entry.contentWindow
  if (child === null) throw new Error('Missing studio window')
  const ping = vi.spyOn(child, 'postMessage').mockImplementation(() => {})
  fireEvent.load(entry)
  expect(ping).toHaveBeenCalledWith({ type: 'muse-localminidrama:ping', version: 1 }, origin)
  expect(entry.getAttribute('src')).toBe(origin)
  expect(entry.getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(view.container.querySelector('svg')).toBeTruthy()
  const ready = { type: 'muse-localminidrama:ready', version: 1 }
  const messages = [{ origin: 'https://example.invalid', source: child, data: ready }, { origin, source: window, data: ready },
    ...['ready', null, {}, { type: ready.type }, { ...ready, type: 'other' }, { ...ready, version: 2 }]
      .map(data => ({ origin, source: child, data }))]
  for (const message of messages) {
    act(() => { window.dispatchEvent(new MessageEvent('message', message)) })
    expect(screen.getByRole('status').textContent).toBe(en.studioLoading)
  }
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin, source: child, data: ready })) })
  const pending = timeouts.mock.calls.find(([, delay]) => delay === 8_000)?.[0]
  if (typeof pending !== 'function') throw new Error('Expected a readiness timeout')
  act(() => { pending() })
  act(() => { vi.advanceTimersByTime(8_000) })
  expect(screen.queryByRole('status')).toBeNull()
  expect(entry.getAttribute('data-ready')).toBe('true')
})

it('retries a nonresponsive studio with a fresh frame and removes its listener on unmount', async () => {
  const { view } = await mount()
  const first = frame()
  act(() => { vi.advanceTimersByTime(8_000) })
  expect(screen.getByRole('status').textContent).toBe(en.studioUnavailable)
  fireEvent.click(screen.getByRole('button', { name: en.studioRetry }))
  expect(frame()).not.toBe(first)
  expect(screen.getByRole('status').textContent).toBe(en.studioLoading)
  const remove = vi.spyOn(window, 'removeEventListener')
  view.unmount()
  expect(remove).toHaveBeenCalledWith('message', expect.any(Function))
  expect(vi.getTimerCount()).toBe(0)
})
