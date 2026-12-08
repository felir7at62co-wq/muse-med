/** One episode's cards reconcile with local downloads by receipt, never by file name. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { reconcileEpisodeDownloads, resolveEpisodeDownloadOptions } from '../src/episode-downloads.ts'
import { videoMethod } from '../src/methods.ts'
import { readVideoSources, resolveVideoSourceOptions } from '../src/video-sources.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, readdir: vi.fn(fs.readdir) }
})

vi.mock(import('../src/video-sources.ts'), async (importOriginal) => {
  const sources = await importOriginal()
  return { ...sources, readVideoSources: vi.fn(sources.readVideoSources) }
})

type Row = Record<string, unknown>
const SCRIPT = 5542, EPISODE = 46737
const CARDS: Record<number, string> = { 101: 'EP01-P01', 102: 'EP01-P02', 103: 'EP01-P03', 104: 'EP01-P04', 105: 'EP01-P05' }
const URLS: Record<number, string> = { 101: 'https://media.example/a.mp4', 102: 'https://media.example/b.mp4',
  103: 'https://media.example/c.mp4', 105: 'https://media.example/e.mp4' }
/** Card 103's result was upscaled later: the provider keeps the original in tosVideoUrl and the new file in lastTosVideoUrl. */
const UPSCALED: Record<number, string> = { 103: 'https://media.example/c-1080p.mp4' }

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

function fixture({ unnamed, pending }: { unnamed?: number; pending?: number } = {}) {
  const calls: { method: string; path: string }[] = []
  const client = new JubianClient({ credential: async () => 'fixture-token', fetch: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const path = url.pathname.replace('/prod-api', '') + url.search
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Row : undefined
    calls.push({ method: String(init?.method), path })
    let data: unknown
    const card = /^\/aigc\/storyboard\/(?:byStoryboard\/)?(\d+)$/u.exec(path)
    const task = /^\/admin\/aigc\/video\/task\/(\d+)$/u.exec(path)
    if (path.startsWith('/aigc/storyboard/list?')) {
      data = { total: 6, rows: [...Object.entries(CARDS).map(([id, name]) => ({ id: Number(id), scriptId: SCRIPT,
        episodeId: EPISODE, storyboardName: Number(id) === unnamed ? '' : name })),
      { id: 201, scriptId: SCRIPT, episodeId: 46738, storyboardName: 'EP02-P01' }] }
    } else if (card !== null && path.includes('/byStoryboard/')) {
      const id = Number(card[1])
      data = URLS[id] === undefined ? { total: 0, rows: [] } : [{ id: id * 10, scriptId: SCRIPT, storyboardId: id,
        taskType: 1, taskStatus: id === pending ? 'processing' : 'succeeded' }]
    } else if (card !== null) {
      data = { id: Number(card[1]), scriptId: SCRIPT }
    } else if (task !== null) {
      const id = Number(task[1])
      data = { id, scriptId: SCRIPT, storyboardId: id / 10, taskType: 1, taskStatus: id / 10 === pending ? 'processing' : 'succeeded' }
    } else if (path.startsWith('/admin/aigc/video/task/sub/list?')) {
      const id = Number(body?.aigcVideoTaskId), storyboard = id / 10
      data = { total: 1, rows: [{ id: id + 1, aigcVideoTaskId: id, scriptId: SCRIPT, storyboardId: storyboard,
        taskStatus: storyboard === pending ? 'processing' : 'succeeded',
        modelId: 'doubao-seedance-2.5', resolution: '480p', resultList: [{ firstResultId: id + 2, tosVideoUrl: URLS[storyboard],
          ...UPSCALED[storyboard] === undefined ? {} : { lastTosVideoUrl: UPSCALED[storyboard], lastTaskType: 20,
            lastResultStatus: 'succeeded', hdCount: 1 } }] }] }
    } else if (path.startsWith('/admin/aigc/video/task/list?')) {
      data = { total: 0, rows: [] }
    } else throw new Error(`Unexpected fixture read: ${path}`)
    return new Response(JSON.stringify({ code: 200, data }))
  } })
  return { client, calls }
}

let root = ''
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'episode-downloads-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

/** Save a file with the receipt `jubian_media download resume=true` writes beside it. */
async function saved(folder: string, name: string, url: string, content = Buffer.from(name)): Promise<string> {
  await mkdir(folder, { recursive: true })
  const path = join(folder, name), source = sha(url)
  await writeFile(path, content)
  await writeFile(`${path}.jubian-video-${source.slice(0, 16)}.json`, JSON.stringify({ version: 1, source_sha256: source, kind: 'video',
    path, media_type: 'video/mp4', bytes: content.byteLength, sha256: `sha256:${sha(content)}` }))
  return path
}

describe('per-episode download reconciliation', () => {
  it('counts cards by receipt and source, lists missing, changed, unclaimed and misnamed files', async () => {
    const first = await saved(join(root, 'EP01'), 'ep1_p1.mp4', URLS[101]!)
    const changed = await saved(root, 'EP01-P02.mp4', URLS[102]!)
    await writeFile(changed, 'altered after download')
    const misnamed = await saved(join(root, 'EP01', 'retake'), '第五包.mp4', URLS[105]!)
    const stray = await saved(root, 'EP01-P03.mp4', 'https://media.example/other-episode.mp4')
    const { client, calls } = fixture()
    const result = await reconcileEpisodeDownloads(client, { script_id: SCRIPT, episode_id: EPISODE, download_dir: root },
      resolveVideoSourceOptions(), resolveEpisodeDownloadOptions())
    expect(result).toMatchObject({
      complete: true,
      summary: { cards: 5, cards_checked: 5, downloaded: 2, verified_files: 2, earlier_only: [], not_downloaded: [103], changed: [102],
        no_source: [104], unknown: [], unmatched_receipts: 1, name_mismatches: 1, unassigned_project_cards: 0 },
      cards: [
        { storyboard_id: 101, status: 'downloaded', current_downloaded: true,
          sources: [{ task_id: 1010, subtask_id: 1011, first_result_id: 1012, downloaded: true, current_downloaded: true }],
          files: [{ path: first, file: 'verified', name_matches_card: true, task_id: 1010, subtask_id: 1011, first_result_id: 1012,
            version: 'current' }] },
        { storyboard_id: 102, status: 'changed', files: [{ path: changed, file: 'changed' }] },
        { storyboard_id: 103, status: 'not_downloaded', files: [] },
        { storyboard_id: 104, status: 'no_source', sources: [] },
        { storyboard_id: 105, status: 'downloaded', files: [{ path: misnamed, name_matches_card: false }] },
      ],
      unmatched_receipts: [{ path: stray, file: 'verified' }],
      name_mismatches: [{ storyboard_id: 105, card_name: 'EP01-P05', path: misnamed, resolution: 'associated_by_receipt' }],
    })
    // The file named like card 103 does not count for it: its receipt names another source.
    expect(calls.every(call => call.method === 'GET' || call.path.startsWith('/admin/aigc/video/task/sub/list?'))).toBe(true)
    expect(calls.some(call => call.path.includes('/storyboard/201') || call.path.includes('/byStoryboard/201'))).toBe(false)
  })

  it('names the result behind each file and whether it is the result\'s current file or one a later upscale replaced', async () => {
    const reconcile = async () => await reconcileEpisodeDownloads(fixture().client,
      { script_id: SCRIPT, episode_id: EPISODE, download_dir: root }, resolveVideoSourceOptions(), resolveEpisodeDownloadOptions())
    const earlier = await saved(root, 'EP01-P03-480p.mp4', URLS[103]!)
    expect(await reconcile()).toMatchObject({
      summary: { downloaded: 1, earlier_only: [103], not_downloaded: [101, 102, 105] },
      cards: [{}, {}, { storyboard_id: 103, status: 'downloaded', current_downloaded: false,
        sources: [{ task_id: 1030, subtask_id: 1031, first_result_id: 1032, downloaded: true, current_downloaded: false }],
        files: [{ path: earlier, file: 'verified', task_id: 1030, subtask_id: 1031, first_result_id: 1032, version: 'earlier' }] }, {}, {}],
    })
    const current = await saved(root, 'EP01-P03-1080p.mp4', UPSCALED[103]!)
    expect(await reconcile()).toMatchObject({
      summary: { downloaded: 1, earlier_only: [] },
      cards: [{}, {}, { storyboard_id: 103, current_downloaded: true,
        sources: [{ downloaded: true, current_downloaded: true }],
        files: [{ path: current, version: 'current' }, { path: earlier, version: 'earlier' }] }, {}, {}],
    })
  })

  it('reports a bounded scan and an unchecked card instead of absence', async () => {
    await saved(join(root, 'a', 'b'), 'ep1_p1.mp4', URLS[101]!)
    await saved(root, 'ep1_p2.mp4', URLS[102]!)
    const result = await reconcileEpisodeDownloads(fixture().client, { script_id: SCRIPT, episode_id: EPISODE, download_dir: root },
      resolveVideoSourceOptions(), { cardLimit: 2, scanEntryLimit: 100, scanDepth: 1 })
    expect(result).toMatchObject({ complete: false, coverage: { receipt_scan: 'bounded', cards_bounded: true },
      summary: { cards: 5, cards_checked: 2, downloaded: 1, not_downloaded: [], unknown: [101] },
      cards: [{ storyboard_id: 101, status: 'unknown' }, { storyboard_id: 102, status: 'downloaded' }] })
  })

  it('reports malformed receipts and unfinished sources without counting them as missing files', async () => {
    const invalid = join(root, 'clip.mp4.jubian-video-0123456789abcdef.json')
    await writeFile(invalid, '{')
    const result = await reconcileEpisodeDownloads(fixture({ pending: 101 }).client,
      { script_id: SCRIPT, episode_id: EPISODE, download_dir: root }, resolveVideoSourceOptions(), resolveEpisodeDownloadOptions())
    expect(result).toMatchObject({ invalid_receipts: [invalid], complete: true,
      summary: { unknown: [101], not_downloaded: [102, 103, 105], no_source: [104] },
      cards: [{ storyboard_id: 101, status: 'unknown', sources_complete: true }, {}, {}, {}, {}] })
  })

  it('counts a shared receipt once, deduplicates reported sources and leaves an unnamed card without a name comparison', async () => {
    const path = await saved(root, 'a.mp4', URLS[101]!)
    const sources = await vi.importActual<typeof import('../src/video-sources.ts')>('../src/video-sources.ts')
    vi.mocked(readVideoSources).mockImplementationOnce(async (...args) => {
      const found = await sources.readVideoSources(...args)
      const source = found.sources[0]!
      return { ...found, sources: [source, source, { ...source, subtask_id: 2001 }] }
    })

    const result = await reconcileEpisodeDownloads(fixture({ unnamed: 101 }).client,
      { script_id: SCRIPT, episode_id: EPISODE, download_dir: root }, resolveVideoSourceOptions(), resolveEpisodeDownloadOptions())
    expect(result).toMatchObject({ summary: { verified_files: 1, name_mismatches: 0 },
      cards: [{ storyboard_id: 101, name: null, files: [{ path, name_matches_card: null }],
        sources: [{ subtask_id: 1011 }, { subtask_id: 2001 }] }, {}, {}, {}, {}] })
  })

  it('treats an exhausted entry budget and a missing nested directory as incomplete receipt evidence', async () => {
    const args = { script_id: SCRIPT, episode_id: EPISODE, download_dir: root }
    const sourceOptions = resolveVideoSourceOptions()
    const { client } = fixture()
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'unrelated.txt'), 'ignored')
    const scan = resolveEpisodeDownloadOptions()

    await expect(reconcileEpisodeDownloads(client, args, sourceOptions, { ...scan, scanEntryLimit: 1 }))
      .resolves.toMatchObject({ complete: false, coverage: { receipt_scan: 'bounded' } })
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(readdir).mockImplementationOnce(fs.readdir).mockImplementationOnce(async () => { throw new Error('nested folder removed') })
    await expect(reconcileEpisodeDownloads(client, args, sourceOptions, scan))
      .resolves.toMatchObject({ complete: false, summary: { unknown: [101, 102, 103, 105] } })

    vi.mocked(readdir).mockImplementationOnce(async () => { throw new Error('root folder unavailable') })
    await expect(reconcileEpisodeDownloads(client, args, sourceOptions, scan)).rejects.toThrow('download_dir cannot be read: error')
  })

  it('runs as the read-only jubian_video episode_downloads method and refuses a relative or missing folder', async () => {
    const ledger = new JubianLedger({ root: '/unused-episode-downloads-fixture' })
    const { client } = fixture()
    expect(await videoMethod(client, ledger, { method: 'episode_downloads', script_id: SCRIPT, episode_id: EPISODE, download_dir: root }))
      .toMatchObject({ episode_downloads: { summary: { cards: 5, downloaded: 0, not_downloaded: [101, 102, 103, 105] } } })
    await expect(videoMethod(client, ledger, { method: 'episode_downloads', script_id: SCRIPT, episode_id: EPISODE, download_dir: 'downloads' }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await expect(videoMethod(client, ledger, { method: 'episode_downloads', script_id: SCRIPT, episode_id: EPISODE,
      download_dir: join(root, 'missing') })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await expect(reconcileEpisodeDownloads(client, { script_id: SCRIPT, episode_id: 0, download_dir: root },
      resolveVideoSourceOptions(), resolveEpisodeDownloadOptions())).rejects.toThrow('must be positive integers')
    expect(() => resolveEpisodeDownloadOptions({ episodeDownloadScanDepth: 17 })).toThrow('scanDepth')
  })
})
