import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { storyboardMethod, type MethodArgs } from '../src/methods.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'episode-link-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const ledger = new JubianLedger({ root })
  const requests: string[] = []
  const client = new JubianClient({ credential: async () => 'fixture',
    fetch: async (_url: string | URL | Request, init?: RequestInit) => {
      requests.push(String(init?.method))
      return Response.json({ code: 200, data: 100 + requests.length })
    } })
  const create = (storyboards: NonNullable<MethodArgs['storyboards']>) =>
    storyboardMethod(client, ledger, { method: 'create_batch', script_id: 83, storyboards })
  return { create, requests, root, ledger }
}

function item(name: string, episodeId: number, episodeCount?: number | string) {
  return { idempotency_key: name, body: { scriptId: 83, episodeId, episodeCount,
    storyboardName: name, sortOrder: 0, modelConfig: { prompt: 'fixture' } } }
}

it.each([[51, 2], [52, 1]] as const)('rejects conflicting episode link %i / %i before any write', async (episodeId, episodeCount) => {
  const { create, requests, root, ledger } = await fixture()
  const path = join(root, 'last.json')
  await writeFile(path, JSON.stringify(item('last', episodeId, episodeCount).body))
  await expect(create([item('first', 51, '1'), item('middle', 99), item('third', 51, 1),
    { idempotency_key: 'last', body_path: path }])).rejects.toThrow(/episodeId.*episodeCount/)
  expect(requests).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it('does not use titles, ID magnitude, missing counts or row order as evidence', async () => {
  const { create, requests } = await fixture()
  const rows = [item('EP45-P1', 51, 2), item('opening', 52, 1), item('other', 51), item('tail', 51, '2')]
  await expect(create(rows)).resolves.toMatchObject({ returned: 4, errors: 0 })
  expect(requests).toEqual(['POST', 'POST', 'POST', 'POST'])
})

it('keeps replay of previously recorded keys even if their historical links disagree', async () => {
  const { create, requests } = await fixture()
  const first = item('first', 51, 1)
  const next = item('next', 51, 2)
  await create([first])
  await create([next])
  await expect(create([first, next])).resolves.toMatchObject({ returned: 2, errors: 0 })
  expect(requests.filter(method => method === 'POST')).toHaveLength(2)
})

it('prevents a new conflicting card alongside an original key', async () => {
  const { create, requests } = await fixture()
  const first = item('first', 51, 1)
  await create([first])
  await expect(create([first, item('next', 51, 2)])).rejects.toThrow(/episodeId.*episodeCount/)
  expect(requests).toEqual(['POST'])
})
