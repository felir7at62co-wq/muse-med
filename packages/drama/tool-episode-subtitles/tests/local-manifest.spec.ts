/** Local picks, package review compatibility and per-package refusals with synthetic files. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as renderer from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import { afterEach, expect, it, vi } from 'vitest'
import { HashCache } from '../src/hash-cache.ts'
import { resolveLocalEpisode } from '../src/shots.ts'
import { runEpisodeSubtitles } from '../src/tool.ts'
import { fakeRules, gateway, project, services, settings, toolkit } from './fixture.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), 'muse-picks-'))
  cleanups.push(() => rm(temp, { recursive: true, force: true }))
  const root = join(temp, 'project'), path = join(root, 'editing', '01-shots.json')
  await mkdir(join(root, 'editing'), { recursive: true })
  const media = async (video: string, text: string, shot: number) => {
    await writeFile(join(root, video), text)
    return { shot, package: shot, video, expected_video_sha256: sha(text), lines: [`对白${shot}`] }
  }
  const alternate = await media('first.mp4', 'VIDEO:2:first', 1)
  const one = await media('second.mp4', 'VIDEO:3:second', 1)
  const two = await media('third.mp4', 'VIDEO:4:third', 2)
  const save = async (shots: readonly unknown[], episode: number | string = 1) => {
    await writeFile(path, JSON.stringify({ episode, total_shots: 2, shots }))
  }
  const read = async () => {
    const hash = await HashCache.load(root)
    return await resolveLocalEpisode(root, 1, hash, hash.memoizeProbes(toolkit))
  }
  return { root, temp, path, one, two, alternate, save, read }
}

it('measures the picked take in package order, preserves authored rows and accepts separately bound audio', async () => {
  const f = await fixture()
  const sound = 'AUDIO:3:selected'
  await writeFile(join(f.root, 'audio.wav'), sound)
  await f.save([f.two, { ...f.one, audio: 'audio.wav', expected_audio_sha256: sha(sound) }], '01')
  const before = await readFile(f.path)
  expect(await f.read()).toMatchObject({ kind: 'ok', shots: [
    { shot: 1, lines: ['对白1'], audio: join(f.root, 'audio.wav'), window: { durationUs: 3_000_000 } },
    { shot: 2, lines: ['对白2'], audio: join(f.root, f.two.video), window: { durationUs: 4_000_000 } },
  ], clock: [{ video: join(f.root, f.one.video) }, { video: join(f.root, f.two.video) }] })
  expect(await readFile(f.path)).toEqual(before)
  await writeFile(join(f.root, 'audio.wav'), 'AUDIO:3:other')
  expect(await f.read()).toMatchObject({ reason: 'selection_changed', shots: [1] })
})

it('hashes each new pick once and rejects a replacement that retained every cached stat', async () => {
  const f = await fixture()
  await f.save([f.one, f.two])
  const file = join(f.root, f.one.video), stamp = 1_700_000_000
  await utimes(file, stamp, stamp)
  const cache = await HashCache.load(f.root)
  const digest = vi.spyOn(renderer, 'fileSha256')
  try {
    expect(await resolveLocalEpisode(f.root, 1, cache, cache.memoizeProbes(toolkit))).toMatchObject({ kind: 'ok' })
    expect(digest).toHaveBeenCalledTimes(2)
  } finally { digest.mockRestore() }
  await cache.save()

  const replacement = 'VIDEO:3:tamper'
  await writeFile(file, replacement)
  await utimes(file, stamp, stamp)
  const stale = await HashCache.load(f.root)
  expect(await Promise.all([stale.sha256(file), stale.sha256(file, undefined, 'verify'), stale.sha256(file)]))
    .toEqual([f.one.expected_video_sha256, sha(replacement), sha(replacement)])
  expect(await f.read()).toMatchObject({ reason: 'selection_changed', shots: [1] })
  await f.save([{ ...f.one, expected_video_sha256: sha(replacement) }, f.two])
  expect(await f.read()).toMatchObject({ kind: 'ok' })
})

it('identifies only the missing, replaced or unreadable package without falling back to another take', async () => {
  const f = await fixture()
  await f.save([f.one])
  expect(await f.read()).toMatchObject({ reason: 'selection_missing', shots: [2] })
  await f.save([f.one, f.two])
  await writeFile(join(f.root, f.one.video), 'VIDEO:3:tamper')
  expect(await f.read()).toMatchObject({ reason: 'selection_changed', shots: [1] })
  await rm(join(f.root, f.one.video))
  expect(await f.read()).toMatchObject({ reason: 'selection_missing', shots: [1] })
  await writeFile(join(f.root, f.two.video), 'unreadable')
  await f.save([f.alternate, { ...f.two, expected_video_sha256: sha('unreadable') }])
  expect(await f.read()).toMatchObject({ reason: 'media_unreadable', shots: [2] })
})

it('rejects cross-episode picks, wrong package numbers and unbound picture or sound', async () => {
  const f = await fixture()
  await f.save([f.one, f.two], 2)
  expect(await f.read()).toMatchObject({ reason: 'package_changed', shots: [1, 2] })
  for (const change of [{ package: 1 }, { expected_video_sha256: undefined }, { video: f.one.video },
    { audio: f.one.video }, { expected_audio_sha256: f.one.expected_video_sha256 }, { lines: [false] }, { status: 'rejected' }]) {
    await f.save([f.one, { ...f.two, ...change }])
    expect(await f.read()).toMatchObject({ reason: 'selection_changed', shots: [2] })
  }
})

it('keeps media and the selection itself inside the selected project', async () => {
  const f = await fixture()
  const outside = join(f.temp, 'foreign.mp4')
  await writeFile(outside, 'VIDEO:3:second')
  for (const video of [outside, '../foreign.mp4', 'https://example.invalid/foreign.mp4']) {
    await f.save([{ ...f.one, video }, f.two])
    expect(await f.read()).toMatchObject({ reason: 'selection_changed', shots: [1] })
  }
})

it.skipIf(process.platform === 'win32')('refuses a linked file with identical bytes outside the project', async () => {
  const f = await fixture()
  const outside = join(f.temp, 'foreign.mp4')
  await writeFile(outside, 'VIDEO:3:second')
  await symlink(outside, join(f.root, 'link.mp4'))
  await f.save([{ ...f.one, video: 'link.mp4' }, f.two])
  expect(await f.read()).toMatchObject({ reason: 'selection_changed', shots: [1] })
})

it('does not let a local selection replace a locked plan or stand in for a removed plan', async () => {
  const f = await fixture()
  await f.save([f.one, f.two])
  const before = await readFile(f.path)
  await mkdir(join(f.root, 'reviews'))
  await writeFile(join(f.root, 'reviews', 'ep01-p02.json'), JSON.stringify({ status: 'rejected' }))
  expect(await f.read()).toMatchObject({ reason: 'package_missing', shots: [2] })
  await mkdir(join(f.root, 'episode_packages', '01'), { recursive: true })
  await writeFile(join(f.root, 'episode_packages', '01', 'package.json'), JSON.stringify({ episode: '01', video_tasks: [{}, {}] }))
  expect(await f.read()).toMatchObject({ reason: 'selection_changed', shots: [1, 2] })
  expect(await readFile(f.path)).toEqual(before)
})

it('continues reading and updating legacy approvals, rejecting a review from another package', async () => {
  const f = await project(2)
  cleanups.push(f.cleanup)
  const read = async () => await resolveLocalEpisode(f.root, 1, await HashCache.load(f.root), toolkit)
  expect(await read()).toMatchObject({ kind: 'ok', shots: [{ lines: [f.lines[0]] }, { lines: [f.lines[1]] }] })
  const file = join(f.root, 'editing', '01-shots.json'), before = await readFile(file)
  await f.regenerate(2, '换一条')
  expect(await read()).toMatchObject({ kind: 'ok' })
  expect(await readFile(file)).not.toEqual(before)
  const review = join(f.root, 'reviews', 'ep01-p02.json')
  const row = JSON.parse(await readFile(review, 'utf8')) as Record<string, unknown>
  await writeFile(review, JSON.stringify({ ...row, package: 1 }))
  expect(await read()).toMatchObject({ reason: 'selection_changed', shots: [2] })
  await rm(join(f.root, 'episode_packages', '01', 'package.json'))
  expect(await read()).toMatchObject({ reason: 'package_missing' })
})

it.each(['audio', 'video', 'reselect', 'missing'] as const)('keeps prior subtitles when %s changes during correction', async (change) => {
  const f = await fixture()
  const editing = join(f.root, 'editing'), audio = 'voice.wav', srt = join(editing, '01.srt')
  const original = 'AUDIO:3:A', replacement = 'AUDIO:3:B'
  const selected = { ...f.one, audio, expected_audio_sha256: sha(original) }
  await writeFile(join(f.root, audio), original)
  await f.save([selected, f.two])
  const transcripts = join(f.root, 'transcript', 'shots')
  await mkdir(transcripts, { recursive: true })
  for (const hash of [sha(original), f.two.expected_video_sha256]) {
    await writeFile(join(transcripts, `${hash}.json`), JSON.stringify({ version: 1, audio_sha256: hash, samples: 48_000,
      pack: { sha256: hash, receipt: 'fixture', offset_samples: 0 }, silent: false,
      words: [{ text: '旧音', start: 0.2, end: 1.4, seg: 1 }], flags: [] }))
  }
  await writeFile(srt, '手改字幕')
  const clock = renderer.subtitleClockPath(srt)
  await writeFile(clock, '原回执')
  const originals = await readdir(editing)
  const g = gateway(f.root, new Map()), rules = fakeRules()
  const result = await runEpisodeSubtitles({ source: 'local', project: f.root, episodes: [1] }, settings,
    services(g.account, { digest: () => rules.digest(), run: async (requests) => {
      const corrected = await rules.run(requests)
      if (change === 'audio') {
        await writeFile(join(f.root, audio), replacement)
        await f.save([{ ...selected, expected_audio_sha256: sha(replacement) }, f.two])
      } else if (change === 'video') {
        await writeFile(join(f.root, f.one.video), 'VIDEO:3:tamper')
        await f.save([{ ...selected, expected_video_sha256: sha('VIDEO:3:tamper') }, f.two])
      } else if (change === 'reselect') {
        await writeFile(join(f.root, f.alternate.video), 'VIDEO:3:second')
        await f.save([{ ...selected, video: f.alternate.video }, f.two])
      } else await rm(join(f.root, audio))
      return corrected
    } }))
  const actual = { status: result.status, text: await readFile(srt, 'utf8'), clock: await readFile(clock, 'utf8') }
  expect(actual).toEqual({ status: 'blocked', text: '手改字幕', clock: '原回执' })
  const reason = change === 'missing' ? 'selection_missing' : 'selection_changed'
  expect(result).toMatchObject({ blocked: [{ episode: 1, reason, shots: [1] }] })
  expect(result).not.toHaveProperty('next')
  expect(await readdir(editing)).toEqual(originals)
  expect(await readdir(join(f.root, 'subtitles'))).toEqual([])
  expect(g.submits).toEqual([])
})
