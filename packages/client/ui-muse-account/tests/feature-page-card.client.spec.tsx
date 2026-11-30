// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ResourceProtocol, ResourceProtocolMap, ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { MuseDataBoardPreview, MuseDataBoardWorkId } from '@deepseek-ai/dsh-muse-account/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { FeaturePageCard } from '../src/client/FeaturePageCard.tsx'
import { dataBoardRankingAddress } from '../src/client/data-board-resource.ts'
import type { LocalFeature } from '../src/client/feature-local-navigation.ts'
import type { FeaturePageId } from '../src/client/feature-page-request.ts'
import { en } from '../src/client/locales.ts'
import type { FeedbackConfig } from '../src/feedback-config.ts'

afterEach(cleanup)

type Props = ComponentProps<typeof FeaturePageCard>
type TestResource = ResourceSnapshot<boolean | MuseDataBoardPreview>
const feedbackUrl = 'https://muse.example/feedback'
const idle = { status: 'none', value: undefined, failure: undefined } satisfies TestResource
const live = (value: boolean | MuseDataBoardPreview): TestResource => ({ status: 'live', value, failure: undefined })
const overall = dataBoardRankingAddress('request-42', 'comprehensive')
const comic = dataBoardRankingAddress('request-42', 'comic')
const admin = 'dsh-resource://muse-feature-admin/current/0'

function fixture(data: readonly FeaturePageId[], pages: FeedbackConfig = { feedbackUrl }, local: readonly LocalFeature[] = []) {
  const resources = new Map<string, TestResource>()
  const account = { revision: 0 }
  const read = vi.fn((address: string) => resources.get(address) ?? idle)
  const props: Props = {
    ...({} as Omit<Props, 'node' | 't' | 'pages' | 'useResource' | 'useLocalFeatures' | 'useAccountRevision'>),
    node: { ...({} as Omit<Props['node'], 'data' | 'id'>), data, id: 'request-42' },
    pages,
    t: makeTranslate(en),
    useLocalFeatures: select => select(local),
    useAccountRevision: select => select(account.revision),
    useResource: <P extends ResourceProtocol>(address: string): ResourceSnapshot<ResourceProtocolMap[P]> =>
      read(address) as ResourceSnapshot<ResourceProtocolMap[P]>,
  }
  const view = render(<FeaturePageCard {...props} />)
  return { ...view, read, resources, account, redraw: () => { view.rerender(<FeaturePageCard {...props} />) } }
}

it('opens an available local destination through its owner and a Web destination in a separate tab', () => {
  const open = vi.fn()
  const f = fixture(['panel:missing', 'settings:models', 'script-library', 'feedback'],
    { feedbackUrl, consoleUrl: 'https://console.example/console' }, [{ id: 'settings:models', label: 'Models', open }])
  expect(screen.getAllByRole('region')).toHaveLength(3)
  expect(screen.getByRole('region', { name: 'Models' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Open' }))
  expect(open).toHaveBeenCalledOnce()
  expect(screen.getAllByRole('link').map(link => [link.getAttribute('href'), link.getAttribute('target')])).toEqual([
    ['https://console.example/console/scripts', '_blank'],
    ['https://console.example/console/feedback', '_blank'],
  ])
  expect(screen.getAllByRole('link').every(link => link.getAttribute('rel') === 'noopener noreferrer')).toBe(true)
  expect(f.read).toHaveBeenCalledWith('muse-feature://inactive')
})

it('keeps the standalone feedback destination and omits other destinations without a resolved URL', () => {
  fixture(['data-board', 'script-library', 'feedback'])
  expect(screen.getAllByRole('region').map(region => region.getAttribute('aria-label'))).toEqual(['Feedback'])
  expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe(feedbackUrl)
})

it('renders restricted links only with live administrator access', () => {
  const f = fixture(['server-status'], { feedbackUrl, consoleUrl: 'https://muse.example/console' })
  expect(screen.queryByRole('link')).toBeNull()
  expect(f.read).toHaveBeenCalledWith(admin)
  f.resources.set(admin, live(false))
  f.redraw()
  expect(screen.queryByRole('link')).toBeNull()
  f.resources.set(admin, live(true))
  f.redraw()
  expect(screen.getByRole('link').getAttribute('href')).toBe('https://muse.example/console/server')
  f.account.revision += 1
  f.redraw()
  expect(f.read).toHaveBeenLastCalledWith('dsh-resource://muse-feature-admin/current/1')
  expect(screen.queryByRole('link')).toBeNull()
})

it('handles loading, unavailable access, empty rankings, and reported or missing ranking fields', () => {
  const f = fixture(['data-board'], { feedbackUrl, dataBoardUrl: 'https://muse.example/console/data?date=2000-01-01' })
  expect(screen.getByRole('status').textContent).toBe(en.dataBoardUnavailable)
  f.resources.set(overall, { ...idle, status: 'loading' })
  f.redraw()
  expect(screen.getByRole('status').getAttribute('aria-label')).toBe(en.dataBoardLoading)
  const signIn = new RemoteError('muse-data-board/sign-in-required', 'Remote detail', {})
  f.resources.set(overall, { status: 'failed', failure: signIn, value: undefined })
  f.redraw()
  expect(screen.getByRole('status').textContent).toBe(en.dataBoardSignIn)
  const board = { boardName: '综合热播榜', date: null, rows: [] }
  f.resources.set(overall, live(board))
  f.redraw()
  expect(screen.getByRole('status').textContent).toBe(en.dataBoardEmpty)
  const fullRanking = () => new URL(screen.getByRole<HTMLAnchorElement>('link', { name: en.dataBoardOpen }).href)
  expect(fullRanking().searchParams.has('date')).toBe(false)
  expect(fullRanking().searchParams.get('board')).toBe(board.boardName)
  f.resources.set(overall, live({
    ...board, date: '2026-11-28', rows: [
      { id: 'one' as MuseDataBoardWorkId, position: 1, title: 'Night Lamp' },
      { id: 'two' as MuseDataBoardWorkId, position: null, title: null },
    ],
  }))
  f.redraw()
  expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual(['1Night Lamp', '—' + en.dataBoardUntitled])
  expect(fullRanking().searchParams.get('date')).toBe('2026-11-28')
})

it('opens the requested comic board first and updates both the preview and link after switching', () => {
  const f = fixture(['data-board:comic'], { feedbackUrl, dataBoardUrl: 'https://muse.example/console/data' })
  const choice = screen.getByRole<HTMLSelectElement>('combobox', { name: en.dataBoardSelect })
  expect(choice.value).toBe('comic')
  expect(f.read).toHaveBeenCalledWith(comic)
  f.resources.set(comic, live({ boardName: '漫剧热播榜', date: '2026-11-27', rows: [] }))
  f.resources.set(overall, live({ boardName: '综合热播榜', date: '2026-11-28', rows: [] }))
  f.redraw()
  const linkParams = () => new URL(screen.getByRole<HTMLAnchorElement>('link', { name: en.dataBoardOpen }).href).searchParams
  expect(linkParams().get('board')).toBe('漫剧热播榜')
  fireEvent.change(choice, { target: { value: 'unrecognized' } })
  expect(linkParams().get('board')).toBe('漫剧热播榜')
  fireEvent.change(choice, { target: { value: 'comprehensive' } })
  expect(linkParams().get('board')).toBe('综合热播榜')
  expect(linkParams().get('date')).toBe('2026-11-28')
})
