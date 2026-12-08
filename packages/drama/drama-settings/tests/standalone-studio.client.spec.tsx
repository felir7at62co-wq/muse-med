// @vitest-environment jsdom
/** The desktop studio accepts readiness only from its embedded frame and supports a fresh attempt after a timeout. */
import { Context } from '@deepseek-ai/cordis'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel, type GlobalStandardProps, type PropsRenderSlots, type PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { DramaSettingsSectionProps } from '../src/client/DramaSettingsSection.tsx'
import { en } from '../src/client/locales.ts'
import { registerStandaloneStudio } from '../src/client/StandaloneStudio.tsx'

const origin = 'http://127.0.0.1:19339'
const t = makeTranslate(en) as DramaSettingsSectionProps['t']

function Root({ renderSlot }: PropsRenderSlots<'main' | 'sidebar.panellist'>) {
  return <>{renderSlot('main', {}, { entryKey: 'conversation' })}{renderSlot('sidebar.panellist', { size: 16, active: false })}</>
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows loading, replaces the frame on retry and accepts a verified ready message', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({ name: 'root', children: {
    main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' },
  } }, Root)

  vi.stubGlobal('dshDesktop', { productName: 'muse-med', standaloneStudioOrigin: origin })
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  const fiber = ctx.plugin({ inject: ['slots'], apply: (scope: Context) => { registerStandaloneStudio(scope, t) } })
  await fiber.await()

  const icon = ctx.slots.entries('sidebar.panellist')[0]
  const panel = ctx.slots.entries('main')[0]
  if (icon === undefined || panel === undefined) throw new Error('expected studio entries')
  expect(resolveSlotLabel(icon.options.label)).toBe(en.studioPanel)
  const Icon = icon.component as ComponentType<PropsRuntime<'sidebar.panellist'>>
  expect(render(<Icon {...({} as GlobalStandardProps)} size={16} active={false} />).container.querySelector('svg')).not.toBeNull()
  const props = panel.inject?.() as { origin: string; t: typeof t }
  const Studio = panel.component as ComponentType<typeof props>
  vi.useFakeTimers()
  const view = render(<Studio {...props} />)
  const frame = () => screen.getByTitle<HTMLIFrameElement>(en.studioPanel)
  const first = frame()
  const target = first.contentWindow
  if (target === null) throw new Error('expected an embedded frame')
  const post = vi.spyOn(target, 'postMessage')
  fireEvent.load(first)
  expect(post).toHaveBeenCalledWith({ type: 'muse-localminidrama:ping', version: 1 }, origin)
  const ready = { type: 'muse-localminidrama:ready', version: 1 }
  const receive = (data: unknown, sender: Window | null, from = origin) => {
    act(() => { window.dispatchEvent(new MessageEvent('message', { origin: from, source: sender, data })) })
  }
  receive(ready, target, 'http://127.0.0.1:19340')
  receive(ready, window)
  for (const invalid of [2, null, {}, { type: ready.type }, { ...ready, type: 'other' }, { ...ready, version: 0 }]) receive(invalid, target)
  expect(screen.getByRole('status').textContent).toBe(en.studioLoading)

  act(() => { vi.advanceTimersByTime(8_000) })
  expect(screen.getByRole('status').textContent).toBe(en.studioUnavailable)
  fireEvent.click(screen.getByRole('button', { name: en.studioRetry }))
  const second = frame()
  expect(second).not.toBe(first)
  expect(screen.getByRole('status').textContent).toBe(en.studioLoading)
  receive(ready, second.contentWindow)
  expect(second.getAttribute('data-ready')).toBe('true')
  expect(screen.queryByRole('status')).toBeNull()
  view.rerender(<Studio {...props} origin="http://127.0.0.1:19340" />)
  act(() => { vi.advanceTimersByTime(8_000) })
  expect(screen.queryByRole('status')).toBeNull()
  view.unmount()
  await fiber.dispose()
})
