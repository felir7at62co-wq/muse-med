/** The build reuses transcripts by audio digest, corrections by content key, and lays out the clock on every call. */
import * as fs from 'node:fs/promises'
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MuseAsrError } from '@deepseek-ai/dsh-muse-account'
import {
  changedShots, readSubtitleClockReceipt, subtitleClockPath, subtitleClockRows, type SubtitleClockReceiptV2,
} from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import { buildEpisodes, writeDecisions, type BuildDeps, type EpisodeReviewItem } from '../src/build.ts'
import { HashCache } from '../src/hash-cache.ts'
import { localEpisodeSelection } from '../src/selection.ts'
import { localSource } from '../src/shots.ts'
import { runEpisodeSubtitles } from '../src/tool.ts'
import { extractPcm, fakeRules, gateway, project, runnerMedia, services, settings, toolkit } from './fixture.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

async function setup(shots = 4) {
  const f = await project(shots)
  cleanups.push(f.cleanup)
  const g = gateway(f.root, f.script)
  const rules = fakeRules()
  const build = (episodes = [1]) => runEpisodeSubtitles({ method: 'build', source: 'local', project: f.root, episodes }, settings, services(g.account, rules))
  return { f, g, rules, build, srt: join(f.root, 'editing', '01.srt') }
}

async function cueStarts(srt: string): Promise<string[]> {
  return (await readFile(srt, 'utf8')).split('\n').filter(line => line.includes('-->'))
}

async function currentRows(root: string) {
  const hash = await HashCache.load(root)
  const [episode] = await localSource(root, root, hash, hash.memoizeProbes(toolkit)).resolve([1])
  if (episode?.kind !== 'ok') throw new Error('episode is not resolved')
  return await subtitleClockRows(episode.clock)
}

it('reports when transcription is blocked and carries the retry delay through the build', async () => {
  const { f, g, rules, build } = await setup(1)
  const args = { source: 'local', project: f.root, episodes: [1] } as const
  const signedOut = { ...g.account, status: async () => ({ state: 'signed-out' as const }) }
  await expect(runEpisodeSubtitles(args, settings, services(signedOut, rules))).resolves.toMatchObject({
    status: 'blocked', blocked: [{ episode: 1, reason: 'sign_in_required', shots: [1] }],
  })
  await build()
  const denied = { ...g.account, audioStatus: async () => { throw new MuseAsrError('daily_quota', 17) } }
  await expect(runEpisodeSubtitles(args, settings, services(denied, rules))).resolves.toMatchObject({
    status: 'blocked', blocked: [{ episode: 1, reason: 'daily_quota', shots: [1] }], asr: { retry_after: 17 },
  })
})

async function directBuild() {
  const f = await setup(1)
  const { root } = f.f
  const hash = await HashCache.load(root)
  const source = localSource(root, root, hash, toolkit)
  const [episode] = await source.resolve([1])
  if (episode?.kind !== 'ok') throw new Error('the test project has no approved episode')
  const deps: BuildDeps = { source, rules: f.rules, hash, asr: { root, account: f.g.account, runner: settings,
    pacing: { retryBudgetMs: 0 }, pollIntervalMs: settings.pollIntervalMs, packSeconds: 10, gapSeconds: 0.8, maxBatchInputs: 2,
    media: { runner: runnerMedia, extractPcm } } }
  return { ...f, episode, deps }
}

it('refuses an incomplete episode clock or a source that omits the requested episode', async () => {
  const { episode, deps } = await directBuild()
  const request = { episodes: [1], waitMs: 0, allowAsr: false }
  const clockless = { ...deps.source, resolve: async () => [{ ...episode, clock: [] }] }
  await expect(buildEpisodes({ ...deps, source: clockless }, request)).rejects.toThrow('镜头与实测时长数量不一致')
  await expect(buildEpisodes({ ...deps, source: { ...deps.source, resolve: async () => [] } }, request)).rejects.toThrow('没有构建结果')
})

it('refuses a missing rules result before publishing subtitles', async () => {
  const { f, g, rules, build, srt } = await setup(1)
  await build()
  g.complete()
  const args = { source: 'local', project: f.root, episodes: [1] } as const
  await expect(runEpisodeSubtitles(args, settings, services(g.account, { ...rules, run: async () => [] })))
    .rejects.toThrow('缺少字幕规则结果')
  await expect(readFile(srt)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps an invalid sidecar with manual subtitles without overwriting an earlier backup', async () => {
  const { g, build, srt } = await setup(1)
  await build()
  g.complete()
  const now = new Date('2026-12-08T10:00:00.000Z')
  vi.setSystemTime(now)
  onTestFinished(() => { vi.useRealTimers() })
  const backup = `${srt}.manual-${now.toISOString().replace(/[-:.]/gu, '')}`
  await writeFile(srt, '手改字幕')
  await writeFile(subtitleClockPath(srt), '{')
  await writeFile(backup, '更早的手改字幕')
  await expect(build()).resolves.toMatchObject({ status: 'ready' })
  expect(await readFile(backup, 'utf8')).toBe('更早的手改字幕')
  expect(await readFile(`${backup}-2`, 'utf8')).toBe('手改字幕')
  expect(await readFile(subtitleClockPath(`${backup}-2`), 'utf8')).toBe('{')
})

it('preserves the manual file when the backup path cannot be checked', async () => {
  const { build, srt, g } = await setup(1)
  await build()
  g.complete()
  await writeFile(srt, '手改字幕')
  const failure = Object.assign(new Error('cannot check the backup'), { code: 'EACCES' })
  const statFile = fs.stat
  const stat = vi.spyOn(fs, 'stat').mockImplementation(async (path, ...options) => {
    if (typeof path === 'string' && path.startsWith(`${srt}.manual-`)) throw failure
    return await statFile(path, ...options)
  })
  try { await expect(build()).rejects.toBe(failure) }
  finally { stat.mockRestore() }
  expect(await readFile(srt, 'utf8')).toBe('手改字幕')
})

it('checks the current subtitle again before publishing a new clock', async () => {
  const { build, srt, g } = await setup(1)
  await build()
  g.complete()
  const failure = Object.assign(new Error('cannot read the current SRT'), { code: 'EACCES' })
  const read = fs.readFile
  const readFileSpy = vi.spyOn(fs, 'readFile').mockImplementation(async (path, ...options) => {
    if (path === srt && options[0] === 'utf8') throw failure
    return await read(path, ...options)
  })
  try { await expect(build()).rejects.toBe(failure) }
  finally { readFileSpy.mockRestore() }
  await expect(readFile(subtitleClockPath(srt))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps read errors distinct from an absent state, subtitle or receipt', async () => {
  const { build, episode, g } = await directBuild()
  await build()
  g.complete()
  const paths = [episode.files.state, episode.files.srt, subtitleClockPath(episode.files.srt)]
  for (const path of paths) {
    await mkdir(dirname(path), { recursive: true })
    if (path === subtitleClockPath(episode.files.srt)) await writeFile(episode.files.srt, '手改字幕')
    await mkdir(path)
    await expect(build()).rejects.toMatchObject({ code: 'EISDIR' })
    await rmdir(path)
  }
})

it('keeps trimmed and fast cues available for review and removes cues the reviewer drops', async () => {
  const { episode, deps, g } = await directBuild()
  const source = { ...deps.source, resolve: async () => [{ ...episode,
    shots: episode.shots.map(shot => ({ ...shot, window: { ...shot.window, clipInUs: 500_000 } })),
  }] }
  const rules: BuildDeps['rules'] = { ...deps.rules, run: async shots => shots.map(shot => ({ key: shot.key,
    cues: [{ start: 0, end: 0.25, text: '片段前' }, { start: 1, end: 1.1, text: '一句特别特别长的台词' },
      { start: 3.25, end: 3.6, text: '尾' }, { start: 4, end: 4.25, text: '片段后' }],
    items: [{ id: 'word-check', kind: 'doubt', heard: '一句台词', script: '', start: 1, end: 1.2, decision: null }], pending: 1,
  })) }
  const build = () => buildEpisodes({ ...deps, source, rules }, { episodes: [1], waitMs: 0, allowAsr: true })
  await build()
  g.complete()
  await expect(build()).resolves.toMatchObject({ episodes: [{ status: 'needs_review', pending: 5 }] })
  const { items } = JSON.parse(await readFile(episode.files.review, 'utf8')) as { items: EpisodeReviewItem[] }
  expect(items.map(({ kind, start, end }) => [kind, start, end])).toEqual([
    ['cut_by_trim', 0, 0], ['too_fast', 0.5, 0.6], ['doubt', 0.5, 0.7], ['cut_by_trim', 2.75, 3], ['cut_by_trim', 3, 3],
  ])
  const selected = items.filter(item => item.kind === 'too_fast' || item.heard === '尾')
  expect(selected).toHaveLength(2)
  await writeDecisions(episode.files.decisions, new Map(selected.map(item => [item.id, 'drop'])))
  await expect(build()).resolves.toMatchObject({ episodes: [{ status: 'needs_review', pending: 3 }] })
  expect(await readFile(episode.files.srt, 'utf8')).not.toMatch(/一句特别特别长的台词|尾/u)
})

it('reports every shot whose corrected text changed in shot order', async () => {
  const { f, g, build } = await setup(2)
  await build()
  g.complete()
  await build()
  await f.editLine(2, '第二镜改稿')
  await f.editLine(1, '第一镜改稿')
  await expect(build()).resolves.toMatchObject({ changed: { 1: [1, 2] } })
  expect(g.submits).toHaveLength(1)
})

it('packs every shot into one upload, waits, then publishes the SRT with a version 2 receipt', { timeout: 20_000 }, async () => {
  const { f, g, rules, build, srt } = await setup()
  const first = await build()
  expect(first).toMatchObject({ status: 'waiting', waiting: [1], asr: { pending_packs: 1 }, next: { tool: 'episode_subtitles',
    args: { method: 'build', episodes: [1], wait_seconds: 30 } } })
  expect(g.submits).toEqual([[await f.audioSha(1), await f.audioSha(2), await f.audioSha(3), await f.audioSha(4)]])
  await expect(readFile(srt)).rejects.toMatchObject({ code: 'ENOENT' })
  g.complete()
  const second = await build()
  expect(second).toMatchObject({ status: 'ready', ready: [1], asr: { new_seconds: 0, pending_packs: 0 },
    next: { tool: 'jianying_draft', args: { source: 'local', episodes: [1] } } })
  expect(g.submits).toHaveLength(1)
  expect(rules.calls.map(call => call.length)).toEqual([4])
  expect(await cueStarts(srt)).toEqual(['00:00:00,500 --> 00:00:01,950', '00:00:03,500 --> 00:00:04,950',
    '00:00:06,500 --> 00:00:07,950', '00:00:09,500 --> 00:00:10,950'])
  const receipt = (await readSubtitleClockReceipt(srt))?.receipt as SubtitleClockReceiptV2
  expect(receipt).toMatchObject({ version: 2, producer: 'episode_subtitles', episode: '01', review_pending: 0 })
  expect(changedShots(receipt, await currentRows(f.root))).toEqual([])
  expect((JSON.parse(await readFile(join(f.root, 'editing', '01-shots.json'), 'utf8')) as { shots: unknown[] }).shots[0]).toMatchObject({ shot: 1, package: 1 })
  await build()
  expect(rules.calls).toHaveLength(1)
})

it('redoes recognition only for new audio, correction only for a script edit, and neither for a trim', { timeout: 20_000 }, async () => {
  const { f, g, rules, build, srt } = await setup()
  await build(); g.complete(); await build()

  await f.regenerate(3, '第3句新台词')
  expect(await build()).toMatchObject({ status: 'waiting', changed: { 1: [3] } })
  expect(g.submits.at(-1)).toEqual([await f.audioSha(3)])
  g.complete()
  expect(await build()).toMatchObject({ status: 'ready', changed: { 1: [3] } })
  expect(rules.calls.at(-1)?.map(shot => shot.lines)).toEqual([['第3句台词']])
  expect(g.submits).toHaveLength(2)

  await f.editLine(2, '第2句改过的台词')
  expect(await build()).toMatchObject({ status: 'ready', changed: { 1: [2] }, asr: { new_seconds: 0 } })
  expect(g.submits).toHaveLength(2)
  expect(rules.calls.at(-1)?.map(shot => shot.lines)).toEqual([['第2句改过的台词']])

  const before = await cueStarts(srt), calls = rules.calls.length
  await f.trim(2, 1.5)
  const trimmed = await build()
  expect(trimmed).toMatchObject({ status: 'needs_review', needs_review: { 1: 1 } })
  expect(trimmed).not.toHaveProperty('changed')
  expect(g.submits).toHaveLength(2)
  expect(rules.calls).toHaveLength(calls)
  expect(await cueStarts(srt)).toEqual([before[0], '00:00:03,500 --> 00:00:04,500', '00:00:05,000 --> 00:00:06,750',
    '00:00:08,000 --> 00:00:09,450'])
})

it('reports trimmed and regenerated shots, then re-transcribes only the regenerated shot', { timeout: 20_000 }, async () => {
  const { f, g, build, srt } = await setup()
  await build(); g.complete(); await build()
  const receipt = (await readSubtitleClockReceipt(srt))?.receipt as SubtitleClockReceiptV2
  await f.trim(2, 2.5)
  await f.regenerate(4, '第4句重做')
  expect(changedShots(receipt, await currentRows(f.root))).toEqual([2, 4])
  await build(); g.complete(); await build()
  expect(g.submits.slice(1)).toEqual([[await f.audioSha(4)]])
  const rebuilt = (await readSubtitleClockReceipt(srt))?.receipt as SubtitleClockReceiptV2
  expect(changedShots(rebuilt, await currentRows(f.root))).toEqual([])
})

it('blocks an episode whose package has no approved selection or changed after approval', async () => {
  const { f, build } = await setup(2)
  await import('node:fs/promises').then(fs => fs.rm(join(f.root, 'reviews', 'ep01-p02.json')))
  expect(await build()).toMatchObject({ status: 'blocked', blocked: [{ episode: 1, reason: 'selection_missing', shots: [2] }] })
  expect(await build([1, 2])).toMatchObject({ blocked: [{ episode: 1, reason: 'selection_missing' }, { episode: 2, reason: 'package_missing' }] })
})

it('uses the live approved picture clock and current lines when inspecting a local subtitle selection', async () => {
  const { f } = await setup(2)
  const first = await localEpisodeSelection(f.root, 1, toolkit)
  if (first.kind !== 'ok') throw new Error('expected an approved selection')
  expect(first.manifest).toBe(join(f.root, 'editing', '01-shots.json'))
  expect(first.clock).toHaveLength(2)
  for (const digest of Object.values(first.inputs)) expect(digest).toMatch(/^[0-9a-f]{64}$/u)
  await f.editLine(2, '剧本已修改')
  const revised = await localEpisodeSelection(f.root, 1, toolkit)
  if (revised.kind !== 'ok') throw new Error('expected editing lines to preserve the approved selection')
  expect(revised.clock).toEqual(first.clock)
  expect(revised.inputs).toMatchObject({
    names_sha256: first.inputs.names_sha256, decisions_sha256: first.inputs.decisions_sha256, rules_sha256: first.inputs.rules_sha256,
  })
  expect(revised.inputs.lines_sha256).not.toBe(first.inputs.lines_sha256)
  await rm(join(f.root, 'reviews', 'ep01-p02.json'))
  expect(await localEpisodeSelection(f.root, 1, toolkit)).toEqual({ kind: 'blocked', episode: 1, reason: 'selection_missing', shots: [2] })
})

it('pages review items and rebuilds with decisions without new recognition', async () => {
  const { f, g, rules, build, srt } = await setup(2)
  await f.speak(2, '你在吗好吗')
  await build(); g.complete()
  expect(await build()).toMatchObject({ status: 'needs_review', needs_review: { 1: 2 } })
  const page = await runEpisodeSubtitles({ method: 'review', source: 'local', project: f.root, episodes: [1] }, settings, services(g.account, rules))
  const item = { episode: 1, shot: 2, kind: 'doubt', heard: '吗' }
  expect(page).toMatchObject({ pending: 2, items: [item, item] })
  const [first, second] = page.items as { id: string }[]
  if (first === undefined || second === undefined) throw new Error('expected two review items')
  const decided = await runEpisodeSubtitles({ method: 'review', source: 'local', project: f.root, episodes: [1],
    decisions: [{ id: first.id, action: 'heard' }, { id: second.id, action: 'drop' }, { id: first.id, action: 'drop' },
      { id: 'unknown-id', action: 'heard' }] }, settings, services(g.account, rules))
  expect(decided).toMatchObject({ pending: 0, items: [], applied: 3, unknown: ['unknown-id'], status: 'ready',
    next: { tool: 'jianying_draft' } })
  expect(g.submits).toHaveLength(1)
  const ids = [first.id, second.id].sort((left, right) => left.localeCompare(right))
  expect(rules.calls.at(-1)?.map(shot => shot.decisions)).toEqual([ids.map(id => ({ id, action: 'drop' }))])
  expect(await readFile(srt, 'utf8')).toContain('你在好\n')
  expect((await readSubtitleClockReceipt(srt))?.receipt).toMatchObject({ review_pending: 0 })
})

it('moves a hand-made or hand-edited SRT aside with its receipt before publishing and reports where it went', async () => {
  const { f, g, build, srt } = await setup(2)
  await mkdir(join(f.root, 'editing'), { recursive: true })
  const manual = '1\n00:00:00,500 --> 00:00:02,000\n用户手改过的字幕\n'
  await writeFile(srt, manual)
  await build(); g.complete()
  const first = await build()
  const kept = (first.manual_srt_kept as Record<string, string>)['1']!
  expect(dirname(kept)).toBe('editing')
  expect(basename(kept)).toMatch(/^01\.srt\.manual-\d{8}T\d{9}Z$/u)
  expect(await readFile(join(f.root, kept), 'utf8')).toBe(manual)
  expect(await readFile(srt, 'utf8')).not.toContain('用户手改过的字幕')

  const published = await readFile(srt, 'utf8')
  expect(await build()).not.toHaveProperty('manual_srt_kept')
  await writeFile(srt, published.replace('第1句台词', '第1句台词（手改）'))
  const second = await build()
  const edited = (second.manual_srt_kept as Record<string, string>)['1']!
  expect(edited).not.toBe(kept)
  expect(await readFile(join(f.root, edited), 'utf8')).toContain('（手改）')
  expect((await readSubtitleClockReceipt(join(f.root, edited)))?.receipt).toMatchObject({ version: 2, producer: 'episode_subtitles' })
  expect(await readFile(srt, 'utf8')).toBe(published)
  expect((await readdir(join(f.root, 'editing'))).filter(name => name.includes('.manual-'))).toHaveLength(3)
})

it('updates the receipt for a script edit while preserving the names and media digests', { timeout: 20_000 }, async () => {
  const { f, g, build, srt } = await setup(2)
  await build(); g.complete(); await build()
  const before = (await readSubtitleClockReceipt(srt))?.receipt as SubtitleClockReceiptV2
  expect(before.inputs).toMatchObject({ lines_sha256: expect.stringMatching(/^[0-9a-f]{64}$/u) as string })
  await f.editLine(2, '第2句改过的台词')
  await build()
  const after = (await readSubtitleClockReceipt(srt))?.receipt as SubtitleClockReceiptV2
  expect(after.inputs?.lines_sha256).not.toBe(before.inputs?.lines_sha256)
  expect(after.inputs?.names_sha256).toBe(before.inputs?.names_sha256)
  expect(after.source_clock_sha256).toBe(before.source_clock_sha256)
})

it('ends a build wait when released and resumes the same pack on the next call', async () => {
  const { f, g, rules } = await setup()
  const args = { method: 'build', source: 'local', project: f.root, episodes: [1], wait_seconds: 30 } as const
  await runEpisodeSubtitles({ ...args, wait_seconds: 0 }, settings, services(g.account, rules))
  const release = new AbortController()
  // The user message arrives right after the pending pack's first query.
  const account = { ...g.account, audioStatus: async (...query: Parameters<typeof g.account.audioStatus>) => {
    const job = await g.account.audioStatus(...query)
    release.abort()
    return job
  } }
  const started = Date.now()
  const released = await runEpisodeSubtitles(args, settings, { ...services(account, rules), release: release.signal })
  expect(Date.now() - started).toBeLessThan(5000)
  expect(released).toMatchObject({ status: 'waiting', waiting: [1], asr: { new_seconds: 0, pending_packs: 1 },
    next: { tool: 'episode_subtitles', args: { method: 'build', episodes: [1], wait_seconds: 30 } } })
  expect(released['wait_ended']).toBe('用户发来了新消息，本次等待已提前结束；云转写仍在进行，已提交的音频不会重复提交。先回复用户，之后按 next 原样再调即可续做。')
  expect(g.submits).toHaveLength(1)
  g.complete()
  const resumed = await runEpisodeSubtitles(args, settings, services(g.account, rules))
  expect(resumed).toMatchObject({ status: 'ready', ready: [1] })
  expect(resumed).not.toHaveProperty('wait_ended')
  expect(g.submits).toHaveLength(1)
})

it('keeps waiting for a pack to complete while the release signal stays quiet', { timeout: 20_000 }, async () => {
  const { f, g, rules } = await setup()
  const args = { method: 'build', source: 'local', project: f.root, episodes: [1], wait_seconds: 30 } as const
  await runEpisodeSubtitles({ ...args, wait_seconds: 0 }, settings, services(g.account, rules))
  const account = { ...g.account, audioStatus: async (...query: Parameters<typeof g.account.audioStatus>) => {
    const job = await g.account.audioStatus(...query)
    g.complete()
    return job
  } }
  const result = await runEpisodeSubtitles(args, settings, { ...services(account, rules), release: new AbortController().signal })
  expect(result).toMatchObject({ status: 'ready', ready: [1] })
  expect(result).not.toHaveProperty('wait_ended')
  expect(g.submits).toHaveLength(1)
})
