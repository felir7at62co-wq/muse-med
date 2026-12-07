/** The card path uses the current user, the page's edit grant, and the saved task version. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { MuseConsoleCards } from '../src/console-cards.ts'
import { writeMuseSession } from '../src/session.ts'
import type { MuseConsoleTaskUpdate } from '../src/types.ts'

const baseUrl = 'https://muse.example'
const credential = 'test-account-session-3cH01_pH'
const token = 'test_action_token_f3c035'
let directory: string, sessionFile: string, cards: MuseConsoleCards, ctx: Context
const fetcher = vi.fn<typeof fetch>()
const json = (body: unknown): Response => Response.json(body)
const prepared = () => json({ state: 'prepared', ability: 'tasks.edit', token })
const done = () => json({ state: 'done', ability: 'tasks.edit', result: { version: 4 } })
const row = { id: 31, version: 3, title: '夜灯', stage: { name: '出片' }, note: '初稿', due: '2026-12-09', canEdit: true }
const tasks = (rows: unknown[] = [row]): Response => json({ version: 2, do: 'tasks.list', result: { rows } })
const call = (index: number): readonly [URL, RequestInit | undefined] => {
  const found = fetcher.mock.calls[index]
  if (!found || !(found[0] instanceof URL)) throw new Error('Expected Console request')
  return [found[0], found[1]]
}

async function signIn(username = 'editor'): Promise<void> {
  await writeMuseSession(sessionFile, { baseUrl, username, cookie: `__Host-muse=${credential}` })
}

async function loadUpdate(fields: MuseConsoleTaskUpdate['fields'] = { note: '复核通过', due: null }): Promise<MuseConsoleTaskUpdate> {
  fetcher.mockResolvedValueOnce(tasks())
  const card = await cards.consoleCard({ board: 'tasks', taskId: 31 })
  if (card.board !== 'tasks') throw new Error('Expected task table')
  return { viewer: card.viewer, id: row.id, version: row.version, fields }
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'muse-console-cards-'))
  sessionFile = join(directory, 'session.json')
  fetcher.mockReset()
  ctx = new Context()
  cards = new MuseConsoleCards(ctx, { baseUrl, sessionFile, fetcher, requestTimeoutMs: 1000 })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(directory, { recursive: true, force: true })
})

it('uses the saved user on the same origin and emits only the fields shown by the card', async () => {
  await signIn()
  fetcher.mockResolvedValueOnce(tasks([{ ...row, internal: 'not in the card' }, { ...row, id: 99, title: '另一个任务' }]))
  const card = await cards.consoleCard({ board: 'tasks', taskId: 31 })
  expect(card).toMatchObject({
    board: 'tasks', pageUrl: `${baseUrl}/console/tasks?open=31#t31`, total: 1,
    rows: [{ id: 31, version: 3, title: '夜灯', stage: '出片', due: '2026-12-09', note: '初稿', canEdit: true }],
  })
  expect(card).not.toHaveProperty('rows.0.internal')
  const [url, init] = call(0)
  expect(url.href).toBe(`${baseUrl}/console/api/muse/abilities/tasks.list`)
  expect(init?.redirect).toBe('manual')
  const headers = new Headers(init?.headers)
  expect(headers.get('x-muse-account-token')).toBe(credential)
  expect(headers.has('origin')).toBe(false)
  expect(headers.has('cookie')).toBe(false)
  expect(JSON.stringify(card)).not.toContain(credential)
})

it('loads a bounded current list from each Console ability', async () => {
  await signIn()
  const table = [
    ['candidates', 'tasks.candidates', { lines: { A: [{ title: '候选' }] } }, '候选'],
    ['scripts', 'scripts.list', { rows: [{ title: '剧本' }] }, '剧本'],
    ['projects', 'projects.list', { projects: [{ name: '项目' }] }, '项目'],
    ['usage', 'usage.person', { person: { name: '账号' }, status: { usedFen: 200 } }, '账号'],
    ['quota', 'quota.view', { view: 'lead', rows: [{ name: '账号', usedFen: 200, quotaFen: 1000 }] }, '账号'],
    ['records', 'records.list', { rows: [{ model: '视频模型', state: 'completed' }] }, '视频模型'],
    ['feedback', 'feedback.list', { items: [{ title: '建议' }] }, '建议'],
  ] as const
  for (const [index, [board, ability, result, label]] of table.entries()) {
    fetcher.mockResolvedValueOnce(json({ version: 2, do: ability, result }))
    await expect(cards.consoleCard({ board })).resolves.toMatchObject({ board, items: [{ label }] })
    expect(call(index)[0].pathname).toBe(`/console/api/muse/abilities/${ability}`)
  }
})

it('sends library and candidate searches to the Console and matches both names of a renamed task', async () => {
  await signIn()
  fetcher.mockResolvedValueOnce(json({ version: 2, do: 'scripts.list', result: { rows: [{ title: '查询到的剧本' }] } }))
    .mockResolvedValueOnce(json({ version: 2, do: 'tasks.candidates', result: { lines: { A: [{ title: '夜灯续篇' }] } } }))
    .mockResolvedValueOnce(tasks([{ ...row, rename: '山灯' }]))
  await expect(cards.consoleCard({ board: 'scripts', query: '作者' })).resolves.toMatchObject({ items: [{ label: '查询到的剧本' }] })
  await expect(cards.consoleCard({ board: 'candidates', query: '夜灯' })).resolves.toMatchObject({ items: [{ label: '夜灯续篇' }] })
  await expect(cards.consoleCard({ board: 'tasks', query: '夜灯' })).resolves.toMatchObject({ rows: [{ title: '夜灯 · 山灯' }] })
  expect(call(0)[0].searchParams.get('q')).toBe('作者')
  expect(call(1)[0].searchParams.get('query')).toBe('夜灯')
})

it('keeps tasks read-only when the Console does not issue the edit capability', async () => {
  await signIn()
  fetcher.mockResolvedValueOnce(tasks([{ ...row, canEdit: undefined }]))
  await expect(cards.consoleCard({ board: 'tasks' })).resolves.toMatchObject({ rows: [{ canEdit: false }] })
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks([{ ...row, canEdit: false }]))
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/forbidden' })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('prepares exactly the explicit fields and commits the one-time plan', async () => {
  await signIn()
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks()).mockResolvedValueOnce(prepared()).mockResolvedValueOnce(done())
  await expect(cards.saveConsoleTask(update)).resolves.toEqual({ version: 4 })
  const [prepareUrl, prepareInit] = call(2)
  const [commitUrl, commitInit] = call(3)
  expect(prepareUrl.pathname).toBe('/console/api/muse/prepare')
  expect(prepareInit?.body).toBe(JSON.stringify({ ability: 'tasks.edit', id: 31, version: 3, fields: update.fields }))
  expect(commitUrl.pathname).toBe('/console/api/muse/commit')
  expect(commitInit?.body).toBe(JSON.stringify({ token }))
})

it('does not prepare an invisible row or a row that changed since the card read it', async () => {
  await signIn()
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks([])).mockResolvedValueOnce(tasks([{ ...row, version: 4 }]))
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/forbidden' })
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/conflict' })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('reports a stale commit and never retries an ambiguous commit', async () => {
  await signIn()
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks()).mockResolvedValueOnce(prepared()).mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(tasks()).mockResolvedValueOnce(prepared()).mockRejectedValueOnce(new Error('lost response'))
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/conflict' })
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/unconfirmed' })
  expect(fetcher).toHaveBeenCalledTimes(7)
})

it('keeps an old card from writing after account replacement', async () => {
  await signIn()
  const update = await loadUpdate()
  await signIn('next-editor')
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/account-changed' })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('discards a read that finishes after the login changes', async () => {
  await signIn()
  fetcher.mockImplementationOnce(async () => {
    await signIn('next-editor')
    return tasks()
  })
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/account-changed' })
})

it('refuses unsigned requests and a Console redirect', async () => {
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/sign-in-required' })
  expect(fetcher).not.toHaveBeenCalled()
  await signIn()
  fetcher.mockResolvedValueOnce(Response.redirect('https://other.example/tasks'))
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/unavailable' })
  expect(fetcher).toHaveBeenCalledOnce()
})
