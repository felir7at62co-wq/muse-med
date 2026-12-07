/** What the edit card reads of a short-drama project. */
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { MediaRunError } from '../src/muse-cut-run.ts'
import { addVersion, clipsOf, concatInstruction, cutDirectory, ensureSource, listEpisodes, parseSrt, readVersions, shotsOf, shotVideos, type RunFfmpeg } from '../src/muse-cut-project.ts'

/** A folder of the test's own for what ffmpeg writes first, outside the project as the host's is. */
const privateBase = await mkdtemp(join(tmpdir(), 'muse-cut-staging-'))
const maker = (run: RunFfmpeg) => ({ run, privateBase })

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
  const episodes = await listEpisodes(root, maker(async (args) => { calls.push([...args]); await writeFile(args.at(-1) ?? '', 'joined') }))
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
  await listEpisodes(root, maker(async (args) => { calls.push([...args]) }))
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
  const real = await realpath(root)
  expect(await shotVideos(root, 2, clips)).toEqual([join(real, 'media', 'p3.mp4'), join(real, 'media', 'p3.mp4')])
  await expect(shotVideos(root, 2, [{ shot: 3, durationUs: 1 }])).rejects.toThrow(/shot 3 is missing/)
  await expect(shotVideos(root, 2, [{ shot: 8, durationUs: 1 }])).rejects.toThrow(/shot 8 is missing/)
  await expect(shotVideos(root, 5, [{ shot: 1, durationUs: 1 }])).rejects.toThrow(/shot 1 is missing/)
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  await writeFile(join(outside, 'x.mp4'), 'x')
  await writeFile(join(root, 'editing', '04-sources.json'), JSON.stringify({ shots: [{ shot: 1, video: join(outside, 'x.mp4') }] }))
  await expect(shotVideos(root, 4, [{ shot: 1, durationUs: 1 }])).rejects.toThrow(/不是项目里的视频文件/)
  // A copied shot video is checked as well: a link in video/NN to a file outside is refused.
  await mkdir(join(root, 'video', '06'), { recursive: true })
  await symlink(join(outside, 'x.mp4'), join(root, 'video', '06', 'shot_001.mp4'))
  await expect(shotVideos(root, 6, [{ shot: 1, durationUs: 1 }])).rejects.toThrow(/不是项目里的视频文件/)
})

// Windows cannot create this filename. The concat parser rejection is tested on every platform below.
it.skipIf(process.platform === 'win32')('lists an episode whose shot video name holds a line break as not ready, rather than joining it', async () => {
  const root = await project()
  const calls: string[][] = []
  // The manifest names a file whose name would add an instruction of its own to the join list; the copied shot videos are gone, so
  // the manifest is what the episode reads.
  await rm(join(root, 'video', '01', 'shot_001.mp4'))
  await rm(join(root, 'video', '01', 'shot_002.mp4'))
  await writeFile(join(root, 'editing', '01-sources.json'), JSON.stringify({ shots: [
    { shot: 1, video: 'media/take\nA.mp4' },
    { shot: 2, video: 'media/take\nA.mp4' },
  ] }))
  await mkdir(join(root, 'media'), { recursive: true })
  await writeFile(join(root, 'media', 'take\nA.mp4'), 'x')
  const episodes = await listEpisodes(root, maker(async (args) => { calls.push([...args]) }))
  expect(episodes[0]?.state).toBe('make')
  expect(episodes[0]?.problem).toMatch(/换行或 NUL/u)
  expect(calls).toHaveLength(0)
})

it('writes only below links it has checked: a folder or a file that is a link is not written through', async () => {
  const root = await project()
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  const videos = [join(root, 'video', '01', 'shot_001.mp4')]
  await mkdir(join(root, 'exports', 'cut'), { recursive: true })
  await symlink(outside, join(root, 'exports', 'cut', 'ep01'))
  await expect(ensureSource(root, 1, videos, maker(async (args) => { await writeFile(args.at(-1) ?? '', 'joined') }))).rejects.toThrow(/link/)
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
  // The project folder itself replaced by a link after it was resolved: nothing is written through it.
  const moved = await mkdtemp(join(tmpdir(), 'muse-cut-moved-'))
  const alias = join(moved, 'project')
  await symlink(outside, alias)
  await expect(addVersion(alias, 1, 'seg:s1', { src: '/p/a.mp4', ms: 1000 })).rejects.toThrow(/link/)
  expect(await readdir(outside)).toEqual(['kept.json'])
})

it('joins by copying, codes again when a copy fails, escapes quotes in the list, and joins again when a shot video is newer', async () => {
  const root = await project()
  const videos = [join(root, 'video', '01', 'shot_001.mp4'), join(root, 'video', '01', "it's.mp4")]
  await writeFile(videos[1] ?? '', 'x')
  const seen: string[][] = []
  const lists: string[] = []
  const target = await ensureSource(root, 1, videos, maker(async (args) => {
    seen.push([...args])
    lists.push(await readFile(args[args.indexOf('-i') + 1] ?? '', 'utf8'))
    if (args.includes('copy')) throw new Error('cannot copy')
    await writeFile(args.at(-1) ?? '', 'coded')
  }))
  expect(seen).toHaveLength(2)
  expect(seen[0]).toContain('copy')
  expect(seen[1]).toContain('libx264')
  expect(lists[0]).toContain(String.raw`it'\''s.mp4`)
  expect(await readFile(target, 'utf8')).toBe('coded')
  // ffmpeg reads only mp4 or mov files from the disk, and its list and output are in the host's folder: none of it stays in the project.
  for (const args of seen) {
    expect(args.slice(3, 9)).toEqual(['-protocol_whitelist', 'file', '-format_whitelist', 'concat,mov', '-f', 'concat'])
    expect(args[args.indexOf('-i') + 1]?.startsWith(privateBase)).toBe(true)
    expect(args.at(-1)?.startsWith(privateBase)).toBe(true)
  }
  expect(await readdir(cutDirectory(root, 1))).toEqual(['source.identity', 'source.mp4'])
  expect(await readdir(privateBase)).toEqual([])
  const later = new Date(Date.now() + 60_000)
  await utimes(videos[0] ?? '', later, later)
  await ensureSource(root, 1, videos, maker(async (args) => { seen.push([...args]); await writeFile(args.at(-1) ?? '', 'again') }))
  expect(await readFile(target, 'utf8')).toBe('again')
  expect((await stat(target)).isFile()).toBe(true)
})

it('rebuilds the episode preview when its selected shot changes to an older file', async () => {
  const root = await project()
  const shot = join(root, 'video', '01', 'shot_001.mp4')
  const replacement = join(root, 'video', '01', 'earlier.mp4')
  await writeFile(replacement, 'replacement')
  const earlier = new Date('2020-01-01')
  await utimes(replacement, earlier, earlier)
  const lists: string[] = []
  const sourceMaker = maker(async (args) => {
    const list = await readFile(args[args.indexOf('-i') + 1] ?? '', 'utf8')
    lists.push(list)
    await writeFile(args.at(-1) ?? '', list)
  })
  const [original] = await listEpisodes(root, sourceMaker)
  expect(original?.source).toBeDefined()
  expect(lists[0]).toContain('shot_001.mp4')
  await rm(shot)
  await writeFile(join(root, 'editing', '01-sources.json'), JSON.stringify({ shots: [
    { shot: 1, video: 'video/01/earlier.mp4' },
  ] }))
  const [changed] = await listEpisodes(root, sourceMaker)
  expect(changed?.source).toBe(original?.source)
  expect(await readFile(changed?.source ?? '', 'utf8')).toContain('earlier.mp4')
  await listEpisodes(root, sourceMaker)
  expect(lists).toHaveLength(2)
})

it('writes a Windows path with forward slashes and keeps a backslash that is part of a POSIX name', () => {
  expect(concatInstruction('C:\\short\\shot_001.mp4')).toBe("file 'C:/short/shot_001.mp4'")
  // A backslash is not a separator outside Windows; rewriting it would name a file the project never had.
  expect(concatInstruction('/p/a\\b.mp4')).toBe("file '/p/a\\b.mp4'")
})

it('refuses a shot video whose name holds a line break, rather than let the list gain an instruction of its own', async () => {
  expect(concatInstruction('/p/video/01/shot_001.mp4')).toBe("file '/p/video/01/shot_001.mp4'")
  for (const path of ['/p/a\nb.mp4', '/p/a\rb.mp4', '/p/a\0b.mp4', "/p/ok.mp4\nfile '/etc/hosts'"]) {
    expect(() => concatInstruction(path), JSON.stringify(path)).toThrow(/换行或 NUL/u)
  }
  const root = await project()
  const runs: string[][] = []
  const bad = join(root, 'video', '01', "shot\nfile '/etc/hosts'.mp4")
  await expect(ensureSource(root, 1, [bad], maker(async (args) => { runs.push([...args]) }))).rejects.toThrow(/换行或 NUL/u)
  expect(runs).toHaveLength(0)
  expect(await lstat(join(cutDirectory(root, 1), 'source.mp4')).then(() => true, () => false)).toBe(false)
})

it('does not code the picture again when the copy was stopped or ran out of time', async () => {
  const root = await project()
  const videos = [join(root, 'video', '01', 'shot_001.mp4')]
  for (const code of ['MUSE_CUT_MEDIA_STOPPED', 'MUSE_CUT_MEDIA_TIMEOUT'] as const) {
    const seen: string[][] = []
    await expect(ensureSource(root, 1, videos, maker(async (args) => { seen.push([...args]); throw new MediaRunError('stopped', code) }))).rejects.toThrow('stopped')
    expect(seen).toHaveLength(1)
  }
})

it('a link in the place of the joined picture is not taken for it: the picture is made, and replaces the link', async () => {
  const root = await project()
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  await writeFile(join(outside, 'big.mp4'), 'not the picture')
  await mkdir(cutDirectory(root, 1), { recursive: true })
  await symlink(join(outside, 'big.mp4'), join(cutDirectory(root, 1), 'source.mp4'))
  const target = await ensureSource(root, 1, [join(root, 'video', '01', 'shot_001.mp4')], maker(async (args) => { await writeFile(args.at(-1) ?? '', 'joined') }))
  expect((await lstat(target)).isSymbolicLink()).toBe(false)
  expect(await readFile(target, 'utf8')).toBe('joined')
  expect(await readFile(join(outside, 'big.mp4'), 'utf8')).toBe('not the picture')
})

it('stops listing when its signal fires, and a broken episode does not hide the stop', async () => {
  const root = await project()
  const stop = new AbortController()
  const listing = listEpisodes(root, maker(async () => { stop.abort(new Error('unloaded')); throw new MediaRunError('stopped', 'MUSE_CUT_MEDIA_STOPPED') }), stop.signal)
  await expect(listing).rejects.toThrow()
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

it('lists an episode that is not made yet from its production plan: each package waiting, being made, or arrived with its length', async () => {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'muse-cut-plan-')))
  try {
    await mkdir(join(project, 'episode_packages', '02'), { recursive: true })
    await mkdir(join(project, 'matches'), { recursive: true })
    await mkdir(join(project, 'media', 'ep02'), { recursive: true })
    await mkdir(join(project, 'video_tasks'), { recursive: true })
    await writeFile(join(project, 'episode_packages', '02', 'package.json'), JSON.stringify({ video_tasks: [
      { index: 1, name: 'EP02-P1', shots: [1, 2], requested_duration: 8, storyboard_id: 41 },
      { index: 2, name: 'EP02-P2', shots: [3], requested_duration: 5, storyboard_id: 42 },
      { index: 3, shots: [4, 5], requested_duration: 10, storyboard_id: 43 },
    ] }))
    await writeFile(join(project, 'matches', '02.matched.json'), JSON.stringify({ shots: [{ shot: 1, duration_seconds: 3 }, { shot: 2, duration_seconds: 5 }, { shot: 3, duration_seconds: 5 }] }))
    await writeFile(join(project, 'media', 'ep02', 'p1-clean.mp4'), 'video')
    await writeFile(join(project, 'video_tasks', 'storyboard-42-abc123def456.storyboard-native.prepared.json'), '{}')
    const measured: string[] = []
    const [episode] = await listEpisodes(project, undefined, undefined, async (file) => { measured.push(file); return 8200 })
    expect(episode?.state).toBe('make')
    expect(episode?.packages?.map(item => [item.package, item.name, item.status, item.ms])).toEqual([
      [1, 'EP02-P1', 'ready', 8200], [2, 'EP02-P2', 'making', undefined], [3, 'EP02-P3', 'waiting', undefined],
    ])
    expect(episode?.packages?.[0]?.video).toBe(join(project, 'media', 'ep02', 'p1-clean.mp4'))
    expect(episode?.shots.map(shot => [shot.id, shot.ms, shot.package])).toEqual([['s1', 3000, 1], ['s2', 5000, 1], ['s3', 5000, 2], ['s4', 5000, 3], ['s5', 5000, 3]])
    expect(measured).toEqual([join(project, 'media', 'ep02', 'p1-clean.mp4')])
  } finally { await rm(project, { recursive: true, force: true }) }
})

it('says where each package stands from 剧变\'s newest generation record of its storyboard, when the records are known', async () => {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'muse-cut-status-')))
  try {
    await mkdir(join(project, 'episode_packages', '01'), { recursive: true })
    await mkdir(join(project, 'video_tasks'), { recursive: true })
    await writeFile(join(project, 'episode_packages', '01', 'package.json'), JSON.stringify({ video_tasks: [1, 2, 3, 4, 5].map(index => ({ index, shots: [index], requested_duration: 5, storyboard_id: 70 + index })) }))
    await writeFile(join(project, 'video_tasks', 'storyboard-75-0123456789ab.storyboard-native.prepared.json'), '{}')
    const generation = [
      { storyboardId: 71, state: 'queued' as const }, { storyboardId: 72, state: 'failed' as const, reason: 'provider operation failed' },
      { storyboardId: 72, state: 'done' as const }, { storyboardId: 73, state: 'unconfirmed' as const, reason: 'watch expired' }, { storyboardId: 74, state: 'done' as const },
    ]
    const [episode] = await listEpisodes(project, undefined, undefined, undefined, generation)
    expect(episode?.packages?.map(item => [item.package, item.status, item.reason])).toEqual([
      [1, 'queued', undefined], [2, 'failed', 'provider operation failed'], [3, 'unconfirmed', 'watch expired'], [4, 'making', undefined], [5, 'waiting', undefined],
    ])
  } finally { await rm(project, { recursive: true, force: true }) }
})
