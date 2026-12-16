import { expect, it, vi } from 'vitest'
import { ShotVersionChooser, shotVersionMedia, shotVersions, streamShotVersion } from '../src/muse-cut-versions.ts'

const P = 'pj_0000000000000001', E = 'ep_0000000000000001', S = 'sh_0000000000000001', OTHER = 'sh_0000000000000002'
const OLD = 'cl_0000000000000001', NEW = 'cl_0000000000000002', PENDING = 'cl_0000000000000003'
const row = (id: string, state = 'done', shots = [S], seconds: number | null = 4) => ({ id, project_id: P, episode_id: E, shots, state, seconds })
function reader() {
  const shots = [{ id: S, chosen: { id: OLD }, latest: { id: NEW } }, { id: OTHER, chosen: null, latest: null }]
  return {
    project: vi.fn(async () => ({ id: P, episodes: [{ id: E, number: 1 }] })),
    episode: vi.fn(async () => ({ id: E, number: 1, shots })),
    clips: vi.fn(async () => ({ clips: [row(NEW), row(OLD), row(PENDING, 'running')] })),
    media: vi.fn(async () => ({ url: 'https://example.invalid/synthetic.mp4' })),
    choose: vi.fn(async (shot: string, clip: string) => ({ id: shot, project_id: P, episode_id: E, chosen_clip: clip })),
  }
}

it('lists only the linked shot’s genuine versions without choosing or reading media', async () => {
  const source = reader()
  const result = await shotVersions(source, P, E, S)
  expect(result.chosenId).toBe(OLD)
  expect(result.versions).toEqual([
    { id: NEW, state: 'done', chosen: false, restorable: true, window: { fromMs: 0, toMs: 4000 } },
    { id: OLD, state: 'done', chosen: true, restorable: true, window: { fromMs: 0, toMs: 4000 } },
    { id: PENDING, state: 'running', chosen: false, restorable: false, window: null },
  ])
  expect(source.choose).not.toHaveBeenCalled()
  expect(source.media).not.toHaveBeenCalled()
  expect(await shotVersionMedia(source, result, NEW)).toEqual({ url: 'https://example.invalid/synthetic.mp4', window: { fromMs: 0, toMs: 4000 } })
  expect(source.choose).not.toHaveBeenCalled()
})

it('rejects wrong project, episode, shot, version membership and unplayable versions before writing', async () => {
  const source = reader(), chooser = new ShotVersionChooser()
  await expect(shotVersions(source, 'pj_0000000000000009', E, S)).rejects.toThrow()
  await expect(shotVersions(source, P, 'ep_0000000000000009', S)).rejects.toThrow()
  await expect(shotVersions(source, P, E, 'sh_0000000000000009')).rejects.toThrow()
  source.clips.mockResolvedValueOnce({ clips: [row(NEW, 'done', [OTHER])] })
  await expect(chooser.choose(source, P, E, S, NEW, OLD)).rejects.toThrow(/不一致/u)
  await expect(chooser.choose(source, P, E, S, PENDING, OLD)).rejects.toThrow(/不能预览/u)
  source.media.mockResolvedValueOnce({ jubian: { task_id: 'not-a-video' } } as never)
  await expect(chooser.choose(source, P, E, S, NEW, OLD)).rejects.toThrow(/不能播放/u)
  await expect(chooser.choose(source, P, E, S, NEW, 'cl_0000000000000009')).rejects.toThrow(/已变化/u)
  expect(source.choose).not.toHaveBeenCalled()
})

it('chooses only the requested shot once, rejects a simultaneous click and does not reselect an already chosen version', async () => {
  const source = reader(), chooser = new ShotVersionChooser()
  let finish!: (value: { id: string; project_id: string; episode_id: string; chosen_clip: string }) => void
  source.choose.mockImplementationOnce(async () => await new Promise((resolve) => { finish = resolve }))
  const pending = chooser.choose(source, P, E, S, NEW, OLD)
  await vi.waitFor(() => expect(source.choose).toHaveBeenCalledTimes(1))
  await expect(chooser.choose(source, P, E, S, NEW, OLD)).rejects.toThrow(/正在采用/u)
  finish({ id: S, project_id: P, episode_id: E, chosen_clip: NEW })
  expect(await pending).toEqual({ changed: true, previousId: OLD })
  expect(source.choose).toHaveBeenCalledWith(S, NEW, undefined)
  expect(await chooser.choose(source, P, E, S, OLD, OLD)).toEqual({ changed: false })
  expect(source.choose).toHaveBeenCalledTimes(1)
})

it('does not invent a range for an older multi-shot clip whose timing is unavailable', async () => {
  const source = reader()
  source.clips.mockResolvedValueOnce({ clips: [row(NEW, 'done', [S, OTHER], 6)] })
  const result = await shotVersions(source, P, E, S)
  expect(result.versions[0]?.window).toBeNull()
  await expect(shotVersionMedia(source, result, NEW)).rejects.toThrow(/不能预览/u)
  expect(source.choose).not.toHaveBeenCalled()
})


it('streams a preview through the existing gateway without choosing or saving a version', async () => {
  const source = reader()
  const versions = await shotVersions(source, P, E, S)
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(new Uint8Array([2, 3]), {
    status: 206, headers: { 'content-type': 'video/mp4', 'content-length': '2', 'content-range': 'bytes 1-2/4' },
  }))
  const result = await streamShotVersion(source, versions, NEW, new Request('http://local/preview', { headers: { range: 'bytes=1-2' } }), fetcher)
  expect([...new Uint8Array(await result.arrayBuffer())]).toEqual([2, 3])
  expect(result.status).toBe(206)
  expect(result.headers.get('content-range')).toBe('bytes 1-2/4')
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', headers: { range: 'bytes=1-2' } })
  expect(source.choose).not.toHaveBeenCalled()
  await expect(streamShotVersion(source, versions, NEW, new Request('http://local/preview', { headers: { range: 'bytes=0-1,4-5' } }), fetcher)).rejects.toThrow(/范围/u)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('refuses a missing range response or an oversized preview without changing the chosen clip', async () => {
  const source = reader(), versions = await shotVersions(source, P, E, S)
  const ignored = vi.fn(async () => new Response('not a range', { status: 200 }))
  await expect(streamShotVersion(source, versions, NEW, new Request('http://local/preview', { headers: { range: 'bytes=1-2' } }), ignored)).rejects.toThrow(/不能播放/u)
  const oversized = vi.fn(async () => new Response('x', { headers: { 'content-length': String(600 * 1024 * 1024) } }))
  await expect(streamShotVersion(source, versions, NEW, new Request('http://local/preview'), oversized)).rejects.toThrow(/大小/u)
  expect(source.choose).not.toHaveBeenCalled()
})


it('uses recorded shot durations for a multi-shot latest clip and refuses an unconfirmed choose response', async () => {
  const source = reader(), chooser = new ShotVersionChooser()
  source.episode.mockResolvedValue({ id: E, number: 1, shots: [
    { id: S, chosen: { id: OLD }, latest: { id: NEW, shot_seconds: [2, 3] } },
    { id: OTHER, chosen: null, latest: null },
  ] } as never)
  source.clips.mockResolvedValue({ clips: [row(NEW, 'done', [S, OTHER], 10), row(OLD)] })
  expect((await shotVersions(source, P, E, S)).versions[0]?.window).toEqual({ fromMs: 0, toMs: 4000 })
  source.choose.mockResolvedValueOnce({ id: S, project_id: P, episode_id: E, chosen_clip: OLD })
  await expect(chooser.choose(source, P, E, S, NEW, OLD)).rejects.toThrow(/未能核实/u)
  expect(source.choose).toHaveBeenCalledTimes(1)
})

it('can restore a multi-shot original after it is neither current nor latest when its recorded allocation is available', async () => {
  const source = reader(), chooser = new ShotVersionChooser()
  let picked = OLD
  source.episode.mockImplementation(async () => ({ id: E, number: 1, shots: [
    { id: S, chosen: { id: picked, shot_seconds: picked === OLD ? [2, 3] : undefined }, latest: { id: NEW } },
    { id: OTHER, chosen: { id: OLD }, latest: { id: OLD } },
  ] }) as never)
  source.clips.mockResolvedValue({ clips: [row(NEW), { ...row(OLD, 'done', [S, OTHER], 5), shot_seconds: [2, 3] }] } as never)
  source.choose.mockImplementation(async (shot, clip) => {
    picked = clip
    return { id: shot, project_id: P, episode_id: E, chosen_clip: clip }
  })
  expect(await chooser.choose(source, P, E, S, NEW, OLD)).toEqual({ changed: true, previousId: OLD })
  const old = (await shotVersions(source, P, E, S)).versions.find(item => item.id === OLD)
  expect(old?.window).toEqual({ fromMs: 0, toMs: 2000 })
  expect(old?.restorable).toBe(true)
  expect(await chooser.choose(source, P, E, S, OLD, NEW)).toEqual({ changed: true, previousId: NEW })
  expect(source.choose.mock.calls.map(call => call.slice(0, 2))).toEqual([[S, NEW], [S, OLD]])
})

it('keeps a multi-shot original when an older gateway cannot provide its saved allocation', async () => {
  const source = reader(), chooser = new ShotVersionChooser()
  source.episode.mockResolvedValue({ id: E, number: 1, shots: [
    { id: S, chosen: { id: OLD, shot_seconds: [2, 3] }, latest: { id: NEW } },
    { id: OTHER, chosen: { id: OLD }, latest: { id: OLD } },
  ] } as never)
  source.clips.mockResolvedValue({ clips: [row(NEW), row(OLD, 'done', [S, OTHER], 5)] } as never)
  const old = (await shotVersions(source, P, E, S)).versions.find(item => item.id === OLD)
  expect(old?.window).toEqual({ fromMs: 0, toMs: 2000 })
  expect(old?.restorable).toBe(false)
  await expect(chooser.choose(source, P, E, S, NEW, OLD)).rejects.toThrow(/无法安全撤销/u)
  expect(source.choose).not.toHaveBeenCalled()
})
