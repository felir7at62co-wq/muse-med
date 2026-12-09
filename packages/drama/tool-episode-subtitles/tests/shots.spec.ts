/** Subtitle inputs bind each shot to active approval, selected media and the locked script. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { HashCache } from '../src/hash-cache.ts'
import { resolveLocalEpisode } from '../src/shots.ts'
import { project, toolkit } from './fixture.ts'

async function fixture(shots = 1) {
  const f = await project(shots)
  onTestFinished(f.cleanup)
  const plan = join(f.root, 'episode_packages', '01', 'package.json')
  const readReview = async (pack: number) => {
    const path = join(f.root, 'reviews', `ep01-p${String(pack).padStart(2, '0')}.json`)
    const value = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    return { path, value }
  }
  const updateReview = async (pack: number, updates: Record<string, unknown>) => {
    const { path, value } = await readReview(pack)
    await writeFile(path, JSON.stringify({ ...value, ...updates }))
  }
  const resolve = async () => {
    const hash = await HashCache.load(f.root)
    return await resolveLocalEpisode(f.root, 1, hash, hash.memoizeProbes(toolkit))
  }
  return { ...f, plan, readReview, updateReview, resolve }
}

it.each([{}, { video_tasks: [] }, { video_tasks: {} }])('blocks an episode without locked tasks: %j', async (plan) => {
  const f = await fixture()
  await writeFile(f.plan, JSON.stringify(plan))
  await expect(f.resolve()).resolves.toMatchObject({ kind: 'blocked', reason: 'package_missing' })
})

it('reports an invalid package document and filesystem read errors distinctly', async () => {
  const f = await fixture()
  await writeFile(f.plan, '[]')
  await expect(f.resolve()).rejects.toThrow('不是 JSON 对象')
  await rm(f.plan)
  await mkdir(f.plan)
  await expect(f.resolve()).rejects.toMatchObject({ code: 'EISDIR' })
})

it.each([{ status: 'rejected' }, { video_path: null }, { video_path: ' ' }])('requires a named approved selection: %j', async (review) => {
  const f = await fixture()
  await f.updateReview(1, review)
  await expect(f.resolve()).resolves.toMatchObject({ kind: 'blocked', reason: 'selection_missing', shots: [1] })
})

it('distinguishes a stale plan from changed, missing or unreadable selected media', async () => {
  const f = await fixture()
  const { value: approval } = await f.readReview(1)
  await f.updateReview(1, { package_sha256: 'a'.repeat(64) })
  await expect(f.resolve()).resolves.toMatchObject({ kind: 'blocked', reason: 'package_changed', shots: [1] })
  await f.updateReview(1, { ...approval, video_sha256: 'a'.repeat(64) })
  await expect(f.resolve()).resolves.toMatchObject({ kind: 'blocked', reason: 'selection_changed', shots: [1] })
  await f.updateReview(1, { ...approval, video_path: join(f.root, 'missing.mp4') })
  await expect(f.resolve()).resolves.toMatchObject({ kind: 'blocked', reason: 'selection_changed', shots: [1] })

  const video = join(f.root, 'invalid-duration.mp4')
  await writeFile(video, 'VIDEO:invalid:unreadable')
  await f.updateReview(1, { ...approval, video_path: video, video_sha256: null })
  await expect(f.resolve()).resolves.toMatchObject({ kind: 'blocked', reason: 'media_unreadable', shots: [1] })
  const directory = join(f.root, 'not-a-video')
  await mkdir(directory)
  await f.updateReview(1, { ...approval, video_path: directory })
  await expect(f.resolve()).rejects.toMatchObject({ code: 'EISDIR' })
})

it('uses approved absolute paths, embedded sound and only usable names and voiced lines', async () => {
  const f = await fixture(3)
  const bytes = JSON.stringify({ video_tasks: [{ shots: [1, 2, 3, 4, 5] }, null, {}], shots: [false,
    { shot: 1, voice_type: 'dialogue', text: '你好', speaker: ' 林晨 ', characters: [' 小林 ', '', 1] },
    { shot: 2, voice_type: 'ambience', text: '雨声', speaker: 1 }, { shot: 3, voice_type: 'vo', text: 5 },
    { shot: 4, voice_type: 'dialogue', text: ' ' }, { shot: 5, voice_type: 'vo', text: '我回来了' },
    { shot: 6, voice_type: 'vo', text: '别的镜头' }],
  })
  const package_sha256 = createHash('sha256').update(bytes).digest('hex')
  await writeFile(f.plan, bytes)
  const original = (await f.readReview(1)).value.video_path
  if (typeof original !== 'string') throw new Error('Expected a video selection')
  const video = join(f.root, original)
  await f.updateReview(1, { package_sha256, video_path: video, audio_path: ' ', audio_sha256: null })
  await f.updateReview(2, { package_sha256 })
  await f.updateReview(3, { package_sha256 })
  await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ project_bible: { characters: [null,
    { name: '店长', aliases: ['陈姐', 5] }, { name: '阿姨' }, { name: 4, aliases: 'invalid' }],
  } }))
  await expect(f.resolve()).resolves.toMatchObject({ kind: 'ok', names: ['小林', '店长', '林晨', '阿姨', '陈姐'],
    shots: [{ shot: 1, audio: video, lines: ['你好', '我回来了'] }, { shot: 2, lines: [] }, { shot: 3, lines: [] }],
  })
})

it.each([{}, { project_bible: { characters: {} } }])('ignores absent cast names in project config: %j', async (config) => {
  const f = await fixture()
  await writeFile(join(f.root, 'project_config.json'), JSON.stringify(config))
  await expect(f.resolve()).resolves.toMatchObject({ kind: 'ok', names: ['林晨'] })
})
