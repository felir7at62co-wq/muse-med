// @vitest-environment jsdom
/** Owner access and navigation through the Main Session sidebar entry. */
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { MainEntry } from '../src/client/MainEntry.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

it('shows the dedicated Muse entry for owners and hides it when coordination is unavailable', async () => {
  const openMain = vi.fn(async () => {})
  const t = makeTranslate(zh, commonZh)
  const view = render(<MainEntry wide openMain={openMain} t={t} useRemoteAccess={() => true} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Muse 主会话' })) })
  expect(openMain).toHaveBeenCalledTimes(1)
  view.rerender(<MainEntry wide openMain={openMain} t={t} useRemoteAccess={() => false} />)
  expect(screen.queryByRole('button', { name: 'Muse 主会话' })).toBeNull()
})

it('shows the compact Muse entry in the sidebar rail without a visible label', () => {
  const view = render(<MainEntry wide={false} openMain={async () => {}} t={makeTranslate(zh, commonZh)} useRemoteAccess={() => true} />)
  const entry = screen.getByRole('button', { name: 'Muse 主会话' })
  expect(entry.textContent).toBe('')
  view.rerender(<MainEntry wide openMain={async () => {}} t={makeTranslate(zh, commonZh)} useRemoteAccess={() => true} />)
  expect(entry.textContent).toBe('Muse 主会话')
})

it('opens the Muse main conversation once when the entry is pressed twice before it settles', async () => {
  const settle = Promise.withResolvers<undefined>()
  const openMain = vi.fn(() => settle.promise)
  render(<MainEntry wide openMain={openMain} t={makeTranslate(zh, commonZh)} useRemoteAccess={() => true} />)
  const entry = screen.getByRole('button', { name: 'Muse 主会话' }) as HTMLButtonElement
  act(() => { fireEvent.click(entry); fireEvent.click(entry) })
  expect(openMain).toHaveBeenCalledTimes(1)
  expect(entry.disabled).toBe(true)
  await act(async () => { settle.resolve(undefined) })
  expect(entry.disabled).toBe(false)
})
