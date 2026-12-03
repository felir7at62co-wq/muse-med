// What the edit card shows of the host's episodes, what it hands back, and the message that asks for a segment to be made again.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { episodeOf, exportState, hostUrl, packagesOf, pathOfVideo, regenerateText, regenerationQuote, videoUrl, wireCut } from '../src/client/cut-card-model.js'

const BASE = 'https://muse.example/app/'
const url = path => videoUrl('S 1', path, BASE)

test('a video address is relative to the page, names the session and the file, and gives the file back', () => {
  assert.equal(url('/p/exports/cut/ep01/source.mp4'), 'https://muse.example/app/api/video?sessionId=S+1&path=%2Fp%2Fexports%2Fcut%2Fep01%2Fsource.mp4')
  assert.equal(pathOfVideo(url('/p/a b.mp4')), '/p/a b.mp4')
  assert.equal(pathOfVideo('not an address'), 'not an address')
  assert.equal(hostUrl('api/muse-cut/asset', { name: 'edit-card.js' }, BASE), 'https://muse.example/app/api/muse-cut/asset?name=edit-card.js')
})

test('an episode with its picture ready is shown as done with its shots, lines, saved cut and new versions', () => {
  const episode = {
    number: 2, state: 'done', video: '/p/s.mp4', shots: [{ id: 's1', ms: 4000 }], cues: [{ id: 'c1', startMs: 0, endMs: 1, text: 'a' }],
    cut: { version: 1, segments: [{ id: 'seg:s1', src: '/p/s.mp4', srcInMs: 0 }], transitions: [], cues: [] },
    versions: { 'seg:s1': { src: '/p/new.mp4', ms: 4100 } },
  }
  const shown = episodeOf(episode, url, new Set(['seg:s1', 'seg:s2']))
  assert.equal(shown.state, 'done')
  assert.equal(shown.video, url('/p/s.mp4'))
  assert.deepEqual(shown.versions, { 'seg:s1': { src: url('/p/new.mp4'), ms: 4100 } })
  assert.equal(shown.cut.segments[0].src, url('/p/s.mp4'))
  assert.deepEqual(shown.busy, ['seg:s2'], 'a segment that has its new version is no longer being made')
})

test('an episode whose picture is not ready is shown as being made, and a missing cut stays missing', () => {
  assert.deepEqual(episodeOf({ number: 3, state: 'make' }, url), { number: 3, state: 'make', versions: {}, busy: [], epoch: 0 })
  assert.equal(episodeOf({ number: 3, state: 'done' }, url).state, 'make', 'done without a picture cannot be edited yet')
  assert.equal('cut' in episodeOf({ number: 1, state: 'done', video: '/p/s.mp4', shots: [], cues: [] }, url), false)
})

test('the saved cut goes back to the host with file paths, not addresses', () => {
  const cut = { version: 1, episode: 1, segments: [{ id: 'a', src: url('/p/s.mp4') }, { id: 'b', src: url('/p/new.mp4') }], transitions: [] }
  assert.deepEqual(wireCut(cut).segments.map(segment => segment.src), ['/p/s.mp4', '/p/new.mp4'])
  assert.equal(cut.segments[0].src, url('/p/s.mp4'), 'the card keeps its own state')
})

test('the request names the episode, the segment, its shots and length, and what the Bot does next', () => {
  const text = regenerateText({ episode: 3, segment: 'seg:s4', shots: ['s4', 's5'], fromMs: 9500, ms: 5300 })
  for (const part of ['第 3 集', 'seg:s4', '镜头 s4、s5', '约 5.3 秒', '合成一条视频', '确认卡', 'muse_cut_version', 'episode=3', 'segment=seg:s4']) assert.ok(text.includes(part), part)
})

test('regenerating puts the segment into the message box: where it is, its lines, and that the person says how to change it first', () => {
  const request = { episode: 3, segment: 'seg:s4', shots: ['s4', 's5'], fromMs: 9500, ms: 5300, index: 2, atMs: 4000, toMs: 9300, lines: ['走', '快走'] }
  const quote = regenerationQuote('/p/剧/', request, [2])
  assert.equal(quote.label, '第 3 集 · 第 2 段 · 重新生成')
  assert.equal(quote.detail, '4.0–9.3 秒')
  for (const part of ['【剪辑卡·重新生成】第 3 集 · 第 2 段，剪辑后的 4.0–9.3 秒', '项目：/p/剧/', '这段字幕：走 / 快走', '这一段要怎么改', '先问他想怎么改', 'EP03-P2', '确认卡', 'muse_cut_version']) {
    assert.ok(quote.text.includes(part), part)
  }
  const bare = regenerationQuote('/p', { episode: 1, segment: 'seg:p1', shots: ['p1'], fromMs: 0, ms: 4200 })
  assert.equal(bare.detail, '约 4.2 秒')
  assert.ok(bare.text.includes('片段 seg:p1') && bare.text.includes('这段没有字幕'))
})

test('a run of shots of a video project is quoted as facts: where, how long, the ids to make it again with, its lines', () => {
  const place = { project_id: 'pj_0123456789abcdef', episode_id: 'ep_0123456789abcdef', shot_ids: ['sh_00000000000000a1', 'sh_00000000000000a2'] }
  const request = { episode: 2, segment: 'seg:sh_00000000000000a1', shots: place.shot_ids, fromMs: 0, ms: 4600, index: 3, atMs: 8000, toMs: 12600, lines: ['你来了'], place }
  const quote = regenerationQuote('/p/剧/', request)
  assert.equal(quote.label, '第 2 集 · 第 3–4 段 · 引用')
  assert.equal(quote.detail, '4.6 秒')
  assert.equal(quote.text, ['【剪辑卡·引用】第 2 集 · 第 3–4 段，剪辑后的 8.0–12.6 秒，共 4.6 秒', '项目：/p/剧/',
    '视频项目 pj_0123456789abcdef · 分集 ep_0123456789abcdef · 镜头 sh_00000000000000a1、sh_00000000000000a2', '这段字幕：你来了'].join('\n'))
  const one = regenerationQuote('/p', { ...request, shots: ['sh_00000000000000a1'], index: 1, lines: [], place: { ...place, shot_ids: ['sh_00000000000000a1'] } })
  assert.equal(one.label, '第 2 集 · 第 1 段 · 引用')
  assert.ok(one.text.endsWith('这段没有字幕'))
  assert.equal(regenerateText(request), '重新生成第 2 集的镜头 sh_00000000000000a1、sh_00000000000000a2（视频项目 pj_0123456789abcdef，分集 ep_0123456789abcdef，共 4.6 秒），合成一条视频重做。')
  const shown = episodeOf({ number: 2, state: 'make', shots: [{ id: 's1', ms: 5000 }], cues: [], byShot: true, place: { project_id: place.project_id, episode_id: place.episode_id },
    packages: [{ package: 1, name: '镜头 1', shots: [{ id: 's1', ms: 5000 }], status: 'making' }] }, url)
  assert.equal(shown.byShot, true)
  assert.deepEqual(shown.place, { project_id: place.project_id, episode_id: place.episode_id })
})

test('an episode that is not made but has a production plan opens as a plan, its arrived videos and saved placeholders as the card plays them', () => {
  const packages = [{ package: 1, name: 'EP02-P1', shots: [{ id: 's1', ms: 5000 }], status: 'ready', video: '/p/media/ep02/p1.mp4', ms: 5100 }, { package: 2, name: 'EP02-P2', shots: [{ id: 's2', ms: 4000 }], status: 'waiting' }]
  const cut = { version: 1, segments: [{ id: 'seg:s1', src: '/p/media/ep02/p1.mp4' }, { id: 'seg:s2', src: '', waiting: true }] }
  const shown = episodeOf({ number: 2, state: 'make', shots: [{ id: 's1', ms: 5000 }, { id: 's2', ms: 4000 }], cues: [], packages, cut }, url)
  assert.equal(shown.state, 'plan')
  assert.equal(shown.progress, 50)
  assert.equal(shown.packages[0].video, url('/p/media/ep02/p1.mp4'))
  assert.equal('video' in shown.packages[1], false)
  assert.deepEqual(shown.cut.segments.map(segment => segment.src), [url('/p/media/ep02/p1.mp4'), ''])
  assert.deepEqual(wireCut(shown.cut).segments.map(segment => segment.src), ['/p/media/ep02/p1.mp4', ''])
  assert.equal(episodeOf({ number: 3, state: 'make' }, url).state, 'make', 'without a plan it is shown as being made')
})

test('an episode carries the epoch that restarts the card on it, and a flag when the videos its cut reads changed', () => {
  const ready = { number: 1, state: 'done', video: '/p/s.mp4', shots: [], cues: [] }
  assert.equal(episodeOf(ready, url).epoch, 0)
  assert.equal(episodeOf(ready, url, new Set(), 3).epoch, 3)
  assert.equal('stale' in episodeOf(ready, url), false)
  assert.equal('stale' in episodeOf({ ...ready, stale: [] }, url), false)
  assert.equal(episodeOf({ ...ready, stale: ['/p/s.mp4'] }, url).stale, true)
  assert.equal('stale' in episodeOf({ number: 2, state: 'make', stale: ['/p/s.mp4'] }, url), false, 'an episode that is not ready shows no warning')
  const cut = { version: 1, revision: 7, sources: { '/p/s.mp4': '1:2' }, segments: [{ id: 'a', src: '/p/s.mp4' }] }
  const shown = episodeOf({ ...ready, cut }, url)
  assert.equal(shown.cut.revision, 7)
  assert.deepEqual(shown.cut.sources, { '/p/s.mp4': '1:2' })
})

test('the request also names the video packages of the shots, when the host knows them', () => {
  const shots = [{ id: 's1', package: 1 }, { id: 's2', package: 1 }, { id: 's3', package: 2 }, { id: 'p9' }]
  assert.deepEqual(packagesOf(shots, ['s3', 's2', 'p9', 'zz']), [1, 2])
  assert.deepEqual(packagesOf([], ['s1']), [])
  const request = { episode: 3, segment: 'seg:s2', shots: ['s2', 's3'], fromMs: 0, ms: 4500 }
  assert.ok(regenerateText(request, [1, 2]).includes('（它们在视频包 EP03-P1、EP03-P2 里）'))
  assert.equal(regenerateText(request).includes('视频包'), false)
})

test('an export is shown as the file it made, with the notes, or as why it made none', () => {
  assert.deepEqual(exportState('video', { output: '/p/exports/cut/ep01/ep01-cut.mp4', notes: ['whip-pan: approximated (slideleft)'] }),
    { status: 'done', kind: 'video', name: 'ep01-cut.mp4', path: '/p/exports/cut/ep01/ep01-cut.mp4', notes: ['whip-pan: approximated (slideleft)'] })
  assert.equal(exportState('video', { output: 'C:\\p\\ep02-cut.mp4' }).name, 'ep02-cut.mp4')
  assert.deepEqual(exportState('draft', { name: '剧-第01集-剪辑', path: '/drafts/剧-第01集-剪辑', notes: [] }),
    { status: 'done', kind: 'draft', name: '剧-第01集-剪辑', path: '/drafts/剧-第01集-剪辑', notes: [] })
  assert.deepEqual(exportState('video', { error: 'ffmpeg exited with 1' }, reason => `failed: ${reason}`), { status: 'failed', kind: 'video', message: 'failed: ffmpeg exited with 1' })
  assert.equal(exportState('draft', {}).status, 'failed', 'an answer without a place is not a draft')
})
