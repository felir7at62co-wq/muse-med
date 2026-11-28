/** What the edit card reads of a short-drama project. */
import { lstat, mkdir, mkdtemp, readdir, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { addVersion, clipsOf, cutDirectory, ensureSource, listEpisodes, parseSrt, readVersions, shotsOf, shotVideos } from '../src/muse-cut-project.ts'

const SRT = '﻿1\r\n00:00:00,300 --> 00:00:02,200\r\n你以为我不敢吗\r\n\r\n2\r\n00:00:09,000 --> 00:01:11,5\r\n第一行\r\n第二行\r\n\r\nnot a cue\r\n\r\n3\r\n00:00:12,000 --> 00:00:13,000\r\n\r\n'

it('reads subtitle lines with their times, in order, and skips blocks without text', () => {
  expect(parseSrt(SRT)).toEqual([
    { id: 'c1', startMs: 300, endMs: 2200, text: '你以为我不敢吗' },
    { id: 'c2', startMs: 9000, endMs: 71500, text: '第一行\n第二行' },
  ])
  expect(parseSrt('')).toEqual([])
})

it('reads the clips of a timeline and refuses one without clips', () => {
  expect(clipsOf({ clips: [{ shot: 1, start_us: 0, duration_us: 10_080_000 }, { shot: 'x' }, { shot: 2, start_us: 1, duration_us: 0 }, { shot: 2, start_us: 10_080_000, duration_us: 4_000_000 }] }))
    .toEqual([{ shot: 1, durationUs: 10_080_000 }, { shot: 2, durationUs: 4_000_000 }])
  expect(() => clipsOf({ clips: [] })).toThrow(/no clips/)
  expect(() => clipsOf(null)).toThrow(/no clips/)
})

it('gives each authored shot its share of the real length of its package, and the whole length is kept', () => {
  const clips = [{ shot: 1, durationUs: 10_100_000 }, { shot: 2, durationUs: 5_000_000 }, { shot: 3, durationUs: 3_000_000 }]
  const matched = {
    shots: [
      { shot: 1, duration_seconds: 3 }, { shot: 2, duration_seconds: 3 }, { shot: 3, duration_seconds: 4 },
      { shot: 4, duration_seconds: 5 }, { shot: 5, duration_seconds: 0 },
    ],
    video_tasks: [{ shots: [1, 2, 3] }, { shots: [4] }, { shots: [5, 9] }],
  }
  const shots = shotsOf(clips, matched)
  expect(shots.map(shot => shot.id)).toEqual(['s1', 's2', 's3', 's4', 'p3'])
  expect(shots.slice(0, 3).reduce((sum, shot) => sum + shot.ms, 0)).toBe(10_100)
  expect(shots[0]?.ms).toBe(3030)
  expect(shots.map(shot => shot.package)).toEqual([1, 1, 1, 2, 3])
  expect(shots[3]?.ms).toBe(5000)
  expect(shots[4]?.ms).toBe(3000)
  expect(shotsOf(clips, undefined).map(shot => [shot.id, shot.ms, shot.package])).toEqual([['p1', 10_100, 1], ['p2', 5000, 2], ['p3', 3000, 3]])
})

/** A project with episode 1 finished, episode 2 only prepared, and episode 3 with a broken timeline. */
async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'muse-cut-project-'))
  for (const folder of ['editing', 'exports', 'matches', 'video/01', 'video/02']) await mkdir(join(root, folder), { recursive: true })
  const timeline = JSON.stringify({
    clips: [{ shot: 1, start_us: 0, duration_us: 7_000_000 }, { shot: 2, start_us: 7_000_000, duration_us: 6_000_000 }],
  })
  await writeFile(join(root, 'editing', '01-timeline.json'), timeline)
  await writeFile(join(root, 'editing', '02-timeline.json'), timeline)
  await writeFile(join(root, 'editing', '03-timeline.json'), '{"clips":[]}')
  await writeFile(join(root, 'editing', '01.srt'), SRT)
  await writeFile(join(root, 'matches', '01.matched.json'), JSON.stringify({ shots: [{ shot: 1, duration_seconds: 3 }, { shot: 2, duration_seconds: 4 }, { shot: 3, duration_seconds: 6 }], video_tasks: [{ shots: [1, 2] }, { shots: [3] }] }))
  await writeFile(join(root, 'video', '01', 'shot_001.mp4'), 'a')
  await writeFile(join(root, 'video', '01', 'shot_002.mp4'), 'b')
  for (const episode of ['01', '03']) await writeFile(join(root, 'exports', `${episode}.mp4`), 'finished')
  return root
}

it('lists the episodes with a timeline: finished ones in full, the rest as being made, a broken one with its reason', async () => {
  const root = await project()
  const calls: string[][] = []
  const episodes = await listEpisodes(root, async (args) => { calls.push([...args]); await writeFile(args.at(-1) ?? '', 'joined') })
  expect(episodes.map(episode => [episode.number, episode.state])).toEqual([[1, 'done'], [2, 'make'], [3, 'make']])
  const first = episodes[0]
  expect(first?.shots.map(shot => [shot.id, shot.ms])).toEqual([['s1', 3000], ['s2', 4000], ['s3', 6000]])
  expect(first?.cues).toHaveLength(2)
  expect(first?.source).toBe(join(cutDirectory(root, 1), 'source.mp4'))
  expect(await readFile(first?.source ?? '', 'utf8')).toBe('joined')
  expect(first?.cut).toBeUndefined()
  expect(episodes[1]?.problem).toBeUndefined()
  expect(episodes[2]?.problem).toMatch(/no clips/)
  expect(calls).toHaveLength(1)
  // The picture is made again only when a shot video is newer than it.
  await listEpisodes(root, async (args) => { calls.push([...args]) })
  expect(calls).toHaveLength(1)
  expect((await listEpisodes(root))[0]?.source).toBeUndefined()
  expect(await listEpisodes(join(root, 'nothing'))).toEqual([])
})

it('finds a shot video in the sources manifest when it was not copied into video/NN, and says which one is missing', async () => {
  const root = await project()
  await mkdir(join(root, 'media'), { recursive: true })
  await writeFile(join(root, 'media', 'p3.mp4'), 'c')
  await writeFile(join(root, 'editing', '02-sources.json'), JSON.stringify({ shots: [{ shot: 1, video: 'media/p3.mp4' }, { shot: 2, video: join(root, 'media', 'p3.mp4') }, { shot: 3, video: 'media/none.mp4' }] }))
  const clips = [{ shot: 1, durationUs: 1 }, { shot: 2, durationUs: 1 }]
  expect(await shotVideos(root, 2, clips)).toEqual([join(root, 'media', 'p3.mp4'), join(root, 'media', 'p3.mp4')])
  await expect(shotVideos(root, 2, [{ shot: 3, durationUs: 1 }])).rejects.toThrow(/shot 3 is missing/)
  await expect(shotVideos(root, 2, [{ shot: 8, durationUs: 1 }])).rejects.toThrow(/shot 8 is missing/)
  await expect(shotVideos(root, 5, [{ shot: 1, durationUs: 1 }])).rejects.toThrow(/shot 1 is missing/)
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  await writeFile(join(outside, 'x.mp4'), 'x')
  await writeFile(join(root, 'editing', '04-sources.json'), JSON.stringify({ shots: [{ shot: 1, video: join(outside, 'x.mp4') }] }))
  await expect(shotVideos(root, 4, [{ shot: 1, durationUs: 1 }])).rejects.toThrow(/outside the project/)
})

it('writes only below links it has checked: a folder or a file that is a link is not written through', async () => {
  const root = await project()
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  const videos = [join(root, 'video', '01', 'shot_001.mp4')]
  await mkdir(join(root, 'exports', 'cut'), { recursive: true })
  await symlink(outside, join(root, 'exports', 'cut', 'ep01'))
  await expect(ensureSource(root, 1, videos, async () => undefined)).rejects.toThrow(/link/)
  await expect(addVersion(root, 1, 'seg:s1', { src: '/p/a.mp4', ms: 1000 })).rejects.toThrow(/link/)
  expect(await readdir(outside)).toEqual([])
  await mkdir(cutDirectory(root, 2), { recursive: true })
  const target = join(outside, 'kept.json')
  await writeFile(target, '{}')
  await symlink(target, join(cutDirectory(root, 2), 'versions.json'))
  await addVersion(root, 2, 'seg:s1', { src: '/p/a.mp4', ms: 1000 })
  expect(await readFile(target, 'utf8')).toBe('{}')
  expect((await lstat(join(cutDirectory(root, 2), 'versions.json'))).isSymbolicLink()).toBe(false)
  expect(await readVersions(root, 2)).toEqual({ 'seg:s1': { src: '/p/a.mp4', ms: 1000 } })
})

it('joins by copying, codes again when a copy fails, escapes quotes in the list, and joins again when a shot video is newer', async () => {
  const root = await project()
  const videos = [join(root, 'video', '01', 'shot_001.mp4'), join(root, 'video', '01', "it's.mp4")]
  await writeFile(videos[1] ?? '', 'x')
  const seen: string[][] = []
  const target = await ensureSource(root, 1, videos, async (args) => {
    seen.push([...args])
    if (args.includes('copy')) throw new Error('cannot copy')
    await writeFile(args.at(-1) ?? '', 'coded')
  })
  expect(seen).toHaveLength(2)
  expect(seen[0]).toContain('copy')
  expect(seen[1]).toContain('libx264')
  expect(await readFile(join(cutDirectory(root, 1), 'source.txt'), 'utf8')).toContain(String.raw`it'\''s.mp4`)
  expect(await readFile(target, 'utf8')).toBe('coded')
  const later = new Date(Date.now() + 60_000)
  await utimes(videos[0] ?? '', later, later)
  await ensureSource(root, 1, videos, async (args) => { seen.push([...args]); await writeFile(args.at(-1) ?? '', 'again') })
  expect(await readFile(target, 'utf8')).toBe('again')
  expect((await stat(target)).isFile()).toBe(true)
})

it('keeps the versions of segments that were made again', async () => {
  const root = await project()
  expect(await readVersions(root, 1)).toEqual({})
  await addVersion(root, 1, 'seg:s3', { src: '/p/new.mp4', ms: 5000 })
  await addVersion(root, 1, 'seg:s1', { src: '/p/other.mp4', ms: 4100 })
  await writeFile(join(cutDirectory(root, 1), 'versions.json'), JSON.stringify({ 'seg:s3': { src: '/p/new.mp4', ms: 5000 }, bad: { src: 3 }, 'seg:s9': { src: '/p/x.mp4', ms: 0 } }))
  expect(await readVersions(root, 1)).toEqual({ 'seg:s3': { src: '/p/new.mp4', ms: 5000 } })
  await writeFile(join(cutDirectory(root, 1), 'versions.json'), '{')
  await expect(readVersions(root, 1)).rejects.toThrow()
})
