/** Subtitle call validation, project resolution, and review paging. */
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { runEpisodeSubtitles, type EpisodeSubtitlesArgs } from '../src/tool.ts'
import { fakeRules, gateway, project, services, settings } from './fixture.ts'

async function setup() {
  const fixture = await project(1)
  onTestFinished(fixture.cleanup)
  const { root, script } = fixture
  const { account } = gateway(root, script)
  const rules = fakeRules()
  const args = { source: 'local', project: root, episodes: [1] } satisfies EpisodeSubtitlesArgs
  return { root, account, rules, args, deps: services(account, rules) }
}

it.each([
  { args: { episodes: [] }, message: 'episodes must list' },
  { args: { episodes: [-1, 0.5] }, message: 'episodes must be positive integers' },
  { args: { episodes: [1, 1] }, message: 'episodes must not repeat' },
  { args: { wait_seconds: Number.POSITIVE_INFINITY }, message: 'wait_seconds must be 0 to 30' },
  { args: { wait_seconds: -1 }, message: 'wait_seconds must be 0 to 30' },
  { args: { wait_seconds: 31 }, message: 'wait_seconds must be 0 to 30' },
  { args: { method: 'review', offset: 0.5 }, message: 'offset must be a non-negative integer' },
  { args: { method: 'review', offset: -1 }, message: 'offset must be a non-negative integer' },
  { args: { offset: 0 }, message: 'decisions and offset belong to method review' },
  { args: { project: '  ' }, message: 'project must name a project' },
] satisfies { args: Partial<EpisodeSubtitlesArgs>; message: string }[])(
  'rejects $args before work starts', async ({ args, message }) => {
    const { args: defaults, deps } = await setup()
    await expect(runEpisodeSubtitles({ ...defaults, ...args }, settings, deps)).rejects.toThrow(message)
  },
)

it('resolves a relative project against its Session workspace', async () => {
  const { root, args, deps } = await setup()
  const review = { ...args, method: 'review', project: basename(root) } as const
  await expect(runEpisodeSubtitles(review, settings, deps)).rejects.toThrow('this Session has no workspace')
  await expect(runEpisodeSubtitles(review, settings, { ...deps, cwd: dirname(root) })).resolves.toEqual({
    pending: 0, items: [], next: { tool: 'jianying_draft', args: { source: 'local', project: basename(root), episodes: [1] } },
  })
})

it('reports missing packages while reviewing without starting media work', async () => {
  const { args, account, rules } = await setup()
  await expect(runEpisodeSubtitles({ ...args, method: 'review', episodes: [2], decisions: [] }, settings,
    { account, rules, cwd: undefined }, new AbortController().signal)).resolves.toEqual({
    applied: 0, pending: 0, items: [], blocked: [{ episode: 2, reason: 'package_missing', shots: [] }],
  })
})

it('builds by default and reports when the requested episode has no package', async () => {
  const { args, deps } = await setup()
  await expect(runEpisodeSubtitles({ ...args, episodes: [2] }, settings, deps)).resolves.toMatchObject({
    status: 'blocked', blocked: [{ episode: 2, reason: 'package_missing', shots: [] }],
    asr: { new_seconds: 0, pending_packs: 0 },
  })
})

it('reports a decision for a review item that no longer exists', async () => {
  const { args, deps } = await setup()
  await expect(runEpisodeSubtitles({ ...args, method: 'review', decisions: [{ id: 'old-item', action: 'heard' }] }, settings, deps))
    .resolves.toMatchObject({ applied: 0, unknown: ['old-item'], pending: 0, items: [] })
})

it('pages pending review items without including completed decisions', async () => {
  const { root, args, deps } = await setup()
  const dir = join(root, 'subtitles')
  await mkdir(dir)
  const item = { episode: 1, shot: 1, kind: 'doubt', heard: '马', script: '吗', start: 0, end: 1 }
  await writeFile(join(dir, '01.review.json'), JSON.stringify({ items: [
    { ...item, id: 'first', decision: null }, { ...item, id: 'decided', decision: 'script' }, { ...item, id: 'last', decision: null },
  ] }))
  const review = { ...args, method: 'review' } as const
  const pageSettings = { ...settings, reviewPageSize: 1 }
  await expect(runEpisodeSubtitles(review, pageSettings, deps)).resolves.toEqual({
    pending: 2, items: [{ ...item, id: 'first' }], next_offset: 1,
  })
  await expect(runEpisodeSubtitles({ ...review, offset: 1 }, pageSettings, deps)).resolves.toEqual({
    pending: 2, items: [{ ...item, id: 'last' }],
  })
})
