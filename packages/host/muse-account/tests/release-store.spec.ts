/** DS Bot's release store over the console: every page is read, rows go through unchanged, and the provision is removed. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { mountMuseReleaseStore, type MuseReleaseStore } from '../src/release-store.ts'

it('reads every page to the end and appends through the client', async () => {
  const ctx = new Context()
  const releases = vi.fn(async (since?: number) => (since === undefined
    ? { rows: [{ id: 'r-1', action: 'grant' as const, scope: 'transcribe' as const }], next: 1 }
    : { rows: [{ id: 'x-1', action: 'revoke' as const, scope: 'transcribe' as const }], next: null }))
  const appendRelease = vi.fn(async (row: Record<string, unknown>) => ({ ...row, id: String(row.id), action: 'grant' as const, scope: 'transcribe' as const, seq: 3 }))
  const fiber = ctx.plugin({ name: 'release-store-test', apply: (scope: Context) => { mountMuseReleaseStore(scope, { releases, appendRelease }) } })
  await fiber
  const store = ctx.get('museReleaseStore') as MuseReleaseStore | undefined
  if (store === undefined) throw new Error('museReleaseStore was not provided')
  expect((await store.list()).map(row => row.id)).toEqual(['r-1', 'x-1'])
  expect(releases.mock.calls).toEqual([[undefined], [1]])
  await expect(store.append({ id: 'r-2', action: 'grant', scope: 'transcribe' })).resolves.toMatchObject({ id: 'r-2', seq: 3 })
  await fiber.dispose()
  expect(ctx.get('museReleaseStore')).toBeUndefined()
})
