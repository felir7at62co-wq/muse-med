// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectProgressCard } from '../src/client/ProjectProgressCard.tsx'
import { en } from '../src/client/locales.ts'
import type { JubianProjectProgress } from '../src/types.ts'

afterEach(cleanup)

function show(snapshot: ResourceSnapshot<JubianProjectProgress>) {
  type Props = ComponentProps<typeof ProjectProgressCard>
  const useResource = vi.fn(() => snapshot)
  const node: Props['node'] = { key: 'project:1', id: 'turn:foo', kind: 'jubian-project-progress', target: 'chat',
    anchorSeq: 1, location: { kind: 'session' }, visibility: 'visible', data: 4543 }
  render(<ProjectProgressCard node={node} projectPageUrl="https://jubian.example/script/detail?tab=shots&id=other"
    t={makeTranslate(en)} useResource={useResource} />)
  return useResource
}

it('shows confirmed counts and links to the exact project while preserving the configured tab', () => {
  const useResource = show({ status: 'live', failure: undefined,
    value: { projectId: 4543, name: 'Night lights', completed: 5, generating: 2, failed: 1, latestCompleted: null } })
  expect(useResource).toHaveBeenCalledWith('dsh-resource://jubian-project-progress/4543/turn%3Afoo')
  expect(screen.getByText('Night lights')).toBeDefined()
  for (const [label, count] of [['Completed', '5'], ['Generating', '2'], ['Failed', '1']] as const) {
    expect(screen.getByText(label).nextElementSibling?.textContent).toBe(count)
  }
  const link = screen.getByRole('link', { name: en.projectProgressOpen })
  expect(link.getAttribute('href')).toBe('https://jubian.example/script/detail?tab=shots&id=4543')
  expect(link.getAttribute('target')).toBe('_blank')
})

it.each([
  { status: 'loading', failure: undefined, text: en.projectProgressLoading },
  { status: 'failed', failure: new RemoteError('jubian-project-progress/authentication', 'Private', {}), text: en.projectProgressSignIn },
  { status: 'failed', failure: new RemoteError('jubian-project-progress/incomplete', 'Private', {}), text: en.projectProgressUnavailable },
] as const)('shows a bounded notice instead of unverified counts ($text)', ({ status, failure, text }) => {
  show({ status, failure, value: undefined })
  expect(screen.getByText('Project 4543')).toBeDefined()
  expect(screen.getByRole('status').textContent).toBe(text)
  expect(screen.queryByText(en.projectProgressCompleted)).toBeNull()
})
