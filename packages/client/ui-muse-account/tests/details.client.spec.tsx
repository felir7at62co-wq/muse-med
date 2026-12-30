// @vitest-environment jsdom
/** Verified account details retain query recovery and discard superseded private responses. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { createAccountCredit } from '../src/client/account-credit.ts'
import { MuseAccountSection, type MuseAccountInjected, type MuseAccountSectionProps } from '../src/client/MuseAccountSection.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { MuseAccountLocaleKey } from '../src/client/locales.ts'
import { ACCOUNT_DETAILS } from './account-details.fixture.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const signedIn = { state: 'signed-in', username: 'writer', verified: true } as const
function props(overrides: Partial<MuseAccountInjected> = {}, copy: typeof en = en): MuseAccountSectionProps {
  return {
    t: (key: MuseAccountLocaleKey, parameters?: Record<string, unknown>) =>
      Object.entries(parameters ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), copy[key]),
    gatewayRetryMs: 60_000,
    detailsTimeoutMs: 60_000,
    usageTimeoutMs: 60_000,
    status: async () => ({ ok: true, value: signedIn }),
    details: async () => ({ ok: true, value: ACCOUNT_DETAILS }),
    usage: async () => ({ ok: false, code: 'muse-account/gateway-unavailable' }),
    login: async () => ({ ok: true, value: { outcome: 'signed-in', status: signedIn } }),
    logout: async () => ({ ok: true, value: { state: 'signed-out' } }),
    startBrowserLogin: async () => ({ ok: false, code: 'muse-account/gateway-unavailable' }),
    checkBrowserLogin: async () => ({ ok: true, value: { state: 'pending' } }),
    cancelBrowserLogin: async () => ({ ok: true, value: { state: 'signed-out' } }),
    ...overrides,
  } as MuseAccountSectionProps
}

it('keeps verified credit visible while personal details are unavailable, then hides it when verification ends', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<MuseAccountInjected['details']>>>()
  const status = vi.fn<MuseAccountInjected['status']>()
    .mockResolvedValueOnce({ ok: true, value: { ...signedIn, workspaceLabel: 'Studio' } })
    .mockResolvedValueOnce({ ok: true, value: { ...signedIn, verified: false } })
  render(<MuseAccountSection {...props({ status, details: () => pending.promise }, zh)} creditSnapshot={{
    visible: true, verifiedFor: JSON.stringify([undefined, 'writer']),
    credit: { state: 'funded', leftFen: 68325, totalFen: 100000, mode: 'enforce' },
  }} />)
  await screen.findByText(zh.creditBalance)
  expect(screen.getByText('¥683.25')).toBeDefined()
  expect(screen.getByText(zh.workspaceNamed.replace('{workspace}', 'Studio'))).toBeDefined()
  expect(screen.queryByText(zh.usageTitle)).toBeNull()
  await act(async () => { pending.resolve({ ok: false, code: 'muse-account/gateway-unavailable' }) })
  await screen.findByRole('button', { name: zh.detailsRetry })
  expect(screen.getByText('¥683.25')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: zh.verify }))
  await screen.findByText(zh.verificationPending)
  expect(screen.queryByText(zh.creditBalance)).toBeNull()
  expect(screen.queryByText('¥683.25')).toBeNull()
})

it('shows the selected period first and expands Feishu, groups and requests without reading again', async () => {
  const details = vi.fn<MuseAccountInjected['details']>().mockResolvedValue({ ok: true, value: ACCOUNT_DETAILS })
  render(<MuseAccountSection {...props({ details }, zh)} />)
  const period = await screen.findByRole<HTMLSelectElement>('combobox')
  expect(period.value).toBe('30d')
  expect([...period.options].map(option => [option.value, option.text])).toEqual([
    ['today', zh.periodToday], ['7d', zh.periodWeek], ['30d', zh.periodMonth], ['all', zh.periodAll],
  ])
  expect(screen.getByText(zh.creditUnknown)).toBeDefined()
  expect(screen.queryByText('¥0.00')).toBeNull()
  expect(document.querySelector('[data-muse-usage-summary]')?.closest('details')).toBeNull()
  for (const title of [zh.teamTitle, zh.usageRequests]) {
    const disclosure = screen.getByText(title).closest('details')!
    expect(disclosure.open).toBe(false)
    fireEvent.click(disclosure.querySelector('summary')!)
    expect(disclosure.open).toBe(true)
  }
  expect(screen.getByText('编剧团队')).toBeDefined()
  expect(screen.queryByText(zh.description)).toBeNull()
  expect(screen.getByText(zh.verified)).toBeDefined()
  expect(screen.getByText('负责短剧剧本创作')).toBeDefined()
  expect(screen.getByText('星河工作室 / 内容部 / 编剧组')).toBeDefined()
  expect(screen.getByText('组织标识：tenant-studio')).toBeDefined()
  const summary = document.querySelector('[data-muse-usage-summary]')!
  expect(summary.textContent).toContain('输入 Token1200')
  expect(summary.textContent).toContain('总 Token1500')
  expect(summary.textContent).not.toContain(zh.cachedInputTokens)
  const breakdown = screen.getByText(zh.usageRequests).closest('details')!.querySelector('dl')!
  expect(breakdown.textContent).toContain('缓存命中 Token400')
  expect(breakdown.textContent).toContain('推理 Token80')
  expect(screen.getByText(zh.accountScope)).toBeDefined()
  expect(summary.textContent).toContain('已报告用量请求数1')
  const rows = within(screen.getByRole('table', { name: '请求明细' })).getAllByRole('row')
  expect(rows).toHaveLength(3)
  expect(rows[1]?.textContent).toContain('HTTP 200网关记录')
  expect(rows[2]?.textContent).toContain('桌面上报')
  expect(within(rows[2]!).getAllByRole('cell').filter(cell => cell.textContent === '未报告')).toHaveLength(6)
  expect(screen.getByText(zh.usageMissing)).toBeDefined()
  expect(details).toHaveBeenCalledOnce()
})

it('places usage immediately after the balance and separates sign-out from account management', async () => {
  const details = vi.fn<MuseAccountInjected['details']>().mockResolvedValue({ ok: true, value: ACCOUNT_DETAILS })
  const computers = vi.fn<NonNullable<MuseAccountInjected['computers']>>()
  render(<MuseAccountSection {...props({ computers, details }, zh)} />)
  const usage = await screen.findByRole('region', { name: zh.usageTitle })
  expect(screen.getByRole('heading', { level: 3, name: zh.space })).toBeDefined()
  const identity = document.querySelector<HTMLElement>('[data-muse-account-summary]')!
  expect(within(identity).getByText('writer')).toBeDefined()
  expect(identity.textContent).not.toContain('当前账号')
  expect(identity.nextElementSibling?.firstElementChild?.contains(usage)).toBe(true)
  const manage = screen.getByText(zh.accountActions).closest('details')!
  expect(manage.open).toBe(false)
  expect(manage.previousElementSibling?.contains(usage)).toBe(true)
  fireEvent.click(manage.querySelector('summary')!)
  expect(manage.open).toBe(true)
  const verify = within(manage).getByRole('button', { name: zh.verify })
  const exit = within(manage).getByRole('button', { name: zh.signOut })
  expect(within(manage).getAllByRole('button').at(-1)).toBe(exit)
  expect(verify.parentElement?.contains(exit)).toBe(false)
  expect(computers).not.toHaveBeenCalled()
  expect(details).toHaveBeenCalledOnce()
})

it('allows a fresh verified profile on hosts without a personal ledger after sign-out', async () => {
  const ctx = new Context()
  ctx.provide('remote', { museAccount: {} })
  try {
    const { observe, source } = createAccountCredit(ctx)
    observe({ state: 'signed-out' })
    observe(signedIn)
    render(<MuseAccountSection {...props({})} creditSnapshot={source.getSnapshot()} />)
    await screen.findByText('编剧团队')
    expect(screen.getByText(en.creditUnknown)).toBeDefined()
    expect(screen.queryByText(en.accountChanged)).toBeNull()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('withdraws the full private page when Desktop revokes a login, even if the next username is identical', async () => {
  const verified = { ...signedIn, admin: true, adminUrl: 'https://muse.test/admin' }
  const pending = Promise.withResolvers<Awaited<ReturnType<MuseAccountInjected['details']>>>()
  const replacement = { ...ACCOUNT_DETAILS, groups: [] }
  const details = vi.fn<MuseAccountInjected['details']>()
    .mockResolvedValueOnce({ ok: true, value: ACCOUNT_DETAILS })
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ ok: true, value: replacement })
  const status = vi.fn<MuseAccountInjected['status']>().mockResolvedValue({ ok: true, value: verified })
  const injected = props({ status, details }, zh)
  const snapshot = { visible: true, verifiedFor: JSON.stringify([undefined, 'writer']),
    credit: { state: 'funded', leftFen: 4650, totalFen: 5000, mode: 'enforce' } } as const
  const page = render(<MuseAccountSection {...injected} creditSnapshot={snapshot} />)
  await screen.findByText('编剧团队')
  fireEvent.click(screen.getByRole('button', { name: zh.refreshUsage }))
  page.rerender(<MuseAccountSection {...injected} creditSnapshot={{ visible: true, credit: { state: 'pending' } }} />)
  expect(screen.getByRole('status').textContent).toBe(zh.accountChanged)
  expect(page.container.textContent).not.toMatch(/writer|¥46.50|编剧团队|用户管理|1500|退出登录/u)
  expect(status).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: zh.verify }))
  page.rerender(<MuseAccountSection {...injected} creditSnapshot={snapshot} />)
  await screen.findByText(zh.noGroups)
  await act(async () => { pending.resolve({ ok: true, value: ACCOUNT_DETAILS }) })
  expect(screen.queryByText('编剧团队')).toBeNull()
  expect(status).toHaveBeenCalledTimes(2)
})

it.each([
  [undefined, 'Sign in with Feishu again to sync your departments.'],
  [{ status: 'permission-required', syncedAt: ACCOUNT_DETAILS.usage.updatedAt, departments: [] }, en.feishuDepartmentsPermission],
  [{ status: 'unavailable', syncedAt: ACCOUNT_DETAILS.usage.updatedAt, departments: [] }, en.feishuDepartmentsUnavailable],
  [{ status: 'available', syncedAt: ACCOUNT_DETAILS.usage.updatedAt, departments: [] }, en.feishuDepartmentsEmpty],
] as const)('explains the department synchronization state: %s', async (organization, expected) => {
  const identity = ACCOUNT_DETAILS.account.feishuIdentities[0]!
  const { organization: _prior, ...identityFields } = identity
  const account = { ...ACCOUNT_DETAILS.account,
    feishuIdentities: [{ ...identityFields, ...(organization === undefined ? {} : { organization }) }] }
  render(<MuseAccountSection {...props({ details: async () => ({ ok: true, value: { ...ACCOUNT_DETAILS, account } }) })} />)
  expect(await screen.findByText(expected)).toBeDefined()
})

it('leaves details unread until the saved account has been verified', async () => {
  const details = vi.fn<MuseAccountInjected['details']>()
  render(<MuseAccountSection {...props({ details, status: async () => ({ ok: true, value: { ...signedIn, verified: false } }) })} />)
  await screen.findByText(en.verificationPending)
  expect(details).not.toHaveBeenCalled()
  expect(document.querySelector('[data-muse-account-details]')).toBeNull()
})

it('retains the last successful details on refresh failure and retries without exposing error data', async () => {
  const details = vi.fn<MuseAccountInjected['details']>()
    .mockResolvedValueOnce({ ok: true, value: ACCOUNT_DETAILS })
    .mockRejectedValueOnce(new Error('private gateway cookie'))
    .mockResolvedValueOnce({ ok: true, value: { ...ACCOUNT_DETAILS, groups: [] } })
  render(<MuseAccountSection {...props({ details })} />)
  await screen.findByText('编剧团队')
  fireEvent.click(screen.getByRole('button', { name: en.refreshUsage }))
  await screen.findByText(en.detailsUnavailable)
  expect(screen.getByText('编剧团队')).toBeDefined()
  expect(screen.queryByText('private gateway cookie')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.refreshUsage }))
  await screen.findByText(en.noGroups)
  expect(details).toHaveBeenCalledTimes(3)
})

it.each([0, 1])('distinguishes no legacy usage reports from a measured zero with %i report(s)', async (reportedRequests) => {
  const summary = { requests: 2, reportedRequests, inputTokens: 0, outputTokens: 0,
    totalTokens: 0, cachedInputTokens: 0, reasoningTokens: 0 }
  const value = { ...ACCOUNT_DETAILS, usage: { ...ACCOUNT_DETAILS.usage, summary, recent: [], byModel: [],
    byDay: [{ date: '2026-11-17', ...summary }] } }
  render(<MuseAccountSection {...props({ details: async () => ({ ok: true, value }) })} />)
  await screen.findByText(en.usageEmptyPage)
  expect(screen.queryByText(en.noUsage)).toBeNull()
  const expected = reportedRequests === 0 ? en.notReported : '0'
  expect(document.querySelector('[data-muse-usage-summary] dd')?.textContent).toBe(expected)
  fireEvent.click(screen.getByText(en.usageRequests).closest('summary')!)
  const table = screen.getByRole('table', { name: en.usageByDay })
  expect(within(table).getAllByRole('cell').slice(-5).map(cell => cell.textContent)).toEqual(Array(5).fill(expected))
})

it('recovers an initial details failure and shows an empty account without inventing usage', async () => {
  const empty = { ...ACCOUNT_DETAILS,
    account: { ...ACCOUNT_DETAILS.account, feishuIdentities: [] }, groups: [],
    usage: { ...ACCOUNT_DETAILS.usage,
      summary: { requests: 0, reportedRequests: 0, inputTokens: 0, outputTokens: 0,
        totalTokens: 0, cachedInputTokens: 0, reasoningTokens: 0 },
      byModel: [], byDay: [], recent: [], pagination: { offset: 0, limit: 50, total: 0, hasMore: false } },
  }
  const details = vi.fn<MuseAccountInjected['details']>()
    .mockResolvedValueOnce({ ok: false, code: 'muse-account/gateway-unavailable' })
    .mockResolvedValueOnce({ ok: true, value: empty })
  render(<MuseAccountSection {...props({ details })} />)
  fireEvent.click(await screen.findByRole('button', { name: en.detailsRetry }))
  await screen.findByText(en.noFeishuIdentity)
  expect(screen.getByText(en.noGroups)).toBeDefined()
  expect(screen.getAllByText(en.noUsage)).toHaveLength(3)
  expect(screen.getAllByText(en.noUsage)[0]!.closest('details')).toBeNull()
  expect(document.querySelector('[data-muse-usage-summary]')).toBeNull()
  expect(screen.getByText('0–0 of 0')).toBeDefined()
  expect(screen.queryByRole('table')).toBeNull()
})

it('offers a retry when a details read outlasts its wait and discards the late answer', async () => {
  const late = Promise.withResolvers<Awaited<ReturnType<MuseAccountInjected['details']>>>()
  const details = vi.fn<MuseAccountInjected['details']>()
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ ok: true, value: ACCOUNT_DETAILS })
  render(<MuseAccountSection {...props({ details, detailsTimeoutMs: 5 }, zh)} />)
  const retry = await screen.findByRole('button', { name: zh.detailsRetry })
  expect(document.querySelector('[data-muse-account-details]')?.getAttribute('aria-busy')).toBe('false')
  await act(async () => { late.resolve({ ok: true, value: { ...ACCOUNT_DETAILS, groups: [] } }) })
  expect(screen.queryByText(zh.noGroups)).toBeNull()
  expect(screen.getByRole('button', { name: zh.detailsRetry })).toBe(retry)
  fireEvent.click(retry)
  expect(await screen.findByText('编剧团队')).toBeDefined()
  expect(details).toHaveBeenCalledTimes(2)
})

it('ends a slow page read like a failed one and keeps the displayed page', async () => {
  const details = vi.fn<MuseAccountInjected['details']>()
    .mockResolvedValueOnce({ ok: true, value: { ...ACCOUNT_DETAILS, usage: { ...ACCOUNT_DETAILS.usage,
      pagination: { offset: 0, limit: 50, total: 51, hasMore: true } } } })
    .mockReturnValueOnce(new Promise(() => undefined))
  render(<MuseAccountSection {...props({ details, detailsTimeoutMs: 5 })} />)
  await screen.findByText('编剧团队')
  fireEvent.click(screen.getByText(en.usageRequests).closest('summary')!)
  fireEvent.click(screen.getByRole('button', { name: en.nextPage }))
  await screen.findByText(en.detailsUnavailable)
  expect(screen.getByText('编剧团队')).toBeDefined()
  expect(screen.getByRole('button', { name: en.refreshUsage }).hasAttribute('disabled')).toBe(false)
})

it('shows department names when Feishu omits its formatted path and accepts groups without descriptions', async () => {
  const identity = ACCOUNT_DETAILS.account.feishuIdentities[0]!
  const department = identity.organization!.departments[0]!
  const value = { ...ACCOUNT_DETAILS,
    account: { ...ACCOUNT_DETAILS.account, feishuIdentities: [{ ...identity, tenantKey: null,
      organization: { status: 'available' as const, syncedAt: ACCOUNT_DETAILS.usage.updatedAt,
        departments: [{ ...department, path: '' }] } }] },
    groups: ACCOUNT_DETAILS.groups.map(group => ({ ...group, description: '' })),
  }
  render(<MuseAccountSection {...props({ details: async () => ({ ok: true, value }) })} />)
  await screen.findByText('编剧组')
  expect(screen.getByText('Organization ID: Not reported')).toBeDefined()
  expect(screen.queryByText('负责短剧剧本创作')).toBeNull()
})

it('requests the selected period and keeps the offset when refreshing the next page', async () => {
  const firstPage = { ...ACCOUNT_DETAILS, usage: { ...ACCOUNT_DETAILS.usage,
    pagination: { offset: 0, limit: 50, total: 51, hasMore: true } } }
  const details = vi.fn<MuseAccountInjected['details']>(async request => ({ ok: true, value: {
    ...firstPage, usage: { ...firstPage.usage,
      pagination: { offset: request.offset ?? 0, limit: 50, total: 51, hasMore: request.offset === 0 } },
  } }))
  render(<MuseAccountSection {...props({ details })} />)
  await screen.findByText('编剧团队')
  expect(details).toHaveBeenLastCalledWith({ period: '30d', offset: 0, limit: 50 })
  fireEvent.click(screen.getByText(en.usageRequests).closest('summary')!)
  fireEvent.click(screen.getByRole('button', { name: en.nextPage }))
  await waitFor(() => { expect(details).toHaveBeenLastCalledWith({ period: '30d', offset: 50, limit: 50 }) })
  await waitFor(() => { expect(screen.getByRole('button', { name: en.previousPage }).hasAttribute('disabled')).toBe(false) })
  fireEvent.click(screen.getByRole('button', { name: en.refreshUsage }))
  await waitFor(() => { expect(details).toHaveBeenCalledTimes(3) })
  expect(details).toHaveBeenLastCalledWith({ period: '30d', offset: 50, limit: 50 })
  await waitFor(() => { expect(screen.getByRole('button', { name: en.previousPage }).hasAttribute('disabled')).toBe(false) })
  fireEvent.click(screen.getByRole('button', { name: en.previousPage }))
  await waitFor(() => { expect(details).toHaveBeenLastCalledWith({ period: '30d', offset: 0, limit: 50 }) })
  await waitFor(() => { expect(screen.getByRole('combobox').hasAttribute('disabled')).toBe(false) })
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '7d' } })
  await waitFor(() => { expect(details).toHaveBeenLastCalledWith({ period: '7d', offset: 0, limit: 50 }) })
})

it.each(['next', 'previous'] as const)('pages the displayed period after a failed period change: %s', async (direction) => {
  const details = vi.fn<MuseAccountInjected['details']>(async request => request.period === '7d'
    ? { ok: false, code: 'muse-account/gateway-unavailable' }
    : { ok: true, value: { ...ACCOUNT_DETAILS, usage: { ...ACCOUNT_DETAILS.usage,
      pagination: { offset: request.offset ?? 0, limit: 50, total: 52, hasMore: request.offset === 0 },
    } } })
  render(<MuseAccountSection {...props({ details })} />)
  await screen.findByText('编剧团队')
  fireEvent.click(screen.getByText(en.usageRequests).closest('summary')!)
  if (direction === 'previous') {
    fireEvent.click(screen.getByRole('button', { name: en.nextPage }))
    await waitFor(() => { expect(screen.getByRole('button', { name: en.previousPage }).hasAttribute('disabled')).toBe(false) })
  }
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '7d' } })
  await screen.findByText(en.usageUpdateFailed.replace('{period}', en.periodWeek))
  expect(screen.getByText(en.usageStillShowing.replace('{period}', en.periodMonth))).toBeDefined()
  expect(details).toHaveBeenLastCalledWith({ period: '7d', offset: 0, limit: 50 })
  expect(screen.getByText(en.usageDisplayedPeriod.replace('{period}', en.periodMonth))).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: direction === 'next' ? en.nextPage : en.previousPage }))
  await waitFor(() => { expect(details).toHaveBeenLastCalledWith({ period: '30d', offset: direction === 'next' ? 50 : 0, limit: 50 }) })
  await waitFor(() => { expect(screen.queryByText(en.usageStillShowing.replace('{period}', en.periodMonth))).toBeNull() })
  expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('30d')
})

it.each([
  ['verify', false], ['logout', false], ['unmount', false], ['unmount', true],
] as const)('discards a pending details response after %s (rejected=%s)', async (operation, rejected) => {
  const pending = Promise.withResolvers<Awaited<ReturnType<MuseAccountInjected['details']>>>()
  const details = vi.fn<MuseAccountInjected['details']>(() => pending.promise)
  const status = vi.fn<MuseAccountInjected['status']>()
    .mockResolvedValueOnce({ ok: true, value: signedIn })
    .mockResolvedValueOnce({ ok: true, value: { state: 'signed-out' } })
  const page = render(<MuseAccountSection {...props({ details, status })} />)
  await waitFor(() => { expect(details).toHaveBeenCalledOnce() })
  if (operation === 'unmount') page.unmount()
  else {
    fireEvent.click(screen.getByRole('button', { name: operation === 'verify' ? en.verify : en.signOut }))
    await screen.findByRole('button', { name: en.browserSignIn })
  }
  await act(async () => {
    if (rejected) pending.reject(new Error('late private details failure'))
    else pending.resolve({ ok: true, value: ACCOUNT_DETAILS })
  })
  expect(screen.queryByText('编剧团队')).toBeNull()
  expect(document.querySelector('[data-muse-account-details]')).toBeNull()
})

it('removes previous private details when the Host verifies a different account', async () => {
  const status = vi.fn<MuseAccountInjected['status']>().mockResolvedValueOnce({ ok: true, value: signedIn })
    .mockResolvedValueOnce({ ok: true, value: { ...signedIn, username: 'new-writer' } })
  const pending = Promise.withResolvers<Awaited<ReturnType<MuseAccountInjected['details']>>>()
  const details = vi.fn<MuseAccountInjected['details']>()
    .mockResolvedValueOnce({ ok: true, value: ACCOUNT_DETAILS }).mockImplementation(() => pending.promise)
  render(<MuseAccountSection {...props({ details, status })} />)
  await screen.findByText('编剧团队')
  fireEvent.click(screen.getByRole('button', { name: en.verify }))
  await screen.findByText('new-writer')
  expect(screen.queryByText('编剧团队')).toBeNull()
  await act(async () => { pending.resolve({ ok: true, value: { ...ACCOUNT_DETAILS,
    account: { ...ACCOUNT_DETAILS.account, username: 'new-writer', feishuIdentities: [] }, groups: [] } }) })
  expect(await screen.findByText(en.noGroups)).toBeDefined()
})

it('hides private details if their authenticated read finds an invalid session', async () => {
  render(<MuseAccountSection {...props({ details: async () => ({ ok: false, code: 'muse-account/invalid-credentials' }) })} />)
  await screen.findByText(en.verificationPending)
  expect(document.querySelector('[data-muse-account-details]')).toBeNull()
})

type ReadComputers = NonNullable<MuseAccountInjected['computers']>
type ReadConnectors = NonNullable<MuseAccountInjected['connectorStates']>
const computerReply = { ok: true, value: { devices: [
  { id: 'private-device', name: 'Editing Mac', state: 'online', platform: 'darwin', lastSeenAt: null },
  { id: 'other-device', name: 'Office PC', state: 'offline', platform: 'win32', lastSeenAt: 1700000000000 },
] } } as const

it('reads only the chosen account list and keeps credentials and upstream text outside the page', async () => {
  const page = 'https://muse.test/console/connectors?c=jubian'
  const connectorStates = vi.fn<ReadConnectors>().mockResolvedValue({ ok: true, value: { connectors: [
    { id: 'nexus', state: 'none', page: 'https://muse.test/console/connectors?c=nexus' },
    { id: 'jubian', state: 'ready', page },
    { id: 'drama-shell', state: 'failed', reason: 'private-token', page: 'https://muse.test/console/connectors?c=drama-shell&token=private' },
    { id: 'jubian-billing', state: 'expired', page: 'invalid' },
  ] } })
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const computers = vi.fn<ReadComputers>().mockResolvedValue(computerReply)
  const computersUrl = 'https://muse.test/computers'
  render(<MuseAccountSection {...props({ computers, connectorStates,
    status: async () => ({ ok: true, value: { ...signedIn, computersUrl } }),
  }, zh)} />)
  const check = await screen.findByRole('button', { name: zh.connectorStates })
  expect(connectorStates).not.toHaveBeenCalled()
  expect(computers).not.toHaveBeenCalled()
  fireEvent.click(check)
  await screen.findByText(zh.connectorFailed)
  expect(screen.queryByText(zh.connectorReady)).toBeNull()
  expect(screen.queryByText(zh.connectorJubian)).toBeNull()
  expect(screen.getByText(zh.connectorFailed)).toBeDefined()
  expect(screen.getByText(zh.connectorMissing)).toBeDefined()
  expect(screen.getByText(zh.connectorExpired)).toBeDefined()
  expect(document.body.textContent).not.toContain('private-token')
  expect(screen.queryByRole('button', { name: '打开剧壳设置' })).toBeNull()
  expect(open).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '打开剧变账号设置' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.connectorOpenNamed.replace('{name}', zh.connectorNexus) }))
  expect(open).toHaveBeenCalledExactlyOnceWith('https://muse.test/console/connectors?c=nexus', '_blank', 'noopener,noreferrer')
  expect(computers).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: zh.computers }))
  expect(await screen.findByText('Editing Mac')).toBeDefined()
  expect(screen.getByText('Office PC')).toBeDefined()
  expect(screen.getByText(zh.computerOnline)).toBeDefined()
  expect(screen.getByText(zh.computerOffline)).toBeDefined()
  expect(screen.getByText(/最近连接/)).toBeDefined()
  expect(screen.queryByText(zh.connectorReady)).toBeNull()
  expect(document.body.textContent).not.toContain('private-device')
  expect(screen.getByText(zh.accountScope)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: zh.computersOpen }))
  expect(open).toHaveBeenLastCalledWith(computersUrl, '_blank', 'noopener,noreferrer')
  expect(connectorStates).toHaveBeenCalledTimes(1)
  expect(computers).toHaveBeenCalledTimes(1)
})

it('hides a standalone legacy Jubian connector but keeps the separately authorized billing page', async () => {
  const legacy = { id: 'jubian', state: 'ready', page: 'https://muse.test/console/connectors?c=jubian' } as const
  const billing = { id: 'jubian-billing', state: 'ready', page: 'https://muse.test/console/connectors?c=jubian-billing' } as const
  const connectorStates = vi.fn<ReadConnectors>()
    .mockResolvedValueOnce({ ok: true, value: { connectors: [legacy] } })
    .mockResolvedValueOnce({ ok: true, value: { connectors: [legacy, billing] } })
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  render(<MuseAccountSection {...props({ connectorStates }, zh)} />)
  fireEvent.click(await screen.findByRole('button', { name: zh.connectorStates }))
  await screen.findByText(zh.connectorsEmpty)
  expect(screen.queryByText(zh.connectorJubian)).toBeNull()
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: zh.connectionsRefresh }))
  await screen.findByText(zh.connectorBilling)
  expect(screen.queryByText(zh.connectorJubian)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.connectorOpenNamed.replace('{name}', zh.connectorBilling) }))
  expect(open).toHaveBeenCalledExactlyOnceWith(billing.page, '_blank', 'noopener,noreferrer')
})

it('lists computers without a website and retries failed and empty reads only on request', async () => {
  const computers = vi.fn<ReadComputers>()
    .mockRejectedValueOnce(new Error('private transport message'))
    .mockResolvedValueOnce({ ok: true, value: { devices: [] } })
    .mockResolvedValueOnce(computerReply)
  const connectorStates = vi.fn<ReadConnectors>().mockResolvedValue({ ok: true, value: { connectors: [] } })
  render(<MuseAccountSection {...props({ computers, connectorStates })} />)
  const button = await screen.findByRole('button', { name: en.computers })
  fireEvent.click(button)
  expect(await screen.findByText(en.connectionsFailed)).toBeDefined()
  expect(document.body.textContent).not.toContain('private transport message')
  expect(screen.queryByRole('button', { name: en.computersOpen })).toBeNull()
  expect(computers).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(await screen.findByText(en.computersEmpty)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: en.connectionsRefresh }))
  expect(await screen.findByText('Editing Mac')).toBeDefined()
  fireEvent.click(button)
  expect(screen.queryByText('Editing Mac')).toBeNull()
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: en.connectorStates }))
  expect(await screen.findByText(en.connectorsEmpty)).toBeDefined()
})

it('drops late computer replies when an account changes and clears connector states after sign-out', async () => {
  const old = Promise.withResolvers<Awaited<ReturnType<ReadComputers>>>()
  const computers = vi.fn<ReadComputers>(() => old.promise)
  const connectorStates = vi.fn<ReadConnectors>().mockResolvedValue({ ok: true, value: { connectors: [
    { id: 'nexus', state: 'ready', page: 'https://muse.test/console/connectors?c=nexus' },
  ] } })
  const status = vi.fn<MuseAccountInjected['status']>()
    .mockResolvedValueOnce({ ok: true, value: signedIn })
    .mockResolvedValueOnce({ ok: true, value: { ...signedIn, username: 'another-writer' } })
  render(<MuseAccountSection {...props({ status, computers, connectorStates })} />)
  fireEvent.click(await screen.findByRole('button', { name: en.computers }))
  expect(screen.getByText(en.connectionsLoading)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: en.verify }))
  await screen.findByText(/another-writer/)
  await act(async () => { old.resolve(computerReply) })
  expect(screen.queryByText('Editing Mac')).toBeNull()
  expect(computers).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: en.connectorStates }))
  await screen.findByText(en.connectorReady)
  fireEvent.click(screen.getByRole('button', { name: en.signOut }))
  expect(screen.queryByText(en.connectorReady)).toBeNull()
  await screen.findByRole('button', { name: en.browserSignIn })
  expect(screen.queryByRole('button', { name: en.computers })).toBeNull()
})

it('drops timed-out replies, refuses stale login data and never treats connector expiry as a successful read', async () => {
  const old = Promise.withResolvers<Awaited<ReturnType<ReadComputers>>>()
  const computers = vi.fn<ReadComputers>().mockImplementationOnce(() => old.promise)
    .mockResolvedValueOnce({ ok: false, code: 'muse-account/not-owner' })
  const connectorStates = vi.fn<ReadConnectors>().mockResolvedValue({ ok: false, code: 'muse-connector/sign-in-required' })
  render(<MuseAccountSection {...props({ computers, connectorStates, detailsTimeoutMs: 5_000 })} />)
  const button = await screen.findByRole('button', { name: en.computers })
  vi.useFakeTimers()
  try {
    fireEvent.click(button)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByText(en.connectionsFailed)).toBeDefined()
    await act(async () => { old.resolve(computerReply) })
    expect(screen.queryByText('Editing Mac')).toBeNull()
  } finally { vi.useRealTimers() }
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(await screen.findByText(en.connectionsFailed)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: en.connectorStates }))
  expect(await screen.findByText(en['error.invalidCredentials'])).toBeDefined()
  expect(screen.queryByRole('button', { name: en.connectorStates })).toBeNull()
  expect(screen.queryByText(en.accountScope)).toBeNull()
})
