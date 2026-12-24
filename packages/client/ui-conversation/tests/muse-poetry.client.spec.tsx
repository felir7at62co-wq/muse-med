// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { zh } from '../src/client/locales.ts'
import { HeroShell, type HeroShellProps } from '../src/client/skeleton/EmptyHero.tsx'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function mount(reduced = false, withEditor = false) {
  vi.useFakeTimers()
  vi.stubGlobal('dshDesktop', { productName: 'muse-med' })
  const media = new EventTarget()
  Object.assign(media, { matches: reduced })
  vi.stubGlobal('matchMedia', () => media)
  const renderSlot: HeroShellProps['renderSlot'] = () => null
  const hero = <HeroShell t={makeTranslate(zh, commonZh)} renderSlot={renderSlot} />
  const view = render(withEditor ? <div data-composer-seat="">
    {hero}
    <div data-composer-card=""><input data-composer-input="" /><button type="button">Menu</button></div>
  </div> : hero)
  const line = view.container.querySelector('[data-muse-poetry-line]')!
  return { ...view, media, line, phase: () => line.parentElement?.getAttribute('data-verse-phase') }
}

const cadence = 3800
const first = '你站在桥上看风景，'
const second = '看风景人在楼上看你。'

async function advance(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

it('starts with the complete verse and changes only the line on a fixed cadence', async () => {
  const view = mount()
  expect(view.queryByText('探索未至之境')).toBeNull()
  expect(view.queryByText('预览版')).toBeNull()
  expect(view.container.querySelector('[data-muse-caret]')).toBeNull()
  expect(view.line.textContent).toBe(first)
  await advance(cadence - 1)
  expect(view.phase()).toBeNull()
  await advance(1)
  expect(view.phase()).toBe('out')
  await advance(239)
  expect(view.line.textContent).toBe(first)
  await advance(1)
  expect(view.phase()).toBe('in')
  expect(view.line.textContent).toBe(second)
  await advance(cadence - 240)
  expect(view.phase()).toBe('out')
  expect(view.line.textContent).toBe(second)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('shows a complete static verse and responds to reduced-motion changes', async () => {
  const view = mount(true)
  expect(view.line.textContent).toBe(first)
  expect(vi.getTimerCount()).toBe(0)
  expect(view.container.querySelector('[data-muse-caret]')).toBeNull()
  expect(view.container.firstChild).toMatchSnapshot()
  const reduce = (matches: boolean) => {
    act(() => {
      Object.assign(view.media, { matches })
      view.media.dispatchEvent(new Event('change'))
    })
  }
  reduce(false)
  await advance(cadence + 1)
  expect(view.phase()).toBe('out')
  reduce(true)
  expect(view.phase()).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  await advance(8800)
  expect(view.line.textContent).toBe(first)
  view.unmount()
  reduce(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves an idle autofocus running, pauses for editing and resumes after blur', async () => {
  const view = mount(false, true)
  const editor = view.getByRole('textbox')
  editor.focus()
  await advance(cadence + 240)
  expect(view.line.textContent).toBe(second)
  fireEvent.click(editor)
  expect(vi.getTimerCount()).toBe(0)
  await advance(11000)
  expect(view.line.textContent).toBe(second)
  fireEvent.focusOut(editor)
  await advance(cadence + 10)
  expect(view.phase()).toBe('out')
  fireEvent.compositionStart(editor)
  fireEvent.input(editor)
  expect(view.phase()).toBeNull()
  await advance(cadence)
  expect(view.line.textContent).toBe(second)
  expect(vi.getTimerCount()).toBe(0)
  fireEvent.focusOut(editor)
  await advance(cadence + 240)
  expect(view.line.textContent).toBe('明月装饰了你的窗子，')
})

it('cancels the pending swap when hidden and releases the visibility listener on unmount', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const view = mount()
  await advance(cadence + 50)
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(view.phase()).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  await advance(11000)
  expect(view.line.textContent).toBe(first)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  await advance(cadence + 240)
  expect(view.line.textContent).toBe(second)
  view.unmount()
  fireEvent(document, new Event('visibilitychange'))
  expect(vi.getTimerCount()).toBe(0)
})
