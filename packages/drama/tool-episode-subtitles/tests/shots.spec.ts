/** Approved episode media and screenplay inputs for subtitle builds. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { HashCache } from '../src/hash-cache.ts'
import { localShotManifestPath, resolveLocalEpisode } from '../src/shots.ts'
import { project, toolkit } from './fixture.ts'

async function setup() {
  const fixture = await project(1)
  onTestFinished(fixture.cleanup)
  const { root } = fixture
  const plan = join(root, 'episode_packages', '01', 'package.json')
  const review = join(root, 'reviews', 'ep01-p01.json')
  const config = join(root, 'project_config.json')
  const video = join(root, 'media', '01', 'p1-v1.mp4')
  const audio = join(root, 'media', '01', 'p1-a1.wav')
  const hash = await HashCache.load(root)
  return { root, plan, review, config, video, audio, resolve: () => resolveLocalEpisode(root, 1, hash, toolkit) }
}

it.each([{ video_tasks: [] }, { shots: [] }])('blocks a plan without tasks (%j)', async (document) => {
  const { plan, resolve } = await setup()
  await writeFile(plan, JSON.stringify(document))
  await expect(resolve()).resolves.toEqual({ kind: 'blocked', episode: 1, reason: 'package_missing', shots: [] })
})

it.each([{ document: [] }, { document: null }, { document: 'draft' }])('refuses $document as a package plan', async ({ document }) => {
  const { plan, resolve } = await setup()
  await writeFile(plan, JSON.stringify(document))
  await expect(resolve()).rejects.toThrow('不是 JSON 对象')
})

it('reports an unreadable plan as a file error', async () => {
  const { plan, resolve } = await setup()
  await rm(plan)
  await mkdir(plan)
  await expect(resolve()).rejects.toMatchObject({ code: 'EISDIR' })
})

it('requires fresh approval when the package plan changes', async () => {
  const { plan, resolve } = await setup()
  await writeFile(plan, `${await readFile(plan, 'utf8')}\n`)
  await expect(resolve()).resolves.toEqual({ kind: 'blocked', episode: 1, reason: 'package_changed', shots: [1] })
})

it.each([{ status: 'draft' }, { status: 'approved' }, { status: 'approved', video_path: ' ' }])(
  'reports an incomplete approval (%j)', async (document) => {
    const { review, resolve } = await setup()
    await writeFile(review, JSON.stringify(document))
    await expect(resolve()).resolves.toEqual({ kind: 'blocked', episode: 1, reason: 'selection_missing', shots: [1] })
  },
)

it.each(['video', 'audio', 'removed', 'unreadable'] as const)(
  'handles %s selected media changes before building subtitles', async (change) => {
    const { video, audio, resolve } = await setup()
    if (change === 'unreadable') {
      await rm(audio)
      await mkdir(audio)
      await expect(resolve()).rejects.toMatchObject({ code: 'EISDIR' })
    } else {
      if (change === 'removed') await rm(video)
      else await writeFile(change === 'video' ? video : audio, 'modified')
      await expect(resolve()).resolves.toEqual({ kind: 'blocked', episode: 1, reason: 'selection_changed', shots: [1] })
    }
  },
)

it('reports the approved package when its media cannot be probed', async () => {
  const { plan, review, video, resolve } = await setup()
  const package_sha256 = createHash('sha256').update(await readFile(plan)).digest('hex')
  await writeFile(review, JSON.stringify({ status: 'approved', package_sha256, video_path: video }))
  await rm(video)
  await expect(resolve()).resolves.toEqual({ kind: 'blocked', episode: 1, reason: 'media_unreadable', shots: [1] })
})

it('uses spoken lines, embedded audio and names from valid screenplay and bible entries', async () => {
  const { root, plan, review, config, video, resolve } = await setup()
  const document = { video_tasks: [{ shots: [1, 2, 3, 4, 5] }], shots: [
    { shot: 1, voice_type: 'dialogue', text: '回来了', speaker: ' 林晨 ', characters: [' 周南 ', ' ', 1] },
    { shot: 2, voice_type: 'action', text: '打开门', speaker: ' ' },
    { shot: 3, voice_type: 'vo', text: 4 },
    { shot: 4, voice_type: 'vo', text: '  ' },
    { shot: 5, voice_type: 'vo', text: '旁白' },
    { shot: 6, voice_type: 'dialogue', text: '另一镜' }, null,
  ] }
  const bytes = `\ufeff${JSON.stringify(document)}`
  const package_sha256 = createHash('sha256').update(bytes).digest('hex')
  const video_sha256 = createHash('sha256').update(await readFile(video)).digest('hex')
  await writeFile(plan, bytes)
  await writeFile(review, JSON.stringify({ status: 'approved', package_sha256, video_path: video, video_sha256, audio_path: ' ' }))
  await writeFile(config, JSON.stringify({ project_bible: {
    characters: [null, { name: '陈雨', aliases: ['小雨', 2] }, { name: '孟青', aliases: {} }],
  } }))
  const first = await resolve()
  expect(first).toMatchObject({ kind: 'ok', names: ['周南', '孟青', '小雨', '林晨', '陈雨'],
    shots: [{ shot: 1, audio: video, lines: ['回来了', '旁白'] }] })
  expect(await resolve()).toEqual(first)
  expect(JSON.parse(await readFile(localShotManifestPath(root, '01'), 'utf8'))).toEqual({
    shots: [{ shot: 1, package: 1, video, audio: video }],
  })
})

it.each([
  { config: {}, task: null, shots: [] },
  { config: { project_bible: {} }, task: {}, shots: undefined },
])('handles absent member lists and optional bible fields', async ({ config: bible, task, shots }) => {
  const { plan, review, config, video, resolve } = await setup()
  const bytes = JSON.stringify({ video_tasks: [task], shots })
  const package_sha256 = createHash('sha256').update(bytes).digest('hex')
  await writeFile(plan, bytes)
  await writeFile(review, JSON.stringify({ status: 'approved', package_sha256, video_path: video }))
  await writeFile(config, JSON.stringify(bible))
  await expect(resolve()).resolves.toMatchObject({ kind: 'ok', names: [], shots: [{ shot: 1, audio: video, lines: [] }] })
})
