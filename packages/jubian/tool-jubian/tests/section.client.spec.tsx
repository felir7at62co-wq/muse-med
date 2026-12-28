// @vitest-environment jsdom
/** Exercising the English editor directly keeps display failures separate from the Remote tests. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { OfficialKeySection } from '../src/client/OfficialKeySection.tsx'
import { en } from '../src/client/locales.ts'
import type { OfficialStatus } from '../src/types.ts'

afterEach(cleanup)

const saved: OfficialStatus = { state: 'configured', owner: 'login-fixture', selected: true }
const t = makeTranslate(en)

function editor() {
  const api = {
    officialStatus: vi.fn(async () => saved),
    officialSet: vi.fn(async () => saved),
    officialUnset: vi.fn(async (): Promise<OfficialStatus> => ({ state: 'missing', owner: saved.owner!, selected: true })),
    officialCheck: vi.fn(async (): Promise<OfficialStatus> => ({ ...saved, state: 'verified', toolCount: 3 })),
  }
  const view = render(<OfficialKeySection {...api} connected t={t} />)
  return { ...api, view }
}

const field = () => screen.findByLabelText<HTMLInputElement>(en.officialField)
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

it('replaces a key once with Enter and never validates or echoes a draft', async () => {
  const { officialSet, officialCheck, view } = editor()
  const input = await field()
  expect(input.placeholder).toBe(en.officialReplacement)
  const pending = Promise.withResolvers<OfficialStatus>()
  officialSet.mockReturnValueOnce(pending.promise)
  fireEvent.change(input, { target: { value: '  fixture-replacement  ' } })
  expect(screen.getByText(en.officialDraft)).toBeDefined()
  expect(button(en.officialCheck).disabled).toBe(true)
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', repeat: true })
  expect(officialSet).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(input.disabled).toBe(true)
  expect(input.value).toBe('')
  expect(screen.getByText(en.saving)).toBeDefined()
  expect(officialSet).toHaveBeenCalledExactlyOnceWith('fixture-replacement', saved.owner)
  expect(view.container.innerHTML).not.toContain('fixture-replacement')
  expect(officialCheck).not.toHaveBeenCalled()
  await act(async () => { pending.resolve(saved) })
  await screen.findByText(en.officialConfigured)
  expect(input.value).toBe('')
})

it.each(['a b', '请检查', 'a'.repeat(2049)])('keeps malformed edits out of the host', async (invalid) => {
  const { officialSet } = editor()
  const input = await field()
  fireEvent.change(input, { target: { value: invalid } })
  expect(screen.getByRole('alert').textContent).toBe(en.officialInvalid)
  expect(button(en.officialReplace).disabled).toBe(true)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(officialSet).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input.value).toBe('')
  expect(button(en.officialCheck).disabled).toBe(false)
})

it('cancels a confirmation or draft without removing a saved key', async () => {
  const { officialUnset, officialSet } = editor()
  const input = await field()
  fireEvent.click(button(en.officialClear))
  expect(screen.getByText(en.officialConfirmHint)).toBeDefined()
  fireEvent.keyDown(button(en.officialConfirm), { key: 'Escape' })
  fireEvent.change(input, { target: { value: 'discard-this-draft' } })
  fireEvent.click(button(en.recoveryCancel))
  expect(input.value).toBe('')
  expect(officialSet).not.toHaveBeenCalled()
  expect(officialUnset).not.toHaveBeenCalled()
})

it.each([
  ['denied', en.officialDenied], ['rate-limited', en.officialLimited],
  ['timeout', en.officialTimeout], ['connection', en.officialConnection],
] as const)('reports %s instead of leaving a previous positive result visible', async (checkFailure, text) => {
  const { officialCheck } = editor()
  await field()
  fireEvent.click(button(en.officialCheck))
  await screen.findByText(t('officialVerified', { count: 3 }))
  expect(screen.getByText(en.officialScope)).toBeDefined()
  officialCheck.mockResolvedValueOnce({ ...saved, checkFailure })
  fireEvent.click(button(en.officialCheck))
  expect((await screen.findByRole('alert')).textContent).toBe(text)
  expect(screen.queryByText(t('officialVerified', { count: 3 }))).toBeNull()
  expect(officialCheck).toHaveBeenCalledTimes(2)
  expect(button(en.officialClear).disabled).toBe(false)
})

it('keeps a write with unknown outcome stopped until a fresh read', async () => {
  const { officialUnset, officialStatus } = editor()
  await field()
  officialUnset.mockResolvedValueOnce({ state: 'unavailable' })
  fireEvent.click(button(en.officialClear))
  fireEvent.click(button(en.officialConfirm))
  await screen.findByText(en.officialWriteUnknown)
  expect(screen.queryByLabelText(en.officialField)).toBeNull()
  expect(officialStatus).toHaveBeenCalledOnce()
  fireEvent.click(button(en.officialRefresh))
  await screen.findByText(en.officialConfigured)
  expect(officialUnset).toHaveBeenCalledOnce()
  expect(officialStatus).toHaveBeenCalledTimes(2)
})
