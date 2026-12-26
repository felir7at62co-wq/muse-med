// @vitest-environment jsdom
/** Saved credentials stay private. The current workspace remains operable without any data-station service. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { ConnectorHistoryRow } from '../src/client/ConnectorHistoryRow.tsx'
import { WorkspaceTab } from '../src/client/WorkspaceTab.tsx'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

it.each(['preparing', 'start', 'result'] as const)('hides legacy arguments and credentials in the %s row', (phase) => {
  const fake = 'private-fixture-1234'
  const name = 'muse_connector_token'
  const view = render(<ConnectorHistoryRow {...{
    t: makeTranslate(zh), phase, callId: 'call-1', toolName: name, openFile: vi.fn(), loadImage: vi.fn(),
    block: { name, call: { name, argsRaw: JSON.stringify({ token: fake }) }, content: [{ type: 'text', text: fake }],
      meta: { kind: 'muse_connector_card', connector: 'nexus', token: fake } },
  } as Parameters<typeof ConnectorHistoryRow>[0]} />)
  expect(view.getByText(zh.connectorRow)).toBeTruthy()
  expect(view.container.outerHTML).not.toContain(fake)
  expect(view.container.querySelector('form, input, button')).toBeNull()
})

function setup(available = true, addWorkspace = vi.fn(async (_path: string) => {}), title = 'Story') {
  const list = { items: [
    { sessionIds: ['elsewhere'], title: 'Private', path: '/other' },
    { sessionIds: ['here'], title, path: '/screenplay' },
  ] }
  type Picker = { open: boolean; onPicked: (path: string) => void; onCancel: () => void; onError: () => void }
  const props = {
    t: makeTranslate(en, commonEn), sessionId: 'here', addWorkspace,
    useWorkspaceList: (selector: (snapshot: typeof list) => unknown) => selector(list),
    useDirectoryFlow: (selector: (open: boolean) => boolean) => selector(available),
    renderSlot: (_slot: string, { open, onPicked, onCancel, onError }: Picker) => open && <div role="dialog">
      <button onClick={() => { onPicked('/next') }}>Select</button>
      <button onClick={onCancel}>Cancel</button>
      <button onClick={onError}>Fail</button>
    </div>,
  }
  const view = render(<WorkspaceTab {...props as Parameters<typeof WorkspaceTab>[0]} />)
  const add = view.getByRole('button', { name: en.addWorkspace })
  return { view, add, addWorkspace }
}

it('shows only the current workspace and leaves the picker disabled until it mounts', () => {
  const { view, add } = setup(false)
  expect(view.getByText('Story')).toBeTruthy()
  expect(view.getByText('/screenplay')).toBeTruthy()
  expect(view.queryByText('/other')).toBeNull()
  expect(add.hasAttribute('disabled')).toBe(true)
})

it('keeps the automatic workspace name distinct from the management action', () => {
  const { view, addWorkspace } = setup(true, undefined, 'default-workspace')
  expect(view.getByRole('region', { name: 'Manage workspace' })).toBeDefined()
  expect(view.getByText(commonEn['workspace.defaultName'])).toBeDefined()
  expect(addWorkspace).not.toHaveBeenCalled()
})

it('keeps cancellation and failed directory picks local, and lets the next pick open its workspace', async () => {
  const { view, add, addWorkspace } = setup()
  fireEvent.click(add)
  fireEvent.click(view.getByText('Cancel'))
  expect(view.queryByRole('dialog')).toBeNull()
  fireEvent.click(add)
  fireEvent.click(view.getByText('Fail'))
  expect(view.getByRole('alert').textContent).toBe(en.workspaceUnavailable)
  expect(addWorkspace).not.toHaveBeenCalled()
  fireEvent.click(add)
  expect(view.queryByRole('alert')).toBeNull()
  fireEvent.click(view.getByText('Select'))
  await waitFor(() => { expect(add.hasAttribute('disabled')).toBe(false) })
  expect(addWorkspace).toHaveBeenCalledExactlyOnceWith('/next')
})

it('shows the workspace error when the chosen folder cannot be opened', async () => {
  const { view, add } = setup(true, vi.fn().mockRejectedValue(new Error('unavailable')))
  fireEvent.click(add)
  fireEvent.click(view.getByText('Select'))
  expect((await view.findByRole('alert')).textContent).toBe(en.workspaceUnavailable)
})
