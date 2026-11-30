/** Console pages as cards: the page each card names, and the saved login the desktop glue reads. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, expect, it } from 'vitest'
import { consolePagePath, mountMuseConsoleCard, type MuseConsoleSession } from '../src/console-card.ts'

const contexts: Context[] = [], roots: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const ORIGIN = 'https://muse.example'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-console-card-')); roots.push(root)
  const sessionFile = join(root, 'session.json')
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => { mountMuseConsoleCard(scope, { origin: ORIGIN, pagesPath: '/console', sessionFile }) } })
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
  expect(consolePagePath({ board: 'my_scripts' })).toBe('/scripts?claimed=me')
  expect(consolePagePath({ board: 'script', script_id: 12 })).toBe('/scripts/12')
  expect(consolePagePath({ board: 'script', script_id: 12, version: 3, episode: 4 })).toBe('/scripts/12?version=3#e4')
  expect(consolePagePath({ board: 'feedback' })).toBe('/feedback')
  expect(consolePagePath({ board: 'feedback', feedback_id: 'a'.repeat(32) })).toBe(`/feedback?id=${'a'.repeat(32)}`)
  expect(() => consolePagePath({ board: 'script' })).toThrow(/script_id/)
  expect(() => consolePagePath({ board: 'feedback', feedback_id: '../x' })).toThrow(/feedback_id/)
  expect(() => consolePagePath({ board: 'tasks', task_row: 0 })).toThrow(/task_row/)
})

it('answers the page address and heading the chat draws, and reads nothing itself', async () => {
  const f = await fixture()
  const result = await f.call({ board: 'script', script_id: 12, episode: 4 }) as { value: unknown }
  expect(result.value).toMatchObject({ board: 'script', title: '剧本', url: `${ORIGIN}/console/scripts/12#e4` })
  const named = await f.call({ board: 'candidates', title: '今天能开工的' }) as { value: unknown }
  expect(named.value).toMatchObject({ title: '今天能开工的', url: `${ORIGIN}/console/tasks?view=candidates` })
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
