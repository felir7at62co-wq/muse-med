/** The build reuses transcripts by audio digest, corrections by content key, and lays out the clock on every call. */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as files from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseAsrError } from '@deepseek-ai/dsh-muse-account'
import { changedShots, readSubtitleClockReceipt, subtitleClockPath, subtitleClockRows,
  type SubtitleClockReceiptV2 } from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import { buildEpisodes, readDecisions, readReview, writeDecisions, type BuildDeps } from '../src/build.ts'
import { HashCache } from '../src/hash-cache.ts'
import { localEpisodeSelection } from '../src/selection.ts'
import { localSource } from '../src/shots.ts'
import { runEpisodeSubtitles, type EpisodeSubtitlesArgs } from '../src/tool.ts'
import type { SubtitleRules } from '../src/types.ts'
import { extractPcm, fakeRules, gateway, project, runnerMedia, services, settings, toolkit } from './fixture.ts'

const cleanups: (() => Promise<void>)[] = []
vi.mock('node:fs/promises', { spy: true })

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function setup(shots = 4) {
  const f = await project(shots)
  cleanups.push(f.cleanup)
  const g = gateway(f.root, f.script)
  const rules = fakeRules()
  const build = (episodes = [1]) => runEpisodeSubtitles({ source: 'local', project: f.root, episodes }, settings, services(g.account, rules))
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

it('rejects invalid subtitle requests before creating a job or accessing project outputs', async () => {
  const { f, g, rules } = await setup(1)
  const base: EpisodeSubtitlesArgs = { source: 'local', project: f.root, episodes: [1] }
  const invalid: [Partial<EpisodeSubtitlesArgs>, string][] = [
    [{ episodes: [] }, 'episodes must list'], [{ episodes: [1, 2, 3] }, 'episodes must list'],
    [{ episodes: [0] }, 'positive integers'], [{ episodes: [1.5] }, 'positive integers'],
    [{ episodes: [1, 1] }, 'must not repeat'], [{ wait_seconds: Number.NaN }, 'wait_seconds must be'],
    [{ wait_seconds: -1 }, 'wait_seconds must be'], [{ wait_seconds: 31 }, 'wait_seconds must be'],
    [{ method: 'review', offset: 0.5 }, 'non-negative integer'], [{ method: 'review', offset: -1 }, 'non-negative integer'],
    [{ offset: 0 }, 'belong to method review'], [{ decisions: [] }, 'belong to method review'],
    [{ project: ' ' }, 'must name a project'], [{ project: basename(f.root) }, 'has no workspace'],
  ]
  for (const [input, message] of invalid) {
    await expect(runEpisodeSubtitles({ ...base, ...input }, { ...settings, maxEpisodes: 2 }, services(g.account, rules)))
      .rejects.toThrow(message)
  }
  expect(g.submits).toEqual([])
  expect(await readdir(f.root)).not.toContain('subtitles')
})

it('uses the Session workspace for a relative project and returns blocked reviews without starting recognition', async () => {
  const { f, g, rules } = await setup(1)
  const request: EpisodeSubtitlesArgs = { source: 'local', project: basename(f.root), episodes: [2], method: 'review',
    decisions: [{ id: 'missing', action: 'heard' }] }
  const signal = new AbortController().signal
  const saved = await runEpisodeSubtitles(request, settings, { account: g.account, rules, cwd: dirname(f.root) }, signal)
  expect(saved).toEqual({ pending: 0, items: [], applied: 0, unknown: ['missing'],
    blocked: [{ episode: 2, reason: 'package_missing', shots: [] }] })
  expect(g.submits).toEqual([])
})

it('leaves decisions unapplied on an approved episode without a review file', async () => {
  const { f, g, rules } = await setup(1)
  const result = await runEpisodeSubtitles({ source: 'local', project: f.root, episodes: [1], method: 'review',
    decisions: [{ id: 'prior-review', action: 'script' }] }, settings, services(g.account, rules))
  expect(result).toMatchObject({ pending: 0, items: [], applied: 0, unknown: ['prior-review'] })
  expect(g.submits).toEqual([])
})

it('packs every shot into one upload, waits, then publishes the SRT with a version 2 receipt', async () => {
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

it('redoes recognition only for new audio, correction only for a script edit, and neither for a trim', async () => {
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

it('reports trim of shot 2 and regenerated shot 4 as changed shots, then re-transcribes only shot 4', async () => {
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
  await rm(join(f.root, 'reviews', 'ep01-p02.json'))
  await expect(localEpisodeSelection(f.root, 1, toolkit))
    .resolves.toMatchObject({ kind: 'blocked', reason: 'selection_missing', shots: [2] })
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
  await f.speak(2, '你在吗')
  await build(); g.complete()
  expect(await build()).toMatchObject({ status: 'needs_review', needs_review: { 1: 1 } })
  const page = await runEpisodeSubtitles({ method: 'review', source: 'local', project: f.root, episodes: [1] }, settings, services(g.account, rules))
  expect(page).toMatchObject({ pending: 1, items: [{ episode: 1, shot: 2, kind: 'doubt', heard: '吗' }] })
  const id = (page.items as { id: string }[])[0]!.id
  const decided = await runEpisodeSubtitles({ method: 'review', source: 'local', project: f.root, episodes: [1],
    decisions: [{ id, action: 'drop' }, { id: 'unknown-id', action: 'heard' }] }, settings, services(g.account, rules))
  expect(decided).toMatchObject({ pending: 0, items: [], applied: 1, unknown: ['unknown-id'], status: 'ready',
    next: { tool: 'jianying_draft' } })
  expect(g.submits).toHaveLength(1)
  expect(rules.calls.at(-1)?.map(shot => shot.decisions)).toEqual([[{ id, action: 'drop' }]])
  expect(await readFile(srt, 'utf8')).toContain('你在\n')
  expect((await readSubtitleClockReceipt(srt))?.receipt).toMatchObject({ review_pending: 0 })
})

it('paginates only open review items and retains multiple decisions in one episode', async () => {
  const { f, g, rules, build } = await setup(2)
  await f.speak(1, '你还好吗')
  await f.speak(2, '吃饭了吗')
  await build()
  g.complete()
  expect(await build()).toMatchObject({ status: 'needs_review', needs_review: { 1: 2 } })
  const review = (extra: Partial<EpisodeSubtitlesArgs> = {}) => runEpisodeSubtitles({
    source: 'local', method: 'review', project: f.root, episodes: [1], ...extra,
  }, { ...settings, reviewPageSize: 1 }, services(g.account, rules))
  const start = await review({ decisions: [] }), following = await review({ offset: 1 })
  expect(start).toMatchObject({ pending: 2, items: [{ shot: 1 }], next_offset: 1, applied: 0 })
  expect(following).toMatchObject({ pending: 2, items: [{ shot: 2 }] })
  const first = (start.items as { id: string }[])[0]!, second = (following.items as { id: string }[])[0]!
  expect(await review({ decisions: [{ id: first.id, action: 'drop' }, { id: second.id, action: 'drop' }] }))
    .toMatchObject({ pending: 0, items: [], applied: 2, status: 'ready' })
  expect(g.submits).toHaveLength(1)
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

it('records the line, name and decision digests in the receipt so a script edit changes it without new media', async () => {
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

it('keeps waiting for a pack to complete while the release signal stays quiet', async () => {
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

async function resolvedFixture() {
  const base = await setup(1)
  const { f, g, rules } = base
  const hash = await HashCache.load(f.root)
  const source = localSource(f.root, f.root, hash, hash.memoizeProbes(toolkit))
  const [episode] = await source.resolve([1])
  if (episode?.kind !== 'ok') throw new Error('Expected an approved episode')
  const deps: BuildDeps = { source, rules, hash, asr: { root: f.root, account: g.account, runner: settings,
    pacing: { retryBudgetMs: 0 }, pollIntervalMs: 100, gapSeconds: 0.8, packSeconds: 600, maxBatchInputs: 5,
    media: { runner: runnerMedia, extractPcm } } }
  return { ...base, episode, deps }
}

const buildRequest = { episodes: [1], waitMs: 0, allowAsr: true }

it('reports unavailable recognition and preserves the gateway retry delay', async () => {
  const { f, g, rules } = await setup(2)
  const account = { ...g.account, status: async () => ({ state: 'signed-out' } as const) }
  const args = { source: 'local', project: f.root, episodes: [1] } as const
  await expect(runEpisodeSubtitles(args, settings, services(account, rules))).resolves.toMatchObject({
    status: 'blocked', blocked: [{ episode: 1, reason: 'sign_in_required', shots: [1, 2] }],
  })
  const busy = { ...g.account, submitAudio: async () => { throw new MuseAsrError('queue_full', 12) } }
  await expect(runEpisodeSubtitles(args, settings, services(busy, rules))).resolves.toMatchObject({
    status: 'waiting', asr: { pending_packs: 1, retry_after: 12 },
  })
  expect(g.submits).toEqual([])
})

it('blocks publication when the source omits an episode or shot duration, or correction omits a result', async () => {
  const { deps, episode, build, g, srt } = await resolvedFixture()
  await expect(buildEpisodes({ ...deps, source: { ...deps.source, resolve: async () => [] } }, buildRequest))
    .rejects.toThrow('EP1 没有构建结果')
  await expect(buildEpisodes({ ...deps, source: { ...deps.source, resolve: async () => [{ ...episode, clock: [] }] } }, buildRequest))
    .rejects.toThrow('镜头与实测时长数量不一致')
  await build()
  g.complete()
  await expect(buildEpisodes({ ...deps, rules: { ...deps.rules, run: async () => [] } }, buildRequest))
    .rejects.toThrow('缺少字幕规则结果')
  await expect(readFile(srt)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('retains undecided corrections and applies trim and reading-speed decisions on the episode clock', async () => {
  const { deps, episode, f, g, srt } = await resolvedFixture()
  const trimmed = { ...episode,
    shots: episode.shots.map(shot => ({ ...shot, window: { clipInUs: 500_000, durationUs: 1_000_000, speed: 1 } })),
    clock: episode.clock.map(row => ({ ...row, durationUs: 1_000_000 })),
  }
  const rules: SubtitleRules = { ...deps.rules, run: async shots => shots.map(({ key }) => ({
    key,
    cues: [
      { start: 0.1, end: 0.3, text: '开头剪掉' },
      { start: 0.4, end: 0.8, text: '剪入' },
      { start: 0.9, end: 0.95, text: '画面上看不清的快速台词' },
      { start: 1, end: 1.4, text: '保留' },
      { start: 1.6, end: 1.8, text: '结尾剪掉' },
    ],
    items: [{ id: 'near-cut', kind: 'doubt', heard: '剪入', script: '进场', start: 0.4, end: 0.8, decision: null }],
    pending: 1,
  })) }
  const build = () => buildEpisodes({ ...deps, source: { ...deps.source, resolve: async () => [trimmed] }, rules }, buildRequest)
  await build()
  g.complete()
  await expect(build()).resolves.toMatchObject({ episodes: [{ status: 'needs_review' }] })
  const review = await readReview(episode.files.review)
  expect(review).toEqual([
    expect.objectContaining({ kind: 'cut_by_trim', start: 0, end: 0, heard: '开头剪掉' }),
    expect.objectContaining({ kind: 'doubt', start: 0, end: 0.3, decision: null }),
    expect.objectContaining({ kind: 'cut_by_trim', start: 0, end: 0.3, heard: '剪入' }),
    expect.objectContaining({ kind: 'too_fast', start: 0.4, end: 0.45 }),
    expect.objectContaining({ kind: 'cut_by_trim', start: 1, end: 1, heard: '结尾剪掉' }),
  ])
  const choices = new Map((review ?? []).filter(row => row.heard === '剪入' && row.kind === 'cut_by_trim' || row.kind === 'too_fast')
    .map(row => [row.id, 'drop' as const]))
  await writeDecisions(episode.files.decisions, choices)
  const outcome = await build()
  expect(outcome.episodes).toMatchObject([{ status: 'needs_review', pending: 3, changed: [] }])
  expect(await readFile(srt, 'utf8')).toBe('1\n00:00:00,500 --> 00:00:00,900\n保留\n')
  expect(g.submits).toEqual([[await f.audioSha(1)]])
})

it('preserves a previous manual backup and moves a malformed receipt with its SRT', async () => {
  const { build, g, srt } = await setup(1)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-05-06T07:08:09.010Z'))
  await mkdir(dirname(srt), { recursive: true })
  const taken = `${srt}.manual-20260506T070809010Z`
  await writeFile(taken, 'earlier backup')
  await writeFile(srt, 'new manual edit')
  await writeFile(subtitleClockPath(srt), 'unreadable receipt')
  await build()
  g.complete()
  await expect(build()).resolves.toHaveProperty('manual_srt_kept')
  expect(await readFile(taken, 'utf8')).toBe('earlier backup')
  expect(await readFile(`${taken}-2`, 'utf8')).toBe('new manual edit')
  expect(await readFile(subtitleClockPath(`${taken}-2`), 'utf8')).toBe('unreadable receipt')
})

it('surfaces inaccessible decision, subtitle and receipt paths before overwriting files', async () => {
  const first = await resolvedFixture()
  await mkdir(first.episode.files.decisions, { recursive: true })
  await expect(readDecisions(first.episode.files.decisions)).rejects.toMatchObject({ code: 'EISDIR' })
  const second = await setup(1)
  await mkdir(second.srt, { recursive: true })
  await second.build()
  second.g.complete()
  await expect(second.build()).rejects.toMatchObject({ code: 'EISDIR' })
  const third = await setup(1)
  const sidecar = subtitleClockPath(third.srt)
  await mkdir(sidecar, { recursive: true })
  await writeFile(third.srt, 'manual subtitle')
  await third.build()
  third.g.complete()
  await expect(third.build()).rejects.toMatchObject({ code: 'EISDIR' })
  expect(await readFile(third.srt, 'utf8')).toBe('manual subtitle')
})

it('leaves manual subtitles in place if the backup destination cannot be inspected', async () => {
  const { build, g, srt } = await setup(1)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-05-06T07:08:09.010Z'))
  await mkdir(dirname(srt), { recursive: true })
  await writeFile(srt, 'manual subtitle')
  await build()
  g.complete()
  const destination = `${srt}.manual-20260506T070809010Z`
  const error = Object.assign(new Error('Backup cannot be inspected'), { code: 'EACCES', path: destination })
  const actual = await vi.importActual<typeof files>('node:fs/promises')
  vi.mocked(files.stat).mockImplementation(async (path, options) => {
    if (path === destination) throw error
    return await actual.stat(path, options)
  })
  await expect(build()).rejects.toBe(error)
  expect(await readFile(srt, 'utf8')).toBe('manual subtitle')
})
