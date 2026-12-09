// @vitest-environment jsdom
/** The Muse workspace tab shows the active folder and adopts paths from the shared chooser. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceTab } from '../src/client/WorkspaceTab.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

type TabProps = ComponentProps<typeof WorkspaceTab>
const sessionId = SessionId('active-session')

function openTab({ available = true, attached = true, addWorkspace = vi.fn<TabProps['addWorkspace']>().mockResolvedValue(undefined) } = {}) {
  const workspace = {
    workspaceId: 'story' as WorkspaceId, path: '/work/story', title: 'Story', sessionIds: [sessionId],
    createdAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z',
  }
  const useWorkspaceList: TabProps['useWorkspaceList'] = select => select({
    items: attached ? [workspace] : [], archivedSessionIds: [], pinnedSessionIds: [], phase: 'ready', state: 'idle', error: null,
  })
  const useDirectoryFlow: TabProps['useDirectoryFlow'] = select => select(available)
  const picker: DirectoryFlowOwnerProps[] = []
  const renderSlot = (_key: 'workspace.environment.directoryFlow', owner: DirectoryFlowOwnerProps) => {
    picker.push(owner)
    return owner.open ? <div role="dialog" aria-label="Directory chooser" /> : null
  }
  // Slot runtime props used by the parent tab host are supplied there; the tab uses only these seats.
  const props = { sessionId, t: makeTranslate(en), useWorkspaceList, useDirectoryFlow,
    renderSlot: renderSlot as TabProps['renderSlot'], addWorkspace } as TabProps
  render(<WorkspaceTab {...props} />)
  return { picker: () => picker.at(-1)!, addWorkspace, add: screen.getByRole('button', { name: 'Add workspace' }) }
}

it('shows the active folder and closes a cancelled directory chooser', () => {
  const tab = openTab()
  expect(screen.getByText('Story')).toBeTruthy()
  expect(screen.getByText('/work/story')).toBeTruthy()
  fireEvent.click(tab.add)
  expect(screen.getByRole('dialog', { name: 'Directory chooser' })).toBeTruthy()
  act(() => { tab.picker().onCancel() })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(tab.addWorkspace).not.toHaveBeenCalled()
})

it('offers no chooser while the directory slot is unavailable', () => {
  const tab = openTab({ available: false, attached: false })
  expect(screen.queryByText('/work/story')).toBeNull()
  expect(tab.add).toHaveProperty('disabled', true)
  fireEvent.click(tab.add)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('recovers from chooser and adoption errors, then adopts a folder once while busy', async () => {
  const pending = Promise.withResolvers<undefined>()
  const addWorkspace = vi.fn<TabProps['addWorkspace']>()
    .mockRejectedValueOnce(new Error('directory unavailable'))
    .mockReturnValueOnce(pending.promise)
  const tab = openTab({ addWorkspace })

  fireEvent.click(tab.add)
  act(() => { tab.picker().onError('chooser unavailable') })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('alert').textContent).toBe('Unable to open the workspace.')

  fireEvent.click(tab.add)
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { tab.picker().onPicked('/work/unavailable') })
  await screen.findByRole('alert')
  expect(tab.add).toHaveProperty('disabled', false)

  fireEvent.click(tab.add)
  act(() => { tab.picker().onPicked('/work/new') })
  expect(tab.add).toHaveProperty('disabled', true)
  expect(tab.picker().busy).toBe(true)
  act(() => { tab.picker().onPicked('/work/duplicate') })
  expect(addWorkspace.mock.calls).toEqual([['/work/unavailable'], ['/work/new']])

  pending.resolve(undefined)
  await waitFor(() => { expect(tab.add).toHaveProperty('disabled', false) })
  expect(screen.queryByRole('alert')).toBeNull()
})
