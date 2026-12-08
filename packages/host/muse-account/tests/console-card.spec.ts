/** Console pages as cards: the page each card names, and the saved login the desktop glue reads. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConsoleError } from '../src/console.ts'
import { consolePagePath, mountMuseConsoleCard, type MuseConsoleSession } from '../src/console-card.ts'

const contexts: Context[] = [], roots: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const ORIGIN = 'https://muse.example'

async function fixture(read: (ability: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({})) {
  const root = await mkdtemp(join(tmpdir(), 'muse-console-card-')); roots.push(root)
  const sessionFile = join(root, 'session.json')
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => { mountMuseConsoleCard(scope, { origin: ORIGIN, pagesPath: '/console', sessionFile, read }) } })
  await fiber.await()
  let next = 0
  const call = async (args: object) => await executeToolFixture(ctx, { name: 'muse_console_card', arguments: args, callId: ToolCallId(`card-${++next}`), signal: new AbortController().signal })
  return { ctx, fiber, sessionFile, call }
}

it('names each console page the card can show, with the place to open at', () => {
  expect(consolePagePath({ board: 'tasks' })).toBe('/tasks')
  expect(consolePagePath({ board: 'tasks', task_row: 7 })).toBe('/tasks#t7')
  expect(consolePagePath({ board: 'candidates' })).toBe('/tasks?view=candidates')
  expect(consolePagePath({ board: 'scripts' })).toBe('/scripts')
  expect(consolePagePath({ board: 'my_scripts' })).toBe('/scripts?who=ours')
  expect(consolePagePath({ board: 'usage', range: '7d' })).toBe('/usage?range=7d')
  expect(consolePagePath({ board: 'records', range: '30d' })).toBe('/records?kind=image&range=30d')
  expect(consolePagePath({ board: 'script', script_id: 12 })).toBe('/scripts/12')
  expect(consolePagePath({ board: 'script', script_id: 12, version: 3, episode: 4 })).toBe('/scripts/12?version=3#e4')
  expect(consolePagePath({ board: 'feedback' })).toBe('/feedback')
  expect(consolePagePath({ board: 'feedback', feedback_id: 'a'.repeat(32) })).toBe(`/feedback?id=${'a'.repeat(32)}`)
  expect(() => consolePagePath({ board: 'script' })).toThrow(/script_id/)
  expect(() => consolePagePath({ board: 'feedback', feedback_id: '../x' })).toThrow(/feedback_id/)
  expect(() => consolePagePath({ board: 'tasks', task_row: 0 })).toThrow(/task_row/)
  expect(consolePagePath({ board: 'projects' })).toBe('/projects')
  expect(consolePagePath({ board: 'project', project: '春山 回眸' })).toBe('/project?p=%E6%98%A5%E5%B1%B1+%E5%9B%9E%E7%9C%B8')
  expect(consolePagePath({ board: 'project', project: '契约新娘', tab: 'assets' })).toBe('/assets?p=%E5%A5%91%E7%BA%A6%E6%96%B0%E5%A8%98')
  expect(consolePagePath({ board: 'project', project: '契约新娘', tab: 'asset_card' })).toBe('/asset-card?p=%E5%A5%91%E7%BA%A6%E6%96%B0%E5%A8%98')
  expect(consolePagePath({ board: 'project', project: '契约新娘', tab: 'workbench', episode: 3 })).toBe('/workbench?p=%E5%A5%91%E7%BA%A6%E6%96%B0%E5%A8%98&ep=3')
  expect(consolePagePath({ board: 'jubian_projects' })).toBe('/projects?src=jubian')
  expect(consolePagePath({ board: 'jubian_project', jubian_id: 4521 })).toBe('/jubian/project?id=4521')
  expect(() => consolePagePath({ board: 'project' })).toThrow(/project/)
  expect(() => consolePagePath({ board: 'project', project: '  ' })).toThrow(/project/)
  expect(() => consolePagePath({ board: 'project', project: '长'.repeat(101) })).toThrow(/100/)
  expect(() => consolePagePath({ board: 'jubian_project' })).toThrow(/jubian_id/)
  expect(consolePagePath({ board: 'server' })).toBe('/server')
})

it('opens the server status as the live console page and reads nothing for it', async () => {
  const read = vi.fn(async () => ({}))
  const f = await fixture(read)
  const result = await f.call({ board: 'server' }) as { value: unknown }
  expect(result.value).toEqual({ board: 'server', title: '服务器状态', url: `${ORIGIN}/console/server`,
    shown: 'The card is in the chat; the person works in it directly.' })
  expect(read).not.toHaveBeenCalled()
})

it('answers the page address and heading the chat draws, and reads nothing itself', async () => {
  const f = await fixture()
  const result = await f.call({ board: 'script', script_id: 12, episode: 4 }) as { value: unknown }
  expect(result.value).toMatchObject({ board: 'script', title: '剧本', url: `${ORIGIN}/console/scripts/12#e4` })
  const ours = await f.call({ board: 'my_scripts' }) as { value: unknown }
  expect(ours.value).toMatchObject({ board: 'my_scripts', title: '剧本库 · 我们组的', url: `${ORIGIN}/console/scripts?who=ours` })
  const named = await f.call({ board: 'candidates', title: '今天能开工的' }) as { value: unknown }
  expect(named.value).toMatchObject({ title: '今天能开工的', url: `${ORIGIN}/console/tasks?view=candidates` })
  const project = await f.call({ board: 'project', project: '契约新娘', tab: 'workbench' }) as { value: unknown }
  expect(project.value).toMatchObject({ board: 'project', title: '契约新娘 · 工作台', url: `${ORIGIN}/console/workbench?p=%E5%A5%91%E7%BA%A6%E6%96%B0%E5%A8%98` })
  expect(await f.call({ board: 'project', project: ' 县城 ' })).toMatchObject({
    value: { title: '县城 · 总览', url: `${ORIGIN}/console/project?p=%E5%8E%BF%E5%9F%8E` },
    meta: { board: 'project', title: '县城 · 总览' },
  })
  expect(f.ctx.tools.schemas().map(row => row.name)).toContain('muse_console_card')
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas().map(row => row.name)).not.toContain('muse_console_card')
})

it('gives the desktop glue the saved login of this gateway only, and nothing when signed out', async () => {
  const f = await fixture()
  const session = f.ctx.get('museConsoleSession') as MuseConsoleSession | undefined
  expect(session?.origin).toBe(ORIGIN)
  expect(await session?.current()).toBeNull()
  await writeFile(f.sessionFile, JSON.stringify({ baseUrl: ORIGIN, cookie: '__Host-muse=made-up-token', username: 'u3', revision: 'r1' }))
  expect(await session?.current()).toBe('made-up-token')
  await writeFile(f.sessionFile, JSON.stringify({ baseUrl: 'https://other.example', cookie: '__Host-muse=other', username: 'u3', revision: 'r1' }))
  expect(await session?.current()).toBeNull()
})

const series = [{ dayStart: 1, tokens: 100, image: 60, video: 0 }, { dayStart: 2, tokens: 50, image: 0, video: 500 }]
const totals = { tokens: { input: 900, output: 100, cacheRead: 7 }, chatCalls: 12, imageFen: 60, videoFen: 500, images: 1, videos: 1,
  unpriced: 0 }

it('draws the usage of everyone a lead sees, and of one person when named or when the overview is not offered', async () => {
  const read = vi.fn(async (ability: string): Promise<unknown> => {
    if (ability === 'usage.overview') return { do: ability, result: { range: 'month', scope: { role: 'admin', everyone: true }, totals, series,
      ledger: { error: null, services: [{ key: 'chat', fen: 2345 }, { key: 'image', fen: 60 }] },
      people: [{ name: '丙', account: 'u3', totalFen: 560, tokens: 1000 }, { name: '丁', totalFen: 900, tokens: 5 },
        { account: 'u5', totalFen: 900, tokens: 9 }] } }
    return { do: ability, result: { range: '7d', person: { id: 'u3', name: '丙' }, totals, series, status: { usedFen: 560, quotaFen: 10_000 },
      ledger: { error: '额度服务连不上，请稍后再试', services: [] } } }
  })
  const f = await fixture(read)
  expect((await f.call({ board: 'usage' }) as { value: unknown }).value).toMatchObject({ board: 'usage', title: '用量', url: `${ORIGIN}/console/usage`,
    figures: { scope: 'team', everyone: true, range: 'month', totals: { tokens: 1000, imageFen: 60, videoFen: 500 },
      series: [{ day: 1, fen: 60, tokens: 100 }, { day: 2, fen: 500 }], top: [{ name: 'u5', fen: 900 }, { name: '丁', fen: 900 }, { name: '丙', fen: 560 }],
      spend: { fen: 2405, chatFen: 2345 } } })
  const person = (await f.call({ board: 'usage', person: '丙', range: '7d' }) as { value: { figures: object } }).value
  expect(person).toMatchObject({ url: `${ORIGIN}/console/usage/person?id=u3&range=7d`,
    figures: { scope: 'person', name: '丙', quota: { usedFen: 560, quotaFen: 10_000 } } })
  // A ledger that could not be read leaves the money to the image and video figures.
  expect(person.figures).not.toHaveProperty('spend')
  expect(read).toHaveBeenLastCalledWith('usage.person', { range: '7d', person: '丙' })
  read.mockImplementationOnce(async () => { throw new MuseConsoleError('not-found') })
  expect((await f.call({ board: 'usage' }) as { value: unknown }).value).toMatchObject({ figures: { scope: 'person' } })
  read.mockImplementationOnce(async () => ({ result: { range: '7d', person: { id: 'u3', name: '丙' }, totals, series, status: {},
    ledger: { error: null, services: [{ key: 'video', fen: 500 }] } } }))
  expect((await f.call({ board: 'usage', person: '丙' }) as { value: { figures: object } }).value.figures)
    .toMatchObject({ scope: 'person', spend: { fen: 500, chatFen: 0 } })
  read.mockImplementationOnce(async () => ({ result: { range: 'today', totals, ledger: { error: null, services: [] } } }))
  const emptyLedger = (await f.call({ board: 'usage' }) as { value: { figures: object } }).value.figures
  expect(emptyLedger).toMatchObject({ scope: 'team', everyone: false, series: [], top: [] })
  expect(emptyLedger).not.toHaveProperty('spend')
})

it('keeps the usage overview address when the individual reply has no account, and passes unrelated gateway failures on', async () => {
  const read = vi.fn(async (ability: string): Promise<unknown> => {
    if (ability === 'usage.overview') throw new MuseConsoleError('forbidden')
    return { result: { range: '7d', totals, series } }
  })
  const f = await fixture(read)
  expect(await f.call({ board: 'usage', range: '7d' })).toMatchObject({
    value: { url: `${ORIGIN}/console/usage?range=7d`, figures: { scope: 'person' } },
    meta: { board: 'usage', url: `${ORIGIN}/console/usage?range=7d`, title: '用量', figures: { scope: 'person' } },
  })
  expect(read).toHaveBeenNthCalledWith(1, 'usage.overview', { range: '7d' })
  expect(read).toHaveBeenNthCalledWith(2, 'usage.person', { range: '7d' })
  read.mockRejectedValueOnce(new MuseConsoleError('sign-in-required'))
  expect(JSON.stringify(await f.call({ board: 'usage' }))).toContain('sign-in-required')
  expect(read).toHaveBeenCalledTimes(3)
  read.mockResolvedValueOnce(null)
  expect(await f.call({ board: 'usage' })).toMatchObject({ value: { figures: { scope: 'person' } } })
})

it('draws this month\'s quota and the newest generation jobs, and passes another failure on', async () => {
  const read = vi.fn(async (ability: string) => (ability === 'quota.view'
    ? { result: { month: { totalFen: 9000 }, today: { totalFen: 300 }, poolsFen: 50_000, enforced: true,
      counts: { near: 1, stop: 0, unset: 2 },
      groups: [{ members: [{ account: 'u4', usedFen: 900, quotaFen: 1000 }] }],
      others: [{ name: '丙', usedFen: 100, quotaFen: null }] } }
    : { result: { kind: 'video', range: 'today', totals: { jobs: 3, failed: 1, active: 1, fen: 4200, unpriced: 0 },
      rows: [{ account: 'u3', model: 'seedance', state: 'done', fen: 1400, project: '春山', episode: 2, startedAt: 9, prompt: 'never shown' }] } }))
  const f = await fixture(read)
  expect((await f.call({ board: 'quota' }) as { value: unknown }).value).toMatchObject({ url: `${ORIGIN}/console/quota`,
    figures: { monthFen: 9000, todayFen: 300, counts: { near: 1 }, holders: [{ name: 'u4', usedFen: 900, quotaFen: 1000 }, { name: '丙', quotaFen: null }] } })
  const records = (await f.call({ board: 'records', kind: 'video' }) as { value: unknown }).value
  expect(records).toMatchObject({ url: `${ORIGIN}/console/records?kind=video`, figures: { kind: 'video', totals: { jobs: 3, fen: 4200 },
    rows: [{ name: 'u3', model: 'seedance', fen: 1400, project: '春山', episode: 2 }] } })
  expect(JSON.stringify(records)).not.toContain('never shown')
  expect(read).toHaveBeenLastCalledWith('records.list', { kind: 'video', limit: 8 })
  const images = (await f.call({ board: 'records', person: '丙', range: '30d' }) as { value: unknown }).value
  expect(images).toMatchObject({ url: `${ORIGIN}/console/records?kind=image&range=30d` })
  expect(read).toHaveBeenLastCalledWith('records.list', { kind: 'image', range: '30d', person: '丙', limit: 8 })
  read.mockImplementationOnce(async () => { throw new MuseConsoleError('sign-in-required') })
  expect(JSON.stringify(await f.call({ board: 'quota' }))).toMatch(/sign-in-required|error/i)
})

it('draws a lead\'s quota from their group: its pool, what was used and each member, with those running low counted', async () => {
  const read = vi.fn(async () => ({ result: { view: 'lead', poolFen: 300_000, usedFen: 7760, enforced: true,
    rows: [{ name: '丙', usedFen: 7000, quotaFen: 8000, kind: 'near' }, { name: '丁', usedFen: 760, quotaFen: null, kind: 'free' }] } }))
  const f = await fixture(read)
  expect((await f.call({ board: 'quota' }) as { value: unknown }).value).toMatchObject({ figures: { monthFen: 7760, todayFen: null, poolsFen: 300_000,
    counts: { near: 1, stop: 0, unset: 0 }, holders: [{ name: '丙', usedFen: 7000, quotaFen: 8000 }, { name: '丁', usedFen: 760, quotaFen: null }] } })
})

it('uses account identifiers when names are absent and sorts equal team spending by tokens', async () => {
  const people = [{ account: 'u1', totalFen: 120, tokens: 5 }, { account: 'u2', totalFen: 120, tokens: 14 }]
  const read = vi.fn(async (ability: string): Promise<unknown> => {
    if (ability === 'usage.overview') return { result: { people } }
    if (ability === 'quota.view') {
      return { result: { groups: [{ members: [{ account: 'u1', usedFen: 350, quotaFen: 500 }] }] } }
    }
    return { result: { kind: 'image', rows: [{ account: 'u2', model: 'image-model', state: 'done' }] } }
  })
  const f = await fixture(read)
  const usage = await f.call({ board: 'usage' })
  expect(usage).toMatchObject({ value: { figures: { top: [{ name: 'u2', tokens: 14 }, { name: 'u1', tokens: 5 }] } } })
  const quota = await f.call({ board: 'quota' })
  expect(quota).toMatchObject({ value: { figures: { holders: [{ name: 'u1', usedFen: 350, quotaFen: 500 }] } } })
  const records = await f.call({ board: 'records', kind: 'image' })
  expect(records).toMatchObject({ value: { figures: { rows: [{ name: 'u2', model: 'image-model', fen: null }] } } })
})
