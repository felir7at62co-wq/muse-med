/** A project folder linked to a video project: the card reads its episodes from the gateway, shot by shot, and copies finished clips in. */
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  clipDownloader, linkedEpisodes, linkedVideoProject, linkVideoProject, packagesOfShots, partOf, VIDEO_PROJECT_LINK,
  type VideoProjectReader,
} from '../src/muse-cut-video-project.ts'

const P = 'pj_0123456789abcdef', E1 = 'ep_00000000000000e1', E2 = 'ep_00000000000000e2'
const sh = (n: number) => `sh_00000000000000${String(n).padStart(2, '0')}`
const cl = (name: string) => `cl_00000000000000${name}`
type ClipState = 'queued' | 'running' | 'done' | 'failed' | 'uncertain'
const clip = (id: string, shots: string[], state: ClipState, reason?: string) =>
  ({ id, shots, state, ...reason === undefined ? {} : { reason } })
const project = async () => await realpath(await mkdtemp(join(tmpdir(), 'muse-cut-linked-')))

// Shots 1–2 are one clip being made; 3 shows its chosen clip; 4 has a newer failed try over its chosen clip; 5 has nothing yet.
const making = clip(cl('a1'), [sh(1), sh(2)], 'running'), made = clip(cl('b1'), [sh(3)], 'done'), old = clip(cl('c1'), [sh(4)], 'done')
const shots = [
  { id: sh(1), seconds: 2, chosen: null, latest: making },
  { id: sh(2), seconds: 1.5, chosen: null, latest: making },
  { id: sh(3), seconds: 3, chosen: made, latest: made },
  { id: sh(4), seconds: 4, chosen: old, latest: clip(cl('c2'), [sh(4)], 'failed', '内容审核没过') },
  { id: sh(5), seconds: 2.5, chosen: null, latest: null },
]

function reader(): VideoProjectReader & { media: ReturnType<typeof vi.fn> } {
  return {
    project: async () => ({ id: P, episodes: [{ id: E2, number: 2 }, { id: E1, number: 1 }] }),
    episode: async (id: string) => {
      if (id === E2) throw new Error('网关没回')
      return { id, number: 1, shots }
    },
    media: vi.fn(async (id: string) => ({ url: `https://tos.example/${id}.mp4?sig=1` })),
  }
}

it('links a folder to a video project and reads the link back; a wrong id or a broken file is no link', async () => {
  const root = await project()
  expect(await linkedVideoProject(root)).toBeUndefined()
  await expect(linkVideoProject(root, '../x')).rejects.toThrow('视频项目编号不对')
  await linkVideoProject(root, P)
  expect(await linkedVideoProject(root)).toBe(P)
  await writeFile(join(root, VIDEO_PROJECT_LINK), '{not json')
  expect(await linkedVideoProject(root)).toBeUndefined()
})

it('groups shots by the clip they show: one being made wins, then the chosen finished one, then the newest try', () => {
  expect(packagesOfShots(shots).map(group => [group.cover?.id ?? null, group.shots.map(shot => shot.id)])).toEqual([
    [cl('a1'), [sh(1), sh(2)]], [cl('b1'), [sh(3)]], [cl('c1'), [sh(4)]], [null, [sh(5)]],
  ])
  expect(packagesOfShots([{ ...shots[3]!, chosen: null }])[0]?.cover?.state).toBe('failed')
})

it('keeps the chosen completed clip while a new version of that shot is being made', () => {
  const chosen = clip(cl('d1'), [sh(4)], 'done')
  const pending = clip(cl('d2'), [sh(4)], 'running')
  const row = { id: sh(4), seconds: 4, chosen, latest: pending }
  expect(packagesOfShots([row])[0]?.cover?.id).toBe(chosen.id)
  expect(packagesOfShots([{ ...row, chosen: null }])[0]?.cover?.id).toBe(pending.id)
})

it('lists the episodes in order shot by shot, copies a finished clip in once, and lists an unreadable episode with why', async () => {
  const root = await project()
  const source = reader()
  const download = vi.fn(async (url: string, path: string) => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, url) })
  const listed = await linkedEpisodes(root, P, { reader: source, download, measure: async () => 3100 })
  expect(listed.map(episode => [episode.number, episode.state, episode.byShot, episode.problem])).toEqual([[1, 'make', true, undefined], [2, 'make', true, '网关没回']])
  const first = listed[0]!
  const rows = first.packages?.map(item =>
    [item.package, item.name, item.status, item.reason, item.ms, item.shots.map(shot => [shot.id, shot.ms])])
  expect(rows).toEqual([
    [1, '镜头 1–2', 'making', undefined, undefined, [[sh(1), 2000], [sh(2), 1500]]],
    [2, '镜头 3', 'ready', undefined, 3100, [[sh(3), 3000]]],
    [3, '镜头 4', 'ready', undefined, 3100, [[sh(4), 4000]]],
    [4, '镜头 5', 'waiting', undefined, undefined, [[sh(5), 2500]]],
  ])
  const copied = join(root, 'exports', 'cut', 'ep01', 'clips', `${cl('b1')}.mp4`)
  expect(first.packages?.[1]?.video).toBe(copied)
  expect(first.packages?.[1]?.clipId).toBe(cl('b1'))
  expect(await readFile(copied, 'utf8')).toBe(`https://tos.example/${cl('b1')}.mp4?sig=1`)
  expect(first.shots.map(shot => shot.package)).toEqual([1, 1, 2, 3, 4])
  await linkedEpisodes(root, P, { reader: source, download })
  expect(download).toHaveBeenCalledTimes(2)
  const unsigned = await linkedEpisodes(await project(), P, { reader: source })
  expect(unsigned[0]?.packages?.[1]?.status).toBe('media-unavailable')
})

it('copies a signed link at most once in full, and refuses a failed or oversized answer', async () => {
  const root = await project()
  const path = join(root, 'exports', 'cut', 'ep01', 'clips', 'x.mp4')
  const answer = (body: BodyInit | null, init: ResponseInit) => vi.fn(async () => new Response(body, init))
  await clipDownloader(root, answer(new Uint8Array([1, 2, 3]), { status: 200 }))('https://tos.example/x', path)
  expect([...await readFile(path)]).toEqual([1, 2, 3])
  await expect(clipDownloader(root, answer('no', { status: 403 }))('https://tos.example/x', join(root, 'y.mp4'))).rejects.toThrow('片子下载失败（403）')
  await expect(clipDownloader(root, answer('x', { status: 200, headers: { 'content-length': String(600 * 1024 * 1024) } }))('https://tos.example/x', join(root, 'z.mp4')))
    .rejects.toThrow('片子太大')
  await expect(clipDownloader(root, answer(new Uint8Array(), { status: 200 }))('https://tos.example/x', join(root, 'w.mp4'))).rejects.toThrow('片子大小不对')
})

it('a clip some of whose shots were made again plays only its stretch for the shots it still covers', () => {
  const planned = new Map([[sh(1), 2000], [sh(2), 1500], [sh(3), 3000]])
  const wide = { id: cl('d1'), shots: [sh(1), sh(2), sh(3)], state: 'done' as const, shot_seconds: [2, 1.5, 3] }
  const group = (...numbers: number[]) =>
    numbers.map(n => ({ id: sh(n), seconds: (planned.get(sh(n)) ?? 0) / 1000, chosen: wide, latest: wide }))
  expect(partOf(wide, group(1), 13_000)).toEqual({ ms: 13_000, part: { fromMs: 0, ms: 4000 } })
  expect(partOf(wide, group(2, 3), 13_000)).toEqual({ ms: 13_000, part: { fromMs: 4000, ms: 9000 } })
  expect(partOf(wide, group(2), undefined)).toEqual({ ms: 6500, part: { fromMs: 2000, ms: 1500 } })
  expect(partOf(wide, group(1, 2, 3), 13_000)).toBeUndefined()
})

it('keeps only the correct source ranges when shots are reordered or a middle shot is deleted', () => {
  const cover = { id: cl('d2'), shots: [sh(1), sh(2), sh(3)], state: 'done' as const, shot_seconds: [2, 2, 2] }
  const row = (n: number) => ({ id: sh(n), seconds: n === 1 ? 3 : 2, chosen: cover, latest: cover })
  const ranges = (order: number[]) => packagesOfShots(order.map(row)).map(group => partOf(cover, group.shots, 6000)?.part)
  expect(ranges([3, 2, 1])).toEqual([{ fromMs: 4000, ms: 2000 }, { fromMs: 2000, ms: 2000 }, { fromMs: 0, ms: 2000 }])
  expect(ranges([1, 3])).toEqual([{ fromMs: 0, ms: 2000 }, { fromMs: 4000, ms: 2000 }])
})

it('refuses a partial range when the saved legacy clip has no source durations', async () => {
  const root = await project()
  const legacy = clip(cl('d3'), [sh(1), sh(2), sh(3)], 'done')
  const keptShot = { id: sh(3), seconds: 2, chosen: legacy, latest: legacy }
  const source = reader()
  const listed = await linkedEpisodes(root, P, { reader: { ...source,
    episode: async id => ({ id, number: 1, shots: [keptShot] }) }, download: async () => {}, measure: async () => 6000 })
  expect(listed[0]?.packages?.[0]).toMatchObject({ status: 'media-unavailable', reason: '成片缺少对应镜头的时间信息' })
  expect(listed[0]?.packages?.[0]?.video).toBeUndefined()
})

it('shows that a finished Jubian clip has no playable file instead of showing it as generating', async () => {
  const root = await project()
  const source = reader()
  source.media.mockResolvedValue({ jubian: { task_id: '12' } })
  const download = vi.fn<() => Promise<void>>()
  const first = (await linkedEpisodes(root, P, { reader: source, download }))[0]
  expect(first?.packages?.[1]).toMatchObject({ status: 'media-unavailable', reason: '成片已完成，暂未取得可播放文件' })
  expect(download).not.toHaveBeenCalled()
})
