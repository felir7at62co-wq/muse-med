// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MuseConsoleCardValue, MuseConsoleViewer } from '@deepseek-ai/dsh-muse-account/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MuseConsoleCard, type MuseConsoleCardInjected, type MuseConsoleCardProps } from '../src/client/MuseConsoleCard.tsx'
import { consoleCardRequest } from '../src/client/console-card-definition.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const viewer = 'fixture-viewer' as MuseConsoleViewer
const tasks = {
  board: 'tasks', pageUrl: 'https://muse.example/console/tasks', viewer, total: 2,
  rows: [
    { id: 4, version: 3, title: 'Lanterns', stage: 'Production', note: 'Original note', due: '2026-12-13', canEdit: true },
    { id: 9, version: 5, title: 'Mountain', stage: 'Delivery', note: '', due: null, canEdit: false },
  ],
} as const satisfies MuseConsoleCardValue

function fixture(request: MuseConsoleCardProps['node']['data'] = { board: 'tasks' }) {
  const accountRevision = createSnapshotStore(0)
  const read = vi.fn<MuseConsoleCardInjected['read']>().mockResolvedValue({ ok: true, value: tasks })
  const save = vi.fn<MuseConsoleCardInjected['save']>().mockResolvedValue({ ok: true, value: { version: 4 } })
  const dictionary: Readonly<Partial<Record<string, string>>> = en
  const props: MuseConsoleCardProps = {
    node: { key: 'console-card', id: 'card', kind: 'muse-console-card', target: 'chat', anchorSeq: 1,
      location: { kind: 'session' }, visibility: 'visible', data: request },
    accountRevision, read, save,
    t: (key, values = {}) => (dictionary[key] ?? key).replace(/\{(\w+)\}/gu, (_, name: string) => {
      const value = values[name]
      return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
    }),
  }
  return { ...render(<MuseConsoleCard {...props} />), accountRevision, read, save, props }
}

function editNote(note: string): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: note } })
  return screen.getByRole('button', { name: 'Save' })
}

describe('Console conversation cards', () => {
  it('uses only allowed card fields and declines malformed metadata', () => {
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', taskId: 4, query: 'Lanterns', pageUrl: 'https://other.example/' }))
      .toEqual({ board: 'tasks', taskId: 4, query: 'Lanterns' })
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'admin' })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'projects', taskId: 4 })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', taskId: '4' })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', taskId: 0 })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', taskId: 1.5 })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', query: ' ' })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', query: 12 })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', query: 'a'.repeat(121) })).toBeNull()
    expect(consoleCardRequest({ kind: 'older-card', board: 'tasks' })).toBeNull()
    expect(consoleCardRequest([])).toBeNull()
    expect(consoleCardRequest(null)).toBeNull()
    expect(consoleCardRequest('{"kind":"muse-console-card","board":"tasks"}')).toBeNull()
  })

  it('saves changed fields for an authorized row and rereads the confirmed values', async () => {
    const { read, save } = fixture()
    const original = await screen.findByText('Original note')
    const firstRow = within(original.closest('li')!)
    const secondRow = within(screen.getByText('Mountain').closest('li')!)
    expect(secondRow.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Open task board' }).getAttribute('href')).toBe(tasks.pageUrl)
    const updated = { ...tasks.rows[0], note: 'New plan', due: null, version: 4 }
    read.mockResolvedValueOnce({ ok: true, value: { ...tasks, rows: [updated, tasks.rows[1]] } })
    fireEvent.click(firstRow.getByRole('button', { name: 'Edit' }))
    fireEvent.change(firstRow.getByLabelText('Note'), { target: { value: 'New plan' } })
    fireEvent.change(firstRow.getByLabelText('Due date'), { target: { value: '' } })
    fireEvent.click(firstRow.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('New plan')).toBeDefined()
    expect((await screen.findByRole('status')).textContent).toContain('Saved to Muse Console.')
    expect(save).toHaveBeenCalledExactlyOnceWith({ viewer, id: 4, version: 3, fields: { note: 'New plan', due: null } })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('shows the newer row after a conflict and never retries the write', async () => {
    const { read, save } = fixture()
    await screen.findByText('Original note')
    read.mockResolvedValueOnce({ ok: true, value: { ...tasks, rows: [{ ...tasks.rows[0], version: 4, note: 'Another edit' }] } })
    save.mockResolvedValueOnce({ ok: false, code: 'muse-console/conflict' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Old version edit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Another edit')).toBeDefined()
    expect((await screen.findByRole('status')).textContent).toContain('Review the latest version')
    expect(screen.queryByText('Old version edit')).toBeNull()
    expect(save).toHaveBeenCalledOnce()
  })

  it('retains invalid edits for correction and closes the draft on cancellation without saving again', async () => {
    const request = { board: 'tasks', taskId: 4 } as const
    const { read, save } = fixture(request)
    await screen.findByText('Original note')
    save.mockResolvedValueOnce({ ok: false, code: 'muse-console/invalid' })
    const submit = editNote('Rejected edit')
    fireEvent.click(submit)
    expect(await screen.findByText('Check the note and due date.')).toBeDefined()
    expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Rejected edit')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('Original note')).toBeDefined()
    expect(save).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledExactlyOnceWith(request)
  })

  it('saves a newly added date alone and ignores duplicate or unchanged submissions', async () => {
    const { read, save } = fixture()
    await screen.findByText('Original note')
    read.mockResolvedValueOnce({ ok: true, value: { ...tasks, rows: [{ ...tasks.rows[0], due: null }] } })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => { expect(screen.queryByText('Due 2026-12-13')).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const form = screen.getByRole('button', { name: 'Save' }).closest('form')!
    fireEvent.submit(form)
    expect(save).not.toHaveBeenCalled()
    const pending = Promise.withResolvers<Awaited<ReturnType<MuseConsoleCardInjected['save']>>>()
    save.mockReturnValueOnce(pending.promise)
    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-12-17' } })
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(save).toHaveBeenCalledExactlyOnceWith({ viewer, id: 4, version: 3, fields: { due: '2026-12-17' } })
    await act(async () => { pending.resolve({ ok: true, value: { version: 4 } }) })
  })

  it.each(['muse-console/account-changed', 'muse-console/forbidden'])(
    'clears private values after a denied save (%s)', async (code) => {
      const { read, save } = fixture()
      await screen.findByText('Original note')
      save.mockResolvedValueOnce({ ok: false, code })
      read.mockResolvedValueOnce({ ok: false, code })
      fireEvent.click(editNote('Private draft'))
      const notice = code === 'muse-console/forbidden' ? /does not have permission/u : /Confirm your sign-in/u
      expect(await screen.findByText(notice)).toBeDefined()
      expect(screen.queryByText('Original note')).toBeNull()
      expect(screen.queryByLabelText('Note')).toBeNull()
      expect(screen.queryByRole('link', { name: 'Open task board' })).toBeNull()
    },
  )

  it.each(['unconfirmed response', 'network error'])(
    'shows the latest task instead of retrying an uncertain save (%s)', async (failure) => {
      const { read, save } = fixture()
      await screen.findByText('Original note')
      if (failure === 'network error') save.mockRejectedValueOnce(new Error('connection dropped'))
      else save.mockResolvedValueOnce({ ok: false, code: 'muse-console/unconfirmed' })
      read.mockResolvedValueOnce({ ok: true, value: { ...tasks, rows: [{ ...tasks.rows[0], note: 'Current task' }] } })
      fireEvent.click(editNote('My draft'))
      expect(await screen.findByText('Current task')).toBeDefined()
      expect(screen.getByText(/save could not be confirmed/u)).toBeDefined()
      expect(save).toHaveBeenCalledOnce()
      expect(read).toHaveBeenCalledTimes(2)
    },
  )

  it.each(['late result', 'late error'])('ignores a save finishing after a replacement login (%s)', async (failure) => {
    const { accountRevision, read, save } = fixture()
    await screen.findByText('Original note')
    const pending = Promise.withResolvers<Awaited<ReturnType<MuseConsoleCardInjected['save']>>>()
    save.mockReturnValueOnce(pending.promise)
    fireEvent.click(editNote('Old account draft'))
    read.mockResolvedValueOnce({ ok: false, code: 'muse-console/sign-in-required' })
    act(() => { accountRevision.set(1) })
    expect(await screen.findByText(/Confirm your sign-in/u)).toBeDefined()
    await act(async () => {
      if (failure === 'late error') pending.reject(new Error('old connection closed'))
      else pending.resolve({ ok: true, value: { version: 4 } })
    })
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('Original note')).toBeNull()
    expect(screen.queryByText(/Saved to Muse Console/u)).toBeNull()
  })

  it('retains the latest summary through a transient read failure and clears it when authorization is refused', async () => {
    const { read } = fixture()
    await screen.findByText('Original note')
    read.mockRejectedValueOnce(new Error('connection dropped'))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText(/temporarily unavailable/u)).toBeDefined()
    expect(screen.getByText('Original note')).toBeDefined()
    read.mockResolvedValueOnce({ ok: false, code: 'muse-console/unavailable' })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText(/temporarily unavailable/u)).toBeDefined()
    expect(screen.getByText('Original note')).toBeDefined()
    read.mockResolvedValueOnce({ ok: false, code: 'muse-console/forbidden' })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText(/does not have permission/u)).toBeDefined()
    expect(screen.queryByText('Original note')).toBeNull()
  })

  it('reads a different Console board into a compact preview and refreshes its contents', async () => {
    const { read, save, props, rerender } = fixture()
    await screen.findByText('Lanterns')
    const projects = {
      board: 'projects', pageUrl: 'https://muse.example/console/projects',
      items: [{ label: 'First project', detail: 'In production' }, { label: 'Second project' }], total: 3,
    } as const satisfies MuseConsoleCardValue
    read.mockResolvedValueOnce({ ok: true, value: projects })
    const node = { ...props.node, data: { board: 'projects', query: 'First' } } as const
    rerender(<MuseConsoleCard {...props} node={node} />)
    expect(await screen.findByText('First project')).toBeDefined()
    expect(screen.getByRole('link', { name: 'Open in Console' }).getAttribute('href')).toBe(projects.pageUrl)
    expect(screen.getByText('Showing 2 of 3')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(read).toHaveBeenLastCalledWith({ board: 'projects', query: 'First' })
    read.mockResolvedValueOnce({ ok: true, value: { ...projects, items: [], total: 0 } })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('No matching records.')).toBeDefined()
    expect(screen.queryByText('First project')).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['late result', 'late error'])('drops private rows after an account change (%s)', async (failure) => {
    const { accountRevision, read } = fixture()
    await screen.findByText('Lanterns')
    const pending = Promise.withResolvers<Awaited<ReturnType<MuseConsoleCardInjected['read']>>>()
    read.mockReturnValueOnce(pending.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    read.mockResolvedValueOnce({ ok: false, code: 'muse-console/sign-in-required' })
    act(() => { accountRevision.set(1) })
    expect(await screen.findByText(/Confirm your sign-in/u)).toBeDefined()
    await act(async () => {
      if (failure === 'late error') pending.reject(new Error('old connection closed'))
      else pending.resolve({ ok: true, value: tasks })
    })
    expect(screen.queryByText('Lanterns')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open task board' })).toBeNull()
  })
})
