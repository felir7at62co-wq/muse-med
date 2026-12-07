// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

function fixture() {
  const accountRevision = createSnapshotStore(0)
  const read = vi.fn<MuseConsoleCardInjected['read']>().mockResolvedValue({ ok: true, value: tasks })
  const save = vi.fn<MuseConsoleCardInjected['save']>().mockResolvedValue({ ok: true, value: { version: 4 } })
  const dictionary: Readonly<Partial<Record<string, string>>> = en
  const props: MuseConsoleCardProps = {
    node: { key: 'console-card', id: 'card', kind: 'muse-console-card', target: 'chat', anchorSeq: 1,
      location: { kind: 'session' }, visibility: 'visible', data: { board: 'tasks' } },
    accountRevision, read, save,
    t: (key, values = {}) => (dictionary[key] ?? key).replace(/\{(\w+)\}/gu, (_, name: string) => {
      const value = values[name]
      return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
    }),
  }
  return { ...render(<MuseConsoleCard {...props} />), accountRevision, read, save, props }
}

describe('Console conversation cards', () => {
  it('uses only allowed card fields and declines malformed metadata', () => {
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', taskId: 4, query: 'Lanterns', pageUrl: 'https://other.example/' }))
      .toEqual({ board: 'tasks', taskId: 4, query: 'Lanterns' })
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'admin' })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'projects', taskId: 4 })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', taskId: '4' })).toBeNull()
    expect(consoleCardRequest({ kind: 'muse-console-card', board: 'tasks', query: ' ' })).toBeNull()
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

  it('reads a different Console board into a compact preview and refreshes its contents', async () => {
    const { read, save, props, rerender } = fixture()
    await screen.findByText('Lanterns')
    const projects = {
      board: 'projects', pageUrl: 'https://muse.example/console/projects',
      items: [{ label: 'First project', detail: 'In production' }], total: 3,
    } as const satisfies MuseConsoleCardValue
    read.mockResolvedValueOnce({ ok: true, value: projects })
    const node = { ...props.node, data: { board: 'projects', query: 'First' } } as const
    rerender(<MuseConsoleCard {...props} node={node} />)
    expect(await screen.findByText('First project')).toBeDefined()
    expect(screen.getByRole('link', { name: 'Open in Console' }).getAttribute('href')).toBe(projects.pageUrl)
    expect(screen.getByText('Showing 1 of 3')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(read).toHaveBeenLastCalledWith({ board: 'projects', query: 'First' })
    read.mockResolvedValueOnce({ ok: true, value: { ...projects, items: [], total: 0 } })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('No matching records.')).toBeDefined()
    expect(screen.queryByText('First project')).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it('drops private rows when the account changes and ignores a late response from the old login', async () => {
    const { accountRevision, read } = fixture()
    await screen.findByText('Lanterns')
    const pending = Promise.withResolvers<Awaited<ReturnType<MuseConsoleCardInjected['read']>>>()
    read.mockReturnValueOnce(pending.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    read.mockResolvedValueOnce({ ok: false, code: 'muse-console/sign-in-required' })
    act(() => { accountRevision.set(1) })
    expect(await screen.findByText(/Confirm your sign-in/u)).toBeDefined()
    await act(async () => { pending.resolve({ ok: true, value: tasks }) })
    expect(screen.queryByText('Lanterns')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open task board' })).toBeNull()
  })
})
