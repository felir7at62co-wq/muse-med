/** The login bridge remains available without a separate console display tool. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { afterEach, expect, it } from 'vitest'
import { provideMuseConsoleSession, type MuseConsoleSession } from '../src/console-session.ts'

const contexts: Context[] = [], roots: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const ORIGIN = 'https://muse.example'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-console-login-'))
  roots.push(root)
  const sessionFile = join(root, 'session.json')
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const fiber = ctx.plugin({ apply: (scope: Context) => { provideMuseConsoleSession(scope, ORIGIN, sessionFile) } })
  await fiber.await()
  return { ctx, fiber, sessionFile }
}

it('gives the desktop glue the saved login of this gateway only, and nothing when signed out', async () => {
  const f = await fixture()
  const session = f.ctx.get('museConsoleSession') as MuseConsoleSession | undefined
  expect(session?.origin).toBe(ORIGIN)
  expect(await session?.current()).toBeNull()
  await writeFile(f.sessionFile, JSON.stringify({ baseUrl: ORIGIN, cookie: '__Host-muse=made-up-token', username: 'u3', revision: 'r1' }))
  expect(await session?.current()).toEqual({ name: '__Host-muse', token: 'made-up-token' })
  await writeFile(f.sessionFile, JSON.stringify({ baseUrl: ORIGIN, cookie: '__Host-muse-dev=made-up-dev-token', username: 'u3', revision: 'r1' }))
  expect(await session?.current()).toEqual({ name: '__Host-muse-dev', token: 'made-up-dev-token' })
  await writeFile(f.sessionFile, JSON.stringify({ baseUrl: 'https://other.example', cookie: '__Host-muse=other', username: 'u3', revision: 'r1' }))
  expect(await session?.current()).toBeNull()
})

it('adds no model tool and withdraws the private login on disposal', async () => {
  const f = await fixture()
  expect(f.ctx.tools.schemas().map(row => row.name)).not.toContain('muse_console_card')
  await f.fiber.dispose()
  expect(f.ctx.get('museConsoleSession')).toBeUndefined()
})
