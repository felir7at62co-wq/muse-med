/** Pure receipt cases mirror the Muse download service without opening a connection or saving media. */
import { expect, it } from 'vitest'
import { downloadSummary } from '../src/development-download.ts'

const args = { job_id: 'dl-000000000000000000000001' }
const series = { id: '9007199254740993', episode_count: 83, accessible_episode_count: 3 }
const ready = {
  ok: true, ...args, series, state: 'done', requested: 2, done: 2, reused: 2, fetched: 0, failed: [],
  episodes: [{ episode: 1 }, { episode: 2 }],
}
const fixture = (changes: Record<string, unknown>) => downloadSummary('dl_job', args, { ...ready, ...changes })

it('distinguishes a completed selection from a complete series and a local handoff', () => {
  const text = fixture({})
  expect(text).toContain('全剧 83 集，平台标注开放 3 集，本次请求 2 集，服务器现存 2 集')
  expect(text).toContain('仅本次选集完成')
  expect(text).toContain('本机实收需另核')
  expect(text).not.toContain('全集完成')
})

it('reports unknown catalog fields without inferring counts from a queued request', () => {
  const text = fixture({ state: 'queued', series: { ...series, episode_count: null, accessible_episode_count: null },
    requested: null, done: 0, reused: 0, episodes: [] })
  expect(text).toContain('总集数待核，开放集数待核，请求集数待核，服务器现存 0 集')
})

it('distinguishes explicit zero from an unverified or stale public catalog', () => {
  const closed = { state: 'failed', series: { ...series, accessible_episode_count: 0 }, done: 0, reused: 0, episodes: [] }
  expect(fixture({ ...closed, code: 'public_preview_only' })).toContain('平台标注开放 0 集')
  expect(fixture({ ...closed, code: 'invalid_catalog' })).toContain('开放集数待核')
})

it('does not count expired files from the original job totals', () => {
  const text = fixture({ done: 0, episodes: [] })
  expect(text).toContain('服务器现存 0 集')
  expect(text).toContain('原任务结束后文件已不齐')
  expect(text).not.toContain('仅本次选集完成')
})

it('withholds another drama’s counts when the public catalog rejects a title match', () => {
  const wrong = { ...ready, state: 'failed', code: 'title_not_exact', done: 0, episodes: [], reused: 0 }
  for (const text of [fixture(wrong), downloadSummary('dl_jobs', {}, { ok: true, items: [wrong] })]) {
    expect(text).toContain('剧名不一致')
    expect(text).not.toMatch(/\d/u)
  }
})

it('checks the original failure before inferring availability from an empty link reply', () => {
  const text = downloadSummary('dl_links', args, { ok: true, ...args, state: 'failed', series, items: [] })
  expect(text).toContain('请查原任务的失败原因')
  expect(text).not.toMatch(/\d/u)
})

it('keeps cached files after refusal without claiming they came from the current request', () => {
  const text = fixture({ state: 'refused', requested: 83 })
  expect(text).toContain('来源拒绝，已停止')
  expect(text).toContain('服务器现存 2 集')
  expect(text).toContain('复用 2 集、新取 0 集')
})

it('does not fill gaps or confuse the public episode limit with a shortened video', () => {
  const text = fixture({ state: 'partial', requested: 4, code: 'public_preview_only', episodes: [{ episode: 3 }, { episode: 5 }] })
  expect(text).toContain('第 3、5 集')
  expect(text).toContain('未向官网请求尚未开放的视频')
  expect(text).not.toMatch(/片段|3–5|OpenHongguo/u)
  expect(fixture({ episodes: [{ episode: 1, preview_suspected: true }, { episode: 2 }] })).toContain('片段')
})

it('retains both quality and quota warnings without copying arbitrary service text', () => {
  const text = fixture({ state: 'partial', requested: 3, code: 'daily_limit', failed: [{ code: 'shorter_than_stated' }],
    preview_notice: 'fixture preview', series: { ...series, title: 'fixture title' }, reason: 'fixture reason' })
  expect(text).toContain('已达当日下载上限')
  expect(text).toContain('时长不足的集未交付')
  expect(text).toContain('片段')
  expect(text).not.toContain('fixture')
})

it.each(['dl_start', 'dl_stop'])('also interprets the %s receipt without issuing a follow-up', (name) => {
  const input = name === 'dl_start' ? { series_id: series.id, episodes: [1, 2] } : args
  expect(downloadSummary(name, input, ready)).toContain('服务器现存 2 集')
})

it('reports the returned subset of links without treating them as local downloads or disclosing the URL twice', () => {
  const receipt = { ...args, ok: true, state: 'done', series, items: [{ episode: 2, url: 'https://example.invalid/file' }] }
  const text = downloadSummary('dl_links', { ...args, episodes: [2] }, receipt)
  expect(text).toContain('本次返回 1 个分集链接（第 2 集）')
  expect(text).not.toMatch(/https|服务器现存|本机已/u)
  expect(downloadSummary('dl_links', { ...args, episodes: [1] }, receipt)).toContain('待核')
})

it('keeps pages separate and does not sum overlapping jobs', () => {
  const jobs = (items: unknown[]) => downloadSummary('dl_jobs', {}, { ok: true, items, next: 12 })
  expect(jobs([])).toContain('本页没有')
  expect(jobs([ready])).toContain('服务器现存 2 集')
  expect(jobs([ready, { ...ready, job_id: 'other' }])).toContain('勿累加重复集')
})

it.each([
  { done: -1 }, { done: 0 }, { done: '2' }, { done: 1.5 }, { job_id: 'other' }, { state: 'unknown' }, { requested: 1 },
  { episodes: [{ episode: 1 }, { episode: 1 }] }, { episodes: [{ episode: 1 }, { episode: 84 }] },
  { series: { ...series, accessible_episode_count: 84 } }, { series: { ...series, accessible_episode_count: -1 } },
])('withholds numerical claims for a mismatched receipt %j', (changes) => {
  expect(fixture(changes)).toContain('集数待核')
  expect(fixture(changes)).not.toMatch(/\d/u)
})

it('matches series identifiers as strings and checks the selected episodes', () => {
  expect(downloadSummary('dl_start', { series_id: '9007199254740992' }, ready)).toContain('待核')
  expect(downloadSummary('dl_start', { series_id: series.id, episodes: [1, 3] }, ready)).toContain('待核')
  expect(downloadSummary('dl_start', { series_id: series.id, episodes: [1, 1] }, ready)).toContain('待核')
})

it('does not interpret unrelated or unsuccessful results', () => {
  expect(downloadSummary('hongguo_info', args, ready)).toBeUndefined()
  expect(downloadSummary('dl_job', args, { code: 'download_outcome_unknown' })).toBeUndefined()
  expect(downloadSummary('dl_job', args, null)).toBeUndefined()
})
