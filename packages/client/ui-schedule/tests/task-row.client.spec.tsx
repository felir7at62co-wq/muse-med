// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ScheduleCatalogEntry, ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { DELETE_CONFIRM_MS, TaskRow, type TaskRowProps } from '../src/client/TaskRow.tsx'
import { formatScheduleFrequency } from '../src/client/schedule-format.ts'
import { en, zh } from '../src/client/task-manager-locales.ts'
import css from '../src/client/TaskManagerPage.module.css'
import { pinSystemZone } from './zone-fixture.ts'

const NOW = Date.parse('2026-09-30T12:00:00.000Z')
const alpha = 'session-alpha' as SessionId

const active: ScheduleCatalogEntry = { kind: 'rrule',
  id: 'task-active' as ScheduleId, title: 'Review release', prompt: 'Review release',
  rrule: 'DTSTART;TZID=UTC:20261001T090000\nRRULE:FREQ=DAILY', scheduledAt: '2026-10-01T09:00:00.000Z',
  target: { kind: 'session', sessionId: alpha }, involvedSessionIds: [alpha], status: 'active',
  createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
}
const paused: ScheduleCatalogEntry = { ...active, id: 'task-paused' as ScheduleId, title: 'Paused digest', status: 'paused' }
const ended: ScheduleCatalogEntry = { ...active, id: 'task-ended' as ScheduleId, title: 'Old run', status: 'ended' }

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  pinSystemZone('Asia/Shanghai')
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Mount one row with spies for its three actions and the page-supplied state. */
function mount(record: ScheduleCatalogEntry, overrides: Partial<TaskRowProps> = {}, dictionary: typeof en | typeof zh = en) {
  const onOpen = vi.fn<TaskRowProps['onOpen']>()
  const onToggle = vi.fn<TaskRowProps['onToggle']>(async () => 'saved')
  const onDelete = vi.fn<TaskRowProps['onDelete']>(async () => 'deleted')
  const props: TaskRowProps = {
    record, detailId: 'detail', selected: false, now: NOW, zone: { system: 'UTC', label: zone => zone },
    ready: true, deleting: false, t: makeTranslate(dictionary), onOpen, onToggle, onDelete, ...overrides,
  }
  const view = render(<ul><li><TaskRow {...props} /></li></ul>)
  return { onOpen, onToggle, onDelete, view, props }
}

/** A row button's name: the key's text with the task's title in it. */
const label = (dictionary: typeof en | typeof zh, key: 'row.pause' | 'row.resume' | 'row.deleteTask', title: string): string =>
  dictionary[key].replace('{title}', title)
const pause = (dictionary: typeof en | typeof zh = en, title = 'Review release'): HTMLElement =>
  screen.getByRole('button', { name: label(dictionary, 'row.pause', title) })
const resume = (dictionary: typeof en | typeof zh = en, title = 'Paused digest'): HTMLElement =>
  screen.getByRole('button', { name: label(dictionary, 'row.resume', title) })
const trash = (dictionary: typeof en | typeof zh = en, title = 'Review release'): HTMLElement =>
  screen.getByRole('button', { name: label(dictionary, 'row.deleteTask', title) })

describe('TaskRow', () => {
  it('is text: the name over one line of its rule and next run, opening the detail from the name', () => {
    const { onOpen, view } = mount(active)
    const main = screen.getByRole('button', { name: 'Review release' })
    expect(main.classList.contains(css.rowMain!)).toBe(true)
    expect(main.textContent).toContain(formatScheduleFrequency(active, makeTranslate(en), { system: 'UTC', label: zone => zone }))
    expect(main.textContent).toContain(en['list.nextPrefix'])
    expect(main.getAttribute('aria-expanded')).toBe('false')
    // No glyph leads the row; the only svgs are the two action icons.
    expect(view.container.querySelectorAll(`.${css.rowMain!} svg`)).toHaveLength(0)
    fireEvent.click(main)
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(main)
  })

  it('names a paused or ended row by its state in place of the next run, and ends with the right buttons', () => {
    const { view } = mount(paused)
    expect(screen.getByRole('button', { name: 'Paused digest' }).textContent).toContain(en['status.paused'])
    expect(screen.getByRole('button', { name: 'Paused digest' }).textContent).not.toContain(en['list.nextPrefix'])
    expect(resume()).toBeDefined()
    expect(screen.queryByRole('button', { name: label(en, 'row.pause', 'Paused digest') })).toBeNull()
    view.unmount()
    mount(ended)
    expect(screen.getByRole('button', { name: 'Old run' }).textContent).toContain(en['status.ended'])
    expect(screen.queryByRole('button', { name: label(en, 'row.pause', 'Old run') })).toBeNull()
    expect(screen.queryByRole('button', { name: label(en, 'row.resume', 'Old run') })).toBeNull()
    expect(trash(en, 'Old run')).toBeDefined()
  })

  it('pauses and resumes in place from the row\'s own record, without opening the detail', async () => {
    const first = mount(active)
    await act(async () => { fireEvent.click(pause()) })
    expect(first.onToggle).toHaveBeenCalledExactlyOnceWith(active)
    expect(first.onOpen).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
    first.view.unmount()
    const second = mount(paused)
    await act(async () => { fireEvent.click(resume()) })
    expect(second.onToggle).toHaveBeenCalledExactlyOnceWith(paused)
  })

  it('states why a pause was refused under the row, and clears it on the next try', async () => {
    const onToggle = vi.fn<TaskRowProps['onToggle']>()
      .mockResolvedValueOnce({ failed: 'host.conflict' }).mockResolvedValueOnce('saved')
    mount(active, { onToggle })
    await act(async () => { fireEvent.click(pause()) })
    expect(screen.getByRole('alert').textContent).toBe(en['host.conflict'])
    await act(async () => { fireEvent.click(pause()) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores a second press while a pause is running', async () => {
    let finish: (value: 'saved') => void = () => {}
    const onToggle = vi.fn<TaskRowProps['onToggle']>(() => new Promise((done) => { finish = done }))
    mount(active, { onToggle })
    fireEvent.click(pause())
    fireEvent.click(pause())
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(pause().getAttribute('aria-disabled')).toBe('true')
    await act(async () => { finish('saved') })
    expect(pause().getAttribute('aria-disabled')).toBeNull()
  })

  it('allows a replacement row to mount while the old pause settles', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<TaskRowProps['onToggle']>>>()
    const onToggle = vi.fn<TaskRowProps['onToggle']>(() => pending.promise)
    const { view } = mount(active, { onToggle })
    fireEvent.click(pause())
    expect(onToggle).toHaveBeenCalledExactlyOnceWith(active)
    view.unmount()
    mount(active)

    await act(async () => { pending.resolve({ failed: 'host.conflict' }) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(pause().getAttribute('aria-disabled')).toBeNull()
  })

  it('asks again before it deletes: the first press names the task, the second deletes', () => {
    const { onDelete, onToggle } = mount(active)
    fireEvent.click(trash())
    expect(onDelete).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe(`Delete Review release? ${en['row.confirmDelete'].split('? ')[1]}`)
    const again = screen.getByRole('button', { name: en['row.deleteAgain'] })
    expect(again.textContent).toBe(en['row.delete'])
    expect(again.classList.contains(css.rowActionDanger!)).toBe(true)
    fireEvent.click(again)
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(active)
    expect(onToggle).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
    expect(trash()).toBeDefined()
  })

  it('takes the question back after the delay, so a later first press asks again', () => {
    vi.useFakeTimers()
    const { onDelete } = mount(active)
    fireEvent.click(trash())
    expect(screen.getByRole('status')).toBeDefined()
    act(() => { vi.advanceTimersByTime(DELETE_CONFIRM_MS - 1) })
    expect(screen.getByRole('status')).toBeDefined()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(trash())
    expect(onDelete).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toBeDefined()
  })

  const running: ScheduleCatalogEntry = { ...active, executionActive: true }
  it.each<[string, Partial<TaskRowProps>, ScheduleCatalogEntry]>([
    ['the catalog has not loaded', { ready: false }, active],
    ['a deletion is in flight', { deleting: true }, active],
    ['the task is running or just delivered', {}, running],
  ])('ignores both buttons while %s', async (_name, overrides, record) => {
    const { onToggle, onDelete } = mount(record, overrides)
    expect(pause().getAttribute('aria-disabled')).toBe('true')
    expect(trash().getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(pause()) })
    fireEvent.click(trash())
    expect(onToggle).not.toHaveBeenCalled()
    expect(onDelete).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('reads in the active locale', () => {
    mount(active, {}, zh)
    expect(pause(zh)).toBeDefined()
    fireEvent.click(trash(zh))
    expect(screen.getByRole('status').textContent).toBe('删除「Review release」？再点一次删除，任务会彻底删除。')
    expect(screen.getByRole('button', { name: zh['row.deleteAgain'] }).textContent).toBe('删除')
  })

  it('marks the selected row and points the name button at its detail', () => {
    const { view } = mount(active, { selected: true })
    const main = screen.getByRole('button', { name: 'Review release' })
    expect(main.getAttribute('aria-expanded')).toBe('true')
    expect(main.getAttribute('aria-controls')).toBe('detail')
    expect(view.container.querySelector(`.${css.row!}`)?.classList.contains(css.selectedRow!)).toBe(true)
  })
})
