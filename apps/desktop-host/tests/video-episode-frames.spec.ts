/** Per-episode frame-observation states read from a source-video folder and durable observation reports. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import type {} from '@deepseek-ai/dsh-fs'
import { afterEach, expect, it } from 'vitest'
import { videoEpisodeFrames, videoEpisodeNumber } from '../src/video-episode-frames.ts'

const cleanups: (() => Promise<unknown>)[] = []
const signal = new AbortController().signal
const limits = { videoEpisodeMaxFiles: 100, videoEpisodeMaxReports: 100, videoEpisodeMaxReportBytes: 1024 * 1024,
  videoEpisodeReportAncestors: 3, videoEpisodeTeamRecordMaxGapSeconds: 5, videoEpisodeTeamRecordTailSeconds: 5 }

afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'video-episode-frames-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mkdir(join(root, 'videos', 'extra'), { recursive: true })
  await mkdir(join(root, '.muse', 'video-observations'), { recursive: true })
  for (const name of ['剧 001.mp4', '剧 002.mp4', '剧 003.mp4', '剧 004.mp4', 'extra/剧 005.mov', '剧 006.mp4', '剧 006.mkv', 'notes.txt']) {
    await writeFile(join(root, 'videos', name), name)
  }
  async function report(name: string, video: string,
    options: { complete?: boolean; recorded?: number; version?: string; episode?: string } = {}) {
    const target = await ctx.fs.resolve(join(root, 'videos', video), { cwd: root, signal })
    const version = options.version ?? (await ctx.fs.stat(target, signal))?.version
    const frames = ['F00001', 'F00002'].map((id, index) => ({ id, time: index,
      ...index < (options.recorded ?? 2) ? { observation: { visible: `${video} 第${index + 1}帧：人物伸手`, change: '无' } } : {} }))
    await writeFile(join(root, '.muse', 'video-observations', name), JSON.stringify({ id: name, path: target.displayPath,
      episode: options.episode ?? video, source_version: version, scan_complete: options.complete ?? true, frames }, null, 2))
  }
  return { root, ctx, report }
}

it('reads episode numbers before a separate trailing version tag', () => {
  expect(videoEpisodeNumber('万物有声鉴宝天骄 014.mp4')).toBe(14)
  expect(videoEpisodeNumber('episode-0034.mp4')).toBe(34)
  expect(videoEpisodeNumber('预告.mp4')).toBeUndefined()
  expect(videoEpisodeNumber('n01-v2.mp4')).toBe(1)
  expect(videoEpisodeNumber('剧 0014_V03.MOV')).toBe(14)
  expect(videoEpisodeNumber('clip-v2.mp4')).toBeUndefined()
  expect(videoEpisodeNumber('clip.mp4')).toBeUndefined()
  expect(videoEpisodeNumber('TV2.mp4')).toBe(2)
})

it('requires a current explicit report label for an unnumbered source, even with a single file and a team record', async () => {
  const f = await fixture()
  await mkdir(join(f.root, 'videos', 'raw', 'frames'), { recursive: true })
  await writeFile(join(f.root, 'videos', 'raw', 'clip.mp4'), 'one')
  await writeFile(join(f.root, 'videos', 'raw', 'frames', '第1集-逐帧记录.md'), '时长 3 秒\n| 时间 | 画面 |\n|---|---|\n| 0 | 开场 |')
  const frames = async () => (await videoEpisodeFrames(f.ctx.fs, f.root, 'videos/raw', [1], limits, signal)).episodes[0]
  expect(await frames()).toEqual({ episode: 1, state: 'no_video' })
  await f.report('default.json', 'raw/clip.mp4')
  await f.report('range.json', 'raw/clip.mp4', { episode: '第1集与第2集' })
  await f.report('stale.json', 'raw/clip.mp4', { episode: '第1集', version: 'previous' })
  await f.report('elsewhere.json', '剧 001.mp4', { episode: '1' })
  expect(await frames()).toEqual({ episode: 1, state: 'no_video' })
  await f.report('current.json', 'raw/clip.mp4', { episode: 'EP01', recorded: 1 })
  expect(await frames()).toMatchObject({ episode: 1, state: 'incomplete', recorded: 1 })
  await f.report('complete.json', 'raw/clip.mp4', { episode: '第一集' })
  expect(await frames()).toMatchObject({ episode: 1, state: 'complete', recorded: 2 })
  await writeFile(join(f.root, 'videos', 'raw', 'clip.mp4'), 'different source bytes')
  expect(await frames()).toEqual({ episode: 1, state: 'no_video' })
})

it('uses the manuscript heading number for Chinese digits and leaves an uncertain label unassigned', async () => {
  const f = await fixture()
  await mkdir(join(f.root, 'videos', 'raw'))
  await writeFile(join(f.root, 'videos', 'raw', 'clip.mp4'), 'one')
  await f.report('unclear.json', 'raw/clip.mp4', { episode: '第一百二集' })
  const states = async () => (await videoEpisodeFrames(f.ctx.fs, f.root, 'videos/raw', [2, 102], limits, signal))
    .episodes.map(episode => episode.state)
  expect(await states()).toEqual(['no_video', 'no_video'])
  await f.report('explicit.json', 'raw/clip.mp4', { episode: '第一〇二集' })
  expect(await states()).toEqual(['no_video', 'complete'])
})

it('keeps competing files and contradictory current labels ambiguous, including labels outside the requested set', async () => {
  const f = await fixture()
  const states = async () => (await videoEpisodeFrames(f.ctx.fs, f.root, 'videos', [1, 7, 8], limits, signal))
    .episodes.map(episode => episode.state)
  for (const name of ['a', 'b']) {
    await writeFile(join(f.root, 'videos', name + '.mp4'), name)
    await f.report(name + '.json', name + '.mp4', { episode: '7' })
  }
  await writeFile(join(f.root, 'videos', 'c.mp4'), 'c')
  await f.report('c.json', 'c.mp4', { episode: '8' })
  await f.report('c-old.json', 'c.mp4', { episode: '9', version: 'previous' })
  expect(await states()).toEqual(['not_viewed', 'ambiguous_video', 'complete'])
  await f.report('c-other.json', 'c.mp4', { episode: '9' })
  await f.report('a-other.json', 'a.mp4', { episode: '1' })
  expect(await states()).toEqual(['ambiguous_video', 'ambiguous_video', 'ambiguous_video'])
})

it('keeps a version suffix out of the episode index and rejects an explicit label that contradicts the file', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'videos', 'n07-v8.mp4'), 'revised')
  const states = async () => (await videoEpisodeFrames(f.ctx.fs, f.root, 'videos', [7, 8], limits, signal))
    .episodes.map(episode => episode.state)
  await f.report('version.json', 'n07-v8.mp4')
  expect(await states()).toEqual(['complete', 'no_video'])
  await f.report('conflict.json', 'n07-v8.mp4', { episode: '8' })
  expect(await states()).toEqual(['ambiguous_video', 'ambiguous_video'])
  expect((await videoEpisodeFrames(f.ctx.fs, f.root, 'videos', [8], limits, signal)).episodes)
    .toEqual([{ episode: 8, state: 'ambiguous_video' }])
})

it('classifies complete, incomplete, stale, unviewed, missing and ambiguous episodes', async () => {
  const f = await fixture()
  await f.report('a.json', '剧 001.mp4')
  await f.report('b.json', '剧 002.mp4', { recorded: 1 })
  await f.report('c.json', '剧 003.mp4', { version: 'older-version' })
  await f.report('d.json', 'extra/剧 005.mov', { complete: false })
  const result = await videoEpisodeFrames(f.ctx.fs, f.root, 'videos', [1, 2, 3, 4, 5, 6, 7], limits, signal)
  expect(result.videos).toBe(7)
  expect(result.episodes.map(episode => [episode.episode, episode.state, episode.frames, episode.recorded])).toEqual([
    [1, 'complete', 2, 2], [2, 'incomplete', 2, 1], [3, 'stale', undefined, undefined], [4, 'not_viewed', undefined, undefined],
    [5, 'incomplete', 2, 2], [6, 'ambiguous_video', undefined, undefined], [7, 'no_video', undefined, undefined]])
})

it('prefers a complete current report over an older incomplete one for the same video', async () => {
  const f = await fixture()
  await f.report('old.json', '剧 001.mp4', { recorded: 0, complete: false })
  await f.report('new.json', '剧 001.mp4')
  expect((await videoEpisodeFrames(f.ctx.fs, f.root, 'videos', [1], limits, signal)).episodes[0]?.state).toBe('complete')
})

it('fails instead of truncating when the folder or report count exceeds its bound', async () => {
  const f = await fixture()
  await f.report('a.json', '剧 001.mp4')
  await expect(videoEpisodeFrames(f.ctx.fs, f.root, 'videos', [1], { ...limits, videoEpisodeMaxFiles: 3 }, signal))
    .rejects.toThrow('VIDEO_EPISODE_SOURCE_LIMIT')
  await expect(videoEpisodeFrames(f.ctx.fs, f.root, 'videos', [1], { ...limits, videoEpisodeMaxReports: 0 }, signal))
    .rejects.toThrow('VIDEO_EPISODE_REPORT_LIMIT')
  await expect(videoEpisodeFrames(f.ctx.fs, f.root, 'missing', [1], limits, signal)).rejects.toThrow('VIDEO_EPISODE_SOURCE_DIR')
})

it('finds the one folder whose name differs from the written one only in punctuation or spaces', async () => {
  const f = await fixture()
  await mkdir(join(f.root, '红果_婚礼上，爸妈捡着垃圾来了'))
  await writeFile(join(f.root, '红果_婚礼上，爸妈捡着垃圾来了', '剧 012.mp4'), 'video')
  const found = await videoEpisodeFrames(f.ctx.fs, f.root, join(f.root, '红果_婚礼上爸妈捡着垃圾来了'), [12], limits, signal)
  expect(found.video_dir.endsWith('红果_婚礼上，爸妈捡着垃圾来了')).toBe(true)
  expect(found.episodes[0]).toMatchObject({ episode: 12, state: 'not_viewed' })
  await mkdir(join(f.root, '红果_婚礼上, 爸妈捡着垃圾来了'))
  await expect(videoEpisodeFrames(f.ctx.fs, f.root, join(f.root, '红果_婚礼上爸妈捡着垃圾来了'), [12], limits, signal))
    .rejects.toThrow('名称相近的目录有 2 个')
})

it('counts a report kept beside the drama by a sub-agent working in another workspace, whatever path form it wrote', async () => {
  const f = await fixture()
  const drama = join(f.root, '转写生产', '剧-7600000000000000001')
  await mkdir(join(drama, '原片'), { recursive: true })
  await mkdir(join(drama, '.muse', 'video-observations'), { recursive: true })
  await mkdir(join(f.root, '别处', '.muse', 'video-observations'), { recursive: true })
  for (const n of [1, 2, 3]) await writeFile(join(drama, '原片', `000${n}.mp4`), `video ${n}`)
  const write = async (folder: string, name: string, path: string, video: string) => {
    const version = (await f.ctx.fs.stat(await f.ctx.fs.resolve(join(drama, '原片', video), { cwd: f.root, signal }), signal))?.version
    await writeFile(join(folder, '.muse', 'video-observations', name), JSON.stringify({ id: name, path, episode: video,
      source_version: version, scan_complete: true, frames: [{ id: 'F00001', time: 0, observation: { visible: '人物走进门' } }] }))
  }
  // Episode 1 by absolute path and episode 2 by a path relative to the sub-agent's workspace (the drama folder).
  await write(drama, 'sub-1.json', join(drama, '原片', '0001.mp4'), '0001.mp4')
  await write(drama, 'sub-2.json', join('原片', '0002.mp4'), '0002.mp4')
  // A report in an unrelated workspace does not count.
  await write(join(f.root, '别处'), 'other-3.json', join(drama, '原片', '0003.mp4'), '0003.mp4')
  const elsewhere = await mkdtemp(join(tmpdir(), 'video-episode-frames-session-'))
  cleanups.push(() => rm(elsewhere, { recursive: true, force: true }))
  const states = async (options = limits) => (await videoEpisodeFrames(f.ctx.fs, elsewhere, join(drama, '原片'), [1, 2, 3], options, signal))
    .episodes.map(episode => [episode.episode, episode.state])
  expect(await states()).toEqual([[1, 'complete'], [2, 'complete'], [3, 'not_viewed']])
  // Without parent folders only the source folder itself and the Session workspace are read.
  expect(await states({ ...limits, videoEpisodeReportAncestors: 0 })).toEqual([[1, 'not_viewed'], [2, 'not_viewed'], [3, 'not_viewed']])
})

it('takes a team frame record beside the drama as frame evidence when its times cover the video, and says why not', async () => {
  const f = await fixture()
  const drama = join(f.root, '转写生产', '剧-7600000000000000002')
  await mkdir(join(drama, '原片'), { recursive: true })
  await mkdir(join(drama, 'frames'), { recursive: true })
  for (const n of [1, 2, 3, 4]) await writeFile(join(drama, '原片', `000${n}.mp4`), `video ${n}`)
  const record = (video: string, times: string[]) => [`- 来源：原片/${video}，时长 10 秒`, '', '| 时间码 | 画面 |', '|---|---|',
    ...times.map(time => `| ${time} | 画面 |`)].join('\n')
  await writeFile(join(drama, 'frames', '第1集-逐帧记录.md'), record('0001.mp4', ['00:00', '00:04', '00:08']))
  await writeFile(join(drama, 'frames', '0002-逐帧记录.md'), record('0002.mp4', ['00:00', '00:02']))
  // A record naming another video is not this episode's.
  await writeFile(join(drama, 'frames', '第3集-逐帧记录.md'), record('0009.mp4', ['00:00', '00:04', '00:08']))
  const result = await videoEpisodeFrames(f.ctx.fs, f.root, join(drama, '原片'), [1, 2, 3, 4], limits, signal)
  const pick = ({ episode, state, evidence, note, frames, recorded }: typeof result.episodes[number]) =>
    ({ episode, state, evidence, note, frames, recorded })
  expect(result.episodes.map(pick)).toEqual([
    { episode: 1, state: 'complete', evidence: 'team_record', note: undefined, frames: 3, recorded: 3 },
    { episode: 2, state: 'incomplete', evidence: 'team_record', note: '团队逐帧记录最后一帧在 2 秒，片长 10 秒', frames: 2, recorded: 2 },
    { episode: 3, state: 'not_viewed', evidence: undefined, note: undefined, frames: undefined, recorded: undefined },
    { episode: 4, state: 'not_viewed', evidence: undefined, note: undefined, frames: undefined, recorded: undefined },
  ])
})

it('keeps a complete video_inspect report over a team record for the same episode', async () => {
  const f = await fixture()
  await mkdir(join(f.root, 'frames'), { recursive: true })
  await writeFile(join(f.root, 'frames', '第1集-逐帧记录.md'), '- 来源：剧 001.mp4，时长 3 秒\n\n| 时间 | 画面 |\n|---|---|\n| 0 | 画面 |\n| 2 | 画面 |')
  await f.report('a.json', '剧 001.mp4')
  const [first] = (await videoEpisodeFrames(f.ctx.fs, f.root, 'videos', [1], limits, signal)).episodes
  expect(first).toMatchObject({ episode: 1, state: 'complete', frames: 2, recorded: 2 })
  expect(first?.evidence).toBeUndefined()
})

it('uses the path in the parsed report to decide which episode it describes', async () => {
  const f = await fixture()
  const source = join(f.root, 'source')
  const reportFolder = join(f.root, '.muse', 'video-observations')
  await mkdir(source)
  await mkdir(reportFolder, { recursive: true })
  const first = join(source, 'episode-1.mp4')
  const second = join(source, 'episode-2.mp4')
  await writeFile(first, 'first episode')
  await writeFile(second, 'second episode')
  const info = await f.ctx.fs.stat(await f.ctx.fs.resolve(first, { cwd: f.root, signal }), signal)
  expect(info).toBeDefined()
  await writeFile(join(reportFolder, 'outside-report.json'), JSON.stringify({
    note: { path: first },
    path: second,
    source_version: info?.version,
    scan_complete: true,
    frames: [{ id: 'F00001', observation: { visible: '一扇门' } }],
  }))

  const result = await videoEpisodeFrames(f.ctx.fs, f.root, source, [1, 2], limits, signal)
  expect(result.episodes.map(entry => entry.state)).toEqual(['not_viewed', 'stale'])
})
