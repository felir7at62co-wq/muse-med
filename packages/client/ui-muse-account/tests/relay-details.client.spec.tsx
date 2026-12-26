// @vitest-environment jsdom
/** Relay-only account data retains global totals, unknown counts and opaque page cursors. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MuseAccountProfile, MuseAccountRelayDetails as RelayDetails, MuseAccountRelayUsage as RelayUsage } from '@deepseek-ai/dsh-muse-account/types'
import { MuseAccountDetails } from '../src/client/MuseAccountDetails.tsx'
import { MuseAccountSection, type MuseAccountInjected, type MuseAccountSectionProps } from '../src/client/MuseAccountSection.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { MuseAccountLocaleKey } from '../src/client/locales.ts'
import { ACCOUNT_DETAILS } from './account-details.fixture.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const RELAY: RelayDetails = {
  protocol: 'account-data-v1',
  account: { id: '0123456789abcdef' as RelayDetails['account']['id'], username: 'writer' },
  availability: { profile: 'unavailable', groups: 'unavailable', feishuOrganization: 'unavailable' },
}

const USAGE: RelayUsage = {
  version: 1, coverage: { transport: 'relay-only', direct: 'unobserved' }, from: '2026-10-19', to: '2026-11-17',
  summary: { requests: 101, completedRequests: 98, failedRequests: 3, pendingRequests: 0, unknownRequests: 0,
    reportedUsageRequests: 98, partialUsageRequests: 0, unreportedUsageRequests: 3,
    inputTokens: 1_200_000, outputTokens: 18_000, totalTokens: 1_218_000 },
  health: { state: 'ok' }, nextCursor: 'opaque-next-cursor',
  items: [
    { requestId: 'request-one' as RelayUsage['items'][number]['requestId'],
      startedAt: '2026-11-16T08:30:03.036Z', finishedAt: '2026-11-16T08:30:04.000Z',
      channel: 'desktop-relay', route: 'deepseek-official', state: 'completed', usageStatus: 'reported',
      requestedModel: 'requested-model', forwardedModel: 'forwarded-model', responseModel: 'deepseek-flash',
      usage: { prompt_tokens: 12034, completion_tokens: 3838, total_tokens: 15872,
        prompt_cache_hit_tokens: 384, completion_tokens_details: { reasoning_tokens: 1457 } },
      upstreamStatus: 200, clientStatus: 200, errorKind: null },
    { requestId: 'request-two' as RelayUsage['items'][number]['requestId'],
      startedAt: '2026-11-16T08:29:00.000Z', finishedAt: null,
      channel: 'cloud-relay', route: null, state: 'failed', usageStatus: 'unreported',
      requestedModel: null, forwardedModel: null, responseModel: null, usage: null,
      upstreamStatus: null, clientStatus: 502, errorKind: 'transport' },
  ],
}

const PROFILE: MuseAccountProfile = {
  version: 1,
  account: { ...ACCOUNT_DETAILS.account,
    feishuIdentities: ACCOUNT_DETAILS.account.feishuIdentities.map(({ organization: _organization, ...identity }) => identity) },
  groups: ACCOUNT_DETAILS.groups,
  organization: { status: 'available', updatedAt: '2026-11-17T01:00:00.000Z',
    departments: [{ id: 'dep-production' as MuseAccountProfile['organization']['departments'][number]['id'],
      name: '动画组', path: '星河工作室 / 制作部 / 动画组', pathIds: [] }] },
}

const HISTORY: NonNullable<RelayDetails['history']> = {
  from: '2026-10-01', to: '2026-11-17', timeZone: 'Asia/Shanghai',
  recordingSince: '2026-10-02T16:30:00.000Z', limited: false, health: { state: 'ok' },
  summary: { requests: 200, reported: 196, partial: 1, unknown: 3,
    inputTokens: 7_000_000, outputTokens: 80_000, totalTokens: 7_080_000,
    inputTokensReports: 197, outputTokensReports: 197, totalTokensReports: 196 },
}

function copy(dictionary: typeof en): MuseAccountSectionProps['t'] {
  return ((key: MuseAccountLocaleKey, parameters?: Record<string, unknown>) => Object.entries(parameters ?? {}).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), dictionary[key])) as MuseAccountSectionProps['t']
}

function mount(details: MuseAccountInjected['details'] = async () => ({ ok: true, value: RELAY }), dictionary = en,
  usage: MuseAccountInjected['usage'] = async () => ({ ok: true, value: USAGE }), usageTimeoutMs = 60_000) {
  const onInvalidSession = vi.fn()
  const page = render(<MuseAccountDetails details={details} detailsTimeoutMs={60_000} usage={usage} usageTimeoutMs={usageTimeoutMs}
    t={copy(dictionary)} onInvalidSession={onInvalidSession} />)
  return { ...page, onInvalidSession }
}

function expand(title: string): void {
  const summary = screen.getByText(title).closest('summary')!
  const section = summary.closest('details')!
  expect(section.open).toBe(false)
  fireEvent.click(summary)
  expect(section.open).toBe(true)
}

it('shows the actual relay summary and request fields with explicit unavailable group and department states', async () => {
  mount(undefined, zh)
  await screen.findByText('第 1–2 条，共 101 条')
  expand(zh.profileTitle)
  expand(zh.teamTitle)
  expand(zh.usageRequests)
  expect(screen.getByText(zh.departmentsNotProvided)).toBeDefined()
  expect(screen.queryByText(zh.noGroups)).toBeNull()
  expect(screen.queryByText(zh.feishuDepartmentsEmpty)).toBeNull()
  expect(screen.getByText(zh.relayUsageScope)).toBeDefined()
  expect(screen.getByText('统计区间：2026-10-19 至 2026-11-17（含首尾日期，UTC）')).toBeDefined()
  expect(screen.queryByRole('option', { name: zh.periodAll })).toBeNull()
  const period = screen.getByRole<HTMLSelectElement>('combobox')
  expect(period.value).toBe('30d')
  expect([...period.options].map(option => [option.value, option.text])).toEqual([
    ['today', zh.periodToday], ['7d', zh.periodWeek], ['30d', zh.periodMonth],
  ])
  expect(screen.queryByRole('table', { name: zh.usageByModel })).toBeNull()
  expect(screen.queryByRole('table', { name: zh.usageByDay })).toBeNull()
  const summary = document.querySelector('[data-muse-usage-summary]')!
  expect(summary.textContent).toContain('请求数101')
  expect(summary.textContent).toContain('总 Token121.8万')
  // The summary reads short in Chinese and keeps the exact count on hover.
  expect(within(summary as HTMLElement).getByText('121.8万').getAttribute('title')).toBe('1,218,000')
  expect(summary.textContent).toContain('未回报用量请求数3')
  expect(summary.textContent).not.toContain(zh.failedRequests)
  const breakdown = screen.getByText(zh.usageRequests).closest('details')!.querySelector('dl')!
  expect(breakdown.textContent).toContain('失败请求3')
  expect(screen.getByText(zh.accountScope)).toBeDefined()
  const rows = within(screen.getByRole('table', { name: zh.usageRequests })).getAllByRole('row')
  expect(rows[1]?.textContent).toContain('deepseek-flash已完成请求HTTP 200供应方已回报桌面中转')
  expect(rows[1]?.textContent).not.toContain('deepseek-official')
  expect(rows[1]?.textContent).toContain('2026-11-16 08:30:03.036')
  expect(rows[1]?.textContent).toContain('12,0343,83815,8723841,457')
  expect(within(rows[2]!).getAllByRole('cell').filter(cell => cell.textContent === zh.notReported)).toHaveLength(7)
  expect(screen.getByText('第 1–2 条，共 101 条')).toBeDefined()
  const snapshot = {
    availability: [zh.profileNotProvided, zh.departmentsNotProvided, zh.groupsNotProvided].map(text => screen.getByText(text).textContent),
    scope: screen.getByText(zh.relayUsageScope).textContent,
    period: screen.getByText('统计区间：2026-10-19 至 2026-11-17（含首尾日期，UTC）').textContent,
    summary: Array.from(summary.children).map(item => ({ label: item.querySelector('dt')?.textContent, value: item.querySelector('dd')?.textContent })),
    breakdown: Array.from(breakdown.children).map(item => ({ label: item.querySelector('dt')?.textContent, value: item.querySelector('dd')?.textContent })),
    rows: rows.map(row => Array.from(row.children).map(cell => cell.textContent)),
  }
  await expect(JSON.stringify(snapshot, null, 2) + '\n').toMatchFileSnapshot('./expected/relay-account-details.zh.json')
})

it('leads with the current range and discloses historical totals separately from overlapping requests', async () => {
  const value: RelayDetails = { ...RELAY, history: HISTORY }
  mount(async () => ({ ok: true, value }), zh)
  const history = await screen.findByRole('region', { name: zh.historyTitle })
  const details = screen.getByRole('region', { name: zh.relayDetailTitle })
  await within(details).findByText('第 1–2 条，共 101 条')
  expect(document.querySelector('[data-muse-account-details]')?.firstElementChild).toBe(details)
  expect(within(details).getByText('121.8万').closest('details')).toBeNull()
  expect(within(history).getByText('708万').closest('details')?.open).toBe(false)
  expand(zh.historyTitle)
  expand(zh.profileTitle)
  expand(zh.teamTitle)
  expand(zh.usageRequests)
  expect(within(history).getByText('708万')).toBeDefined()
  expect(history.textContent).toContain('196 / 200 次请求回报此项')
  expect(within(history).getByText('累计区间：2026-10-01 至 2026-11-17（含首尾日期，北京时间）')).toBeDefined()
  expect(within(history).getByText('历史记录起点：2026/10/3 00:30:00（北京时间）')).toBeDefined()
  expect(within(history).getByText(zh.historyOverlap)).toBeDefined()
  expect(details.querySelector('[data-muse-usage-summary]')?.textContent).toContain('总 Token121.8万')
  expect(within(history).queryByText(zh.historyLimited)).toBeNull()
  expect(within(history).queryByText(zh.historyDegraded)).toBeNull()
  const snapshot = {
    headings: screen.getAllByRole('heading').map(heading => heading.textContent),
    history: history.textContent,
    detailsOverlap: within(history).getByText(zh.historyOverlap).textContent,
    detailSummary: details.querySelector('[data-muse-usage-summary]')?.textContent,
  }
  await expect(JSON.stringify(snapshot, null, 2) + '\n').toMatchFileSnapshot('./expected/relay-account-history.zh.json')
})

it('removes loaded historical usage and profile data when a refresh finds an expired sign-in', async () => {
  const loaded: RelayDetails = { ...RELAY, history: HISTORY, profile: PROFILE,
    availability: { profile: 'available', groups: 'available', feishuOrganization: 'available' } }
  const details = vi.fn<MuseAccountInjected['details']>()
    .mockResolvedValueOnce({ ok: true, value: loaded })
  const usage = vi.fn<MuseAccountInjected['usage']>()
    .mockResolvedValueOnce({ ok: true, value: USAGE })
    .mockResolvedValueOnce({ ok: false, code: 'muse-account/invalid-credentials' })
  const injected: MuseAccountInjected = {
    gatewayRetryMs: 60_000,
    detailsTimeoutMs: 60_000,
    usageTimeoutMs: 60_000,
    usage,
    status: async () => ({ ok: true, value: { state: 'signed-in', username: 'writer', verified: true,
      admin: true, adminUrl: 'https://muse.test/admin' } }),
    details,
    login: async () => ({ ok: false, code: 'muse-account/gateway-unavailable' }),
    logout: async () => ({ ok: true, value: { state: 'signed-out' } }),
    startBrowserLogin: async () => ({ ok: false, code: 'muse-account/gateway-unavailable' }),
    checkBrowserLogin: async () => ({ ok: true, value: { state: 'pending' } }),
    cancelBrowserLogin: async () => ({ ok: true, value: { state: 'signed-out' } }),
  }
  const section = { ...injected, t: copy(zh) } as MuseAccountSectionProps
  const page = render(<MuseAccountSection {...section} />)
  await screen.findByText('编剧团队')
  await screen.findByText('第 1–2 条，共 101 条')
  expand(zh.teamTitle)
  expand(zh.historyTitle)
  expand(zh.accountActions)
  expect(screen.getByText('708万')).toBeDefined()
  expect(screen.getByRole('button', { name: zh.adminManagement })).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: zh.refreshUsage }))
  await screen.findByText(zh['error.invalidCredentials'])
  expect(screen.getByText(zh.verificationPending)).toBeDefined()
  expect(document.querySelector('[data-muse-account-details]')).toBeNull()
  expect(screen.queryByText('编剧团队')).toBeNull()
  expect(screen.queryByText('星河工作室 / 制作部 / 动画组')).toBeNull()
  expect(screen.queryByText('708万')).toBeNull()
  expect(screen.queryByRole('button', { name: zh.adminManagement })).toBeNull()
  expect(details).toHaveBeenCalledOnce()
  await expect(page.container.textContent + '\n').toMatchFileSnapshot('./expected/relay-account-expired.zh.txt')
})

it('keeps historical totals independent while changing the detail period, paging and refreshing', async () => {
  const range = { from: '2026-11-11', to: '2026-11-17' }
  const details = vi.fn<MuseAccountInjected['details']>(async () => ({ ok: true, value: { ...RELAY, history: HISTORY } }))
  const usage = vi.fn<MuseAccountInjected['usage']>(async request => ({ ok: true, value: request.period === '7d' ? { ...USAGE, ...range,
    summary: { ...USAGE.summary, requests: 3, completedRequests: 2, failedRequests: 1,
      reportedUsageRequests: 2, unreportedUsageRequests: 1, inputTokens: 4000, outputTokens: 20, totalTokens: 4020 },
    items: request.cursor === undefined ? USAGE.items : USAGE.items.slice(1),
    nextCursor: request.cursor === undefined ? 'seven-day-next' : null,
  } : USAGE }))
  mount(details, zh, usage)
  const history = await screen.findByRole('region', { name: zh.historyTitle })
  await screen.findByText('第 1–2 条，共 101 条')
  expand(zh.historyTitle)
  expand(zh.usageRequests)
  const historicalText = history.textContent
  const summary = document.querySelector('[data-muse-usage-summary]')!
  expect(summary.textContent).toContain('总 Token121.8万')
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '7d' } })
  await screen.findByText('统计区间：2026-11-11 至 2026-11-17（含首尾日期，UTC）')
  expect(summary.textContent).toContain('总 Token4020')
  expect(history.textContent).toBe(historicalText)
  expect(screen.getByText('累计区间：2026-10-01 至 2026-11-17（含首尾日期，北京时间）')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: zh.nextPage }))
  await screen.findByText('第 3–3 条，共 3 条')
  expect(usage).toHaveBeenLastCalledWith({ period: '7d', offset: 2, limit: 50, cursor: 'seven-day-next', range })
  expect(history.textContent).toBe(historicalText)
  expect(summary.textContent).toContain('总 Token4020')
  fireEvent.click(screen.getByRole('button', { name: zh.refreshUsage }))
  await screen.findByText('第 1–2 条，共 3 条')
  expect(usage).toHaveBeenLastCalledWith({ period: '7d', offset: 0, limit: 50 })
  expect(history.textContent).toBe(historicalText)
  expect(summary.textContent).toContain('总 Token4020')
  expect(screen.getByText(zh.historyOverlap)).toBeDefined()
  expect(within(history).getByText('708万').closest('details')?.open).toBe(true)
  expect(details).toHaveBeenCalledOnce()
})

it('reports incomplete historical reads and missing counts without hiding current detail records', async () => {
  const value: RelayDetails = { ...RELAY, history: { ...HISTORY, recordingSince: null, limited: true,
    health: { state: 'degraded' }, summary: { ...HISTORY.summary, reported: 0, partial: 0, unknown: 200,
      inputTokens: null, outputTokens: null, totalTokens: null,
      inputTokensReports: 0, outputTokensReports: 0, totalTokensReports: 0 } } }
  mount(async () => ({ ok: true, value }))
  const history = await screen.findByRole('region', { name: en.historyTitle })
  expect(within(history).getAllByText(en.notReported)).toHaveLength(3)
  expect(within(history).getByText(en.historyLimited)).toBeDefined()
  expect(within(history).getByText(en.historyDegraded)).toBeDefined()
  expect(within(history).getByText('Historical recording started: Not reported (Beijing time)')).toBeDefined()
  expect(await screen.findByText('deepseek-flash')).toBeDefined()
  expect(screen.queryByText(en.usageDegraded)).toBeNull()
})

it('identifies a new account without historical requests only after a complete read', async () => {
  const history = { ...HISTORY, summary: { requests: 0, reported: 0, partial: 0, unknown: 0,
    inputTokens: null, outputTokens: null, totalTokens: null,
    inputTokensReports: 0, outputTokensReports: 0, totalTokensReports: 0 } }
  const value: RelayDetails = { ...RELAY, history }
  const empty: RelayUsage = { ...USAGE, items: [], nextCursor: null,
    summary: { requests: 0, completedRequests: 0, failedRequests: 0, pendingRequests: 0, unknownRequests: 0,
      reportedUsageRequests: 0, partialUsageRequests: 0, unreportedUsageRequests: 0,
      inputTokens: null, outputTokens: null, totalTokens: null } }
  const page = mount(async () => ({ ok: true, value }), zh, async () => ({ ok: true, value: empty }))
  const historical = await screen.findByRole('region', { name: zh.historyTitle })
  expect(within(historical).getByText(zh.historyEmpty)).toBeDefined()
  expect(within(historical).getAllByText(zh.notReported)).toHaveLength(3)
  expect(historical.textContent).toContain('0 / 0 次请求回报此项')
  expect(within(historical).queryByText(zh.historyLimited)).toBeNull()
  await expect(historical.textContent + '\n').toMatchFileSnapshot('./expected/relay-account-history-empty.zh.txt')
  page.unmount()
  mount(async () => ({ ok: true, value: { ...value, history: { ...history, limited: true } } }), zh,
    async () => ({ ok: true, value: empty }))
  const limited = await screen.findByRole('region', { name: zh.historyTitle })
  expect(within(limited).getByText(zh.historyLimited)).toBeDefined()
  expect(within(limited).queryByText(zh.historyEmpty)).toBeNull()
  expect(within(limited).getAllByText(zh.notReported)).toHaveLength(3)
})

it('keeps historical supplier zeroes distinct from missing usage', async () => {
  const value: RelayDetails = { ...RELAY, history: { ...HISTORY,
    summary: { requests: 1, reported: 1, partial: 0, unknown: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0,
      inputTokensReports: 1, outputTokensReports: 1, totalTokensReports: 1 } } }
  mount(async () => ({ ok: true, value }))
  const history = await screen.findByRole('region', { name: en.historyTitle })
  expect(within(history).queryByText(en.notReported)).toBeNull()
  expect(history.querySelector('[data-muse-history-summary]')?.textContent).toContain('Total tokens01 / 1 requests reported this field')
})

it('shows personal profile and account-level Feishu paths independently of the relay usage coverage', async () => {
  const value: RelayDetails = { ...RELAY, profile: PROFILE,
    availability: { profile: 'available', groups: 'available', feishuOrganization: 'available' } }
  mount(async () => ({ ok: true, value }), zh)
  await screen.findByText('星河工作室 / 制作部 / 动画组')
  await screen.findByText('第 1–2 条，共 101 条')
  expand(zh.profileTitle)
  expand(zh.teamTitle)
  const profile = screen.getByRole('region', { name: zh.profileTitle })
  const team = screen.getByRole('region', { name: zh.teamTitle })
  expect(within(profile).getByText('writer')).toBeDefined()
  expect(within(team).getByText('林编剧')).toBeDefined()
  expect(screen.getByText('编剧团队')).toBeDefined()
  expect(screen.queryByText(zh.feishuDepartmentsRelogin)).toBeNull()
  expect(screen.queryByText(zh.profileNotProvided)).toBeNull()
  expect(screen.queryByText(zh.groupsNotProvided)).toBeNull()
  expect(screen.queryByText(zh.departmentsNotProvided)).toBeNull()
  expect(screen.getByText(zh.relayUsageScope)).toBeDefined()
  expect(document.querySelector('[data-muse-usage-summary]')?.textContent).toContain('总 Token121.8万')
  const groups = screen.getByRole('region', { name: zh.groupsTitle })
  const snapshot = {
    profile: Array.from(profile.querySelectorAll('dl > div')).map(item => ({
      label: item.querySelector('dt')?.textContent, value: item.querySelector('dd')?.textContent,
    })),
    identity: within(team).getByText('林编剧').parentElement?.textContent,
    departmentPaths: within(team).getByRole('list', { name: zh.feishuDepartments }).textContent,
    synchronized: within(team).getByText('部门同步时间：2026/11/17 09:00:00').textContent,
    groups: within(groups).getByRole('list').textContent,
    usageScope: screen.getByText(zh.relayUsageScope).textContent,
  }
  await expect(JSON.stringify(snapshot, null, 2) + '\n').toMatchFileSnapshot('./expected/relay-account-profile.zh.json')
})

it('shows verified department paths while detailed profile and Muse groups remain unavailable', async () => {
  const value: RelayDetails = { ...RELAY, organization: PROFILE.organization,
    availability: { ...RELAY.availability, feishuOrganization: 'available' } }
  mount(async () => ({ ok: true, value }), zh)
  const path = await screen.findByText('星河工作室 / 制作部 / 动画组')
  expect(screen.getByText(zh.profileNotProvided)).toBeDefined()
  expect(screen.getByText(zh.groupsNotProvided)).toBeDefined()
  expect(screen.queryByText(zh.departmentsNotProvided)).toBeNull()
  expect(screen.queryByText(zh.noGroups)).toBeNull()
  expect(screen.queryByText(zh.feishuDepartmentsRelogin)).toBeNull()
  expect(await screen.findByText('deepseek-flash')).toBeDefined()
  const snapshot = {
    profile: screen.getByText(zh.profileNotProvided).textContent,
    groups: screen.getByText(zh.groupsNotProvided).textContent,
    departmentPath: path.textContent,
    synchronized: screen.getByText('部门同步时间：2026/11/17 09:00:00').textContent,
    usageScope: screen.getByText(zh.relayUsageScope).textContent,
  }
  await expect(JSON.stringify(snapshot, null, 2) + '\n').toMatchFileSnapshot('./expected/relay-account-organization.zh.json')
})

it.each(['available', 'unavailable'] as const)('keeps Muse group availability independent from %s directory membership', async (status) => {
  const value: RelayDetails = { ...RELAY, organization: { status, updatedAt: null, departments: [] },
    availability: { ...RELAY.availability, feishuOrganization: status } }
  mount(async () => ({ ok: true, value }))
  await screen.findByText(status === 'available' ? en.feishuDepartmentsEmpty : en.feishuDepartmentsPending)
  expect(screen.getByText(en.groupsNotProvided)).toBeDefined()
  expect(screen.queryByText(en.noGroups)).toBeNull()
  expect(screen.queryByText(en.departmentsNotProvided)).toBeNull()
  expect(screen.queryByText(status === 'available' ? en.feishuDepartmentsPending : en.feishuDepartmentsEmpty)).toBeNull()
})

it('shows confirmed empty memberships without replacing real usage records', async () => {
  const value: RelayDetails = { ...RELAY,
    profile: { ...PROFILE, groups: [], organization: { ...PROFILE.organization, departments: [] } },
    availability: { profile: 'available', groups: 'available', feishuOrganization: 'available' } }
  mount(async () => ({ ok: true, value }))
  await screen.findByText(en.noGroups)
  expect(screen.getByText(en.feishuDepartmentsEmpty)).toBeDefined()
  expect(screen.queryByText(en.groupsNotProvided)).toBeNull()
  expect(await screen.findByText('deepseek-flash')).toBeDefined()
})

it('keeps unavailable directory sync distinct from an empty department membership', async () => {
  const value: RelayDetails = { ...RELAY,
    profile: { ...PROFILE, organization: { status: 'unavailable', updatedAt: null, departments: [] } },
    availability: { profile: 'available', groups: 'available', feishuOrganization: 'unavailable' } }
  mount(async () => ({ ok: true, value }))
  await screen.findByText(en.feishuDepartmentsPending)
  expect(screen.queryByText(en.feishuDepartmentsEmpty)).toBeNull()
  expect(screen.queryByText(en.feishuDepartmentsRelogin)).toBeNull()
  expect(screen.queryByText('Departments synced: Not reported')).toBeNull()
  expect(screen.getByText('编剧团队')).toBeDefined()
  expect(await screen.findByText('deepseek-flash')).toBeDefined()
})

it('uses an account-level department name when its formatted path is missing', async () => {
  const department = PROFILE.organization.departments[0]!
  const value: RelayDetails = { ...RELAY,
    profile: { ...PROFILE, organization: { ...PROFILE.organization, departments: [{ ...department, path: '' }] } },
    availability: { profile: 'available', groups: 'available', feishuOrganization: 'available' } }
  mount(async () => ({ ok: true, value }))
  await screen.findByText('动画组')
  expect(screen.queryByText('星河工作室 / 制作部 / 动画组')).toBeNull()
  expect(await screen.findByText('deepseek-flash')).toBeDefined()
})

function pagedUsage() {
  return vi.fn<MuseAccountInjected['usage']>(async request => ({ ok: true, value: { ...USAGE,
    items: request.cursor ? USAGE.items.slice(1) : USAGE.items, nextCursor: request.cursor ? null : 'opaque-next-cursor' } }))
}

it('uses server cursors for forward and backward pages without changing global totals', async () => {
  const details = vi.fn<MuseAccountInjected['details']>(async () => ({ ok: true, value: RELAY }))
  const usage = pagedUsage()
  mount(details, en, usage)
  await screen.findByText('1–2 of 101')
  expand(en.usageRequests)
  expect(usage).toHaveBeenLastCalledWith({ period: '30d', offset: 0, limit: 50 })
  fireEvent.click(screen.getByRole('button', { name: en.nextPage }))
  await screen.findByText('3–3 of 101')
  expect(usage).toHaveBeenLastCalledWith({ period: '30d', offset: 2, limit: 50, cursor: 'opaque-next-cursor',
    range: { from: '2026-10-19', to: '2026-11-17' } })
  expect(document.querySelector('[data-muse-usage-summary]')?.textContent).toContain('Total tokens1.2M')
  expect(screen.getByRole('button', { name: en.nextPage }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: en.previousPage }))
  await screen.findByText('1–2 of 101')
  expect(screen.getByText(en.usageRequests).closest('details')?.open).toBe(true)
  expect(usage).toHaveBeenLastCalledWith({ period: '30d', offset: 0, limit: 50,
    range: { from: '2026-10-19', to: '2026-11-17' } })
  fireEvent.click(screen.getByRole('button', { name: en.nextPage }))
  await screen.findByText('3–3 of 101')
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '7d' } })
  await waitFor(() => { expect(usage).toHaveBeenLastCalledWith({ period: '7d', offset: 0, limit: 50 }) })
  expect(screen.getByRole('button', { name: en.previousPage }).hasAttribute('disabled')).toBe(true)
  expect(details).toHaveBeenCalledOnce()
})

it('refreshes the current period from its first page instead of reusing an earlier UTC range or cursor', async () => {
  const usage = pagedUsage()
  mount(undefined, en, usage)
  await screen.findByText('1–2 of 101')
  expand(en.usageRequests)
  fireEvent.click(screen.getByRole('button', { name: en.nextPage }))
  await screen.findByText('3–3 of 101')
  fireEvent.click(screen.getByRole('button', { name: en.refreshUsage }))
  await screen.findByText('1–2 of 101')
  expect(screen.getByText(en.usageRequests).closest('details')?.open).toBe(true)
  expect(usage).toHaveBeenLastCalledWith({ period: '30d', offset: 0, limit: 50 })
  expect(screen.getByRole('button', { name: en.previousPage }).hasAttribute('disabled')).toBe(true)
})

it('names both periods until a successful retry replaces the range and reports no requests', async () => {
  const today = Promise.withResolvers<Awaited<ReturnType<MuseAccountInjected['usage']>>>()
  const empty: RelayUsage = { ...USAGE, from: '2026-11-18', to: '2026-11-18', nextCursor: null, items: [],
    summary: { requests: 0, completedRequests: 0, failedRequests: 0, pendingRequests: 0, unknownRequests: 0,
      reportedUsageRequests: 0, partialUsageRequests: 0, unreportedUsageRequests: 0,
      inputTokens: null, outputTokens: null, totalTokens: null } }
  const usage = vi.fn<MuseAccountInjected['usage']>()
    .mockResolvedValueOnce({ ok: true, value: USAGE })
    .mockReturnValueOnce(today.promise)
    .mockResolvedValueOnce({ ok: true, value: empty })
  mount(undefined, zh, usage)
  await screen.findByText('121.8万')
  const period = screen.getByRole<HTMLSelectElement>('combobox', { name: zh.usagePeriod })
  fireEvent.change(period, { target: { value: 'today' } })
  expect(period.disabled).toBe(true)
  expect(screen.getByRole('status').textContent).toContain('正在更新今日用量')
  expect(screen.getByRole('status').closest('[aria-busy=true]')).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('仍显示近 30 天的数据')
  expect(screen.getByText('121.8万')).toBeDefined()
  await act(async () => { today.reject(new Error('private gateway message')) })
  expect(period.disabled).toBe(false)
  expect(period.value).toBe('today')
  expect(screen.getByRole('status').textContent).toContain('今日用量未更新')
  expect(screen.getByRole('status').textContent).toContain('仍显示近 30 天的数据')
  expect(screen.getByText(/2026-10-19.*2026-11-17.*UTC/u)).toBeDefined()
  expect(document.body.textContent).not.toContain('private gateway message')
  fireEvent.click(screen.getByRole('button', { name: zh.refreshUsage }))
  const noRequests = await screen.findByText(zh.noUsage)
  expect(noRequests.closest('details')).toBeNull()
  expect(document.querySelector('[data-muse-usage-summary]')).toBeNull()
  expect(screen.getByText(/2026-11-18.*2026-11-18.*UTC/u)).toBeDefined()
  expect(screen.queryByText('121.8万')).toBeNull()
  expect(screen.queryByRole('status')).toBeNull()
  expect(usage).toHaveBeenLastCalledWith({ period: 'today', offset: 0, limit: 50 })
})

it('retains the previous UTC date over midnight and discards a timed-out same-period reply after refresh', async () => {
  const old = Promise.withResolvers<Awaited<ReturnType<MuseAccountInjected['usage']>>>()
  const usage = vi.fn<MuseAccountInjected['usage']>()
    .mockResolvedValueOnce({ ok: true, value: USAGE })
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ ok: true, value: { ...USAGE, from: '2026-10-20', to: '2026-11-18',
      summary: { ...USAGE.summary, totalTokens: 2_500_000 } } })
  mount(undefined, zh, usage, 5_000)
  await screen.findByText('121.8万')
  const refresh = screen.getByRole('button', { name: zh.refreshUsage })
  vi.useFakeTimers()
  try {
    fireEvent.click(refresh)
    expect(screen.getByRole('status').textContent).toContain(zh.usagePrevious)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByRole('status').textContent).toBe(zh.detailsUnavailable)
    expect(screen.getByText(/2026-10-19.*2026-11-17.*UTC/u)).toBeDefined()
    await act(async () => { fireEvent.click(refresh) })
    await act(async () => { old.resolve({ ok: true, value: USAGE }) })
    expect(screen.getByText(/2026-10-20.*2026-11-18.*UTC/u)).toBeDefined()
    expect(screen.getByText('250万')).toBeDefined()
    expect(screen.queryByText('121.8万')).toBeNull()
    expect(usage).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('keeps the displayed page and totals after a failed next page, then retries its same cursor', async () => {
  const usage = vi.fn<MuseAccountInjected['usage']>()
    .mockResolvedValueOnce({ ok: true, value: USAGE })
    .mockResolvedValueOnce({ ok: false, code: 'muse-account/gateway-unavailable' })
    .mockResolvedValueOnce({ ok: true, value: { ...USAGE, items: [], nextCursor: null } })
  mount(undefined, en, usage)
  await screen.findByText('1–2 of 101')
  expand(en.usageRequests)
  fireEvent.click(screen.getByRole('button', { name: en.nextPage }))
  await screen.findByText(en.detailsUnavailable)
  expect(screen.getByText('1–2 of 101')).toBeDefined()
  expect(screen.getByText('deepseek-flash')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: en.nextPage }))
  await screen.findByText(en.usageEmptyPage)
  expect(screen.queryByText(en.noUsage)).toBeNull()
  expect(usage.mock.calls[1]).toEqual(usage.mock.calls[2])
})

it('does not claim zero activity when an incomplete relay ledger has no records', async () => {
  const value: RelayUsage = { ...USAGE, health: { state: 'degraded' }, items: [], nextCursor: null,
    summary: { requests: 0, completedRequests: 0, failedRequests: 0, pendingRequests: 0, unknownRequests: 0,
      reportedUsageRequests: 0, partialUsageRequests: 0, unreportedUsageRequests: 0,
      inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
  mount(undefined, en, async () => ({ ok: true, value }))
  await screen.findByText(en.usageDegraded)
  expect(screen.queryByText(en.noUsage)).toBeNull()
  expect(document.querySelector('[data-muse-usage-summary]')).toBeNull()
})

it('keeps missing summary counts unknown and displays degraded usage separately from missing profiles', async () => {
  const value: RelayUsage = { ...USAGE,
    summary: { ...USAGE.summary, inputTokens: null, outputTokens: null, totalTokens: null },
    health: { state: 'degraded' }, items: [], nextCursor: null }
  mount(undefined, en, async () => ({ ok: true, value }))
  await screen.findByText(en.usageDegraded)
  const summary = document.querySelector('[data-muse-usage-summary]')!
  expect(within(summary as HTMLElement).getAllByText(en.notReported)).toHaveLength(3)
  expect(screen.getByText(en.groupsNotProvided)).toBeDefined()
  expect(screen.queryByText(en.noGroups)).toBeNull()
})

it('preserves supplier zeroes and missing totals while showing alternative model and token fields', async () => {
  const first = USAGE.items[0]!
  const second = USAGE.items[1]!
  const value: RelayUsage = { ...USAGE, nextCursor: null, items: [
    { ...first, responseModel: null, forwardedModel: 'resolved-model', state: 'pending', usageStatus: 'partial',
      upstreamStatus: null, clientStatus: null, usage: { input_tokens: 0, prompt_tokens: 999, output_tokens: 5,
        completion_tokens: 777, input_tokens_details: { cached_tokens: 0 }, prompt_tokens_details: { cached_tokens: 19 },
        reasoning_tokens: 0, completion_tokens_details: { reasoning_tokens: 7 } } },
    { ...second, requestedModel: 'requested-model', state: 'unknown', errorKind: null,
      usage: { prompt_tokens: 10, completion_tokens: 11, prompt_tokens_details: { cached_tokens: 3 },
        output_tokens_details: { reasoning_tokens: 4 } } },
  ] }
  mount(undefined, en, async () => ({ ok: true, value }))
  await screen.findByText(en.usageRequests)
  expand(en.usageRequests)
  const table = await screen.findByRole('table', { name: en.usageRequests })
  const rows = within(table).getAllByRole('row')
  const cells = within(rows[1]!).getAllByRole('cell').map(cell => cell.textContent)
  expect(cells.slice(2, 7)).toEqual(['resolved-model', en.pendingRequests, en.partialUsage, en.sourceDesktopRelay, '0'])
  expect(cells.slice(7)).toEqual(['5', en.notReported, '0', '0'])
  expect(within(rows[2]!).getAllByRole('cell').map(cell => cell.textContent).slice(6))
    .toEqual(['10', '11', en.notReported, '3', '4'])
  expect(screen.getByText('requested-model')).toBeDefined()
  expect(within(rows[2]!).getAllByRole('cell')[3]?.textContent).toContain(en.unknownRequests)
})

it('discards a pending relay page after unmount', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<MuseAccountInjected['details']>>>()
  const details = vi.fn<MuseAccountInjected['details']>(() => pending.promise)
  const page = mount(details)
  await waitFor(() => { expect(details).toHaveBeenCalledOnce() })
  page.unmount()
  await act(async () => { pending.resolve({ ok: true, value: RELAY }) })
  expect(screen.queryByText(en.groupsNotProvided)).toBeNull()
})

it('shows the profile at once and offers a retry in the usage card when a usage read outlasts its wait', async () => {
  const usage = vi.fn<MuseAccountInjected['usage']>()
    .mockReturnValueOnce(new Promise(() => undefined))
    .mockResolvedValueOnce({ ok: true, value: USAGE })
  mount(undefined, zh, usage, 5)
  expect(await screen.findByText(zh.groupsNotProvided)).toBeDefined()
  const card = screen.getByRole('region', { name: zh.usageTitle })
  expect(card.getAttribute('aria-busy')).toBe('true')
  fireEvent.click(await within(card).findByRole('button', { name: zh.usageRetry }))
  await within(card).findByText('第 1–2 条，共 101 条')
  expect(usage).toHaveBeenCalledTimes(2)
  expect(usage).toHaveBeenLastCalledWith({ period: '30d', offset: 0, limit: 50 })
})

it('offers the usage retry after a refused usage read and ends the session on an expired sign-in', async () => {
  const usage = vi.fn<MuseAccountInjected['usage']>()
    .mockResolvedValueOnce({ ok: false, code: 'muse-account/gateway-unavailable' })
    .mockResolvedValueOnce({ ok: false, code: 'muse-account/invalid-credentials' })
  const { onInvalidSession } = mount(undefined, en, usage)
  fireEvent.click(await screen.findByRole('button', { name: en.usageRetry }))
  await waitFor(() => { expect(onInvalidSession).toHaveBeenCalledOnce() })
  expect(screen.getByText(en.groupsNotProvided)).toBeDefined()
})
