// The episode Session's scope guard, run against real directories, links and receipt files. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'vitest'
import { episodeGuard } from '../episode-scope.mjs'

const roots = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

/** A series directory with one episode's original, its own workspace, another drama and links to both. */
function layout() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'muse-episode-scope-')))
  roots.push(base)
  const drama = join(base, 'series', '原片'), workspace = join(base, 'series', 'episodes', '0001')
  mkdirSync(join(drama, 'sub'), { recursive: true })
  mkdirSync(workspace, { recursive: true })
  const video = join(drama, '0001.mp4')
  writeFileSync(video, 'episode one')
  const other = join(base, 'other-series')
  mkdirSync(other)
  writeFileSync(join(other, '0001.mp4'), 'another drama')
  symlinkSync(other, join(base, 'link-elsewhere'))
  symlinkSync(drama, join(base, 'link-to-own'))
  const guard = episodeGuard({ workspace, video, referenceFiles: [], skillFiles: undefined })
  return { base, drama, workspace, video, other, guard }
}

const call = (guard, name, args, callId = 'call-1') => guard({ name, callId, arguments: args })
const denied = outcome => outcome?.info?.code === 'TRANSCRIPTION_SCOPE'

test('drama_prep is allowed only for the directory holding this episode\'s original, in any spelling of it', () => {
  const h = layout()
  for (const directory of [h.drama, `${h.drama}/`, '../../原片', join(h.drama, 'sub', '..')]) {
    assert.equal(call(h.guard, 'drama_prep', { directory }), undefined, directory)
  }
  // A link that resolves to this episode's own directory is the same physical directory, so it is allowed.
  assert.equal(call(h.guard, 'drama_prep', { directory: join(h.base, 'link-to-own') }), undefined)
})

test('drama_prep is refused for another directory, a subdirectory, a parent, the workspace and a link elsewhere', () => {
  const h = layout()
  for (const directory of [h.other, join(h.drama, 'sub'), join(h.base, 'series'), '.', h.workspace, '/',
    join(h.base, 'link-elsewhere'), join(h.drama, 'missing'), h.video]) {
    const outcome = call(h.guard, 'drama_prep', { directory })
    assert.ok(denied(outcome), directory)
    assert.equal(outcome.reason, '预先处理只允许本集原片所在的那一个目录。', directory)
  }
})

test('drama_prep is refused with an extra argument or without its directory', () => {
  const h = layout()
  for (const args of [{ directory: h.drama, recursive: true }, {}, { directory: '' }, { directory: 7 }]) {
    const outcome = call(h.guard, 'drama_prep', args)
    assert.ok(denied(outcome), JSON.stringify(args))
    assert.equal(outcome.reason, '预先处理只接受一个原片目录参数。')
  }
})

test('the first screenplay recognition of the bound original is admitted once and leaves the admission marker', () => {
  for (const args of [{ input: '../../原片/0001.mp4' }, { inputs: ['../../原片/0001.mp4'] }]) {
    const h = layout()
    const start = { project: h.workspace, method: 'start', purpose: 'screenplay', language: 'zh', ...args }
    assert.equal(call(h.guard, 'audio_transcribe', start, 'call-start'), undefined, JSON.stringify(args))
    const marker = JSON.parse(readFileSync(join(h.workspace, '.recognition-admitted.json'), 'utf8'))
    assert.deepEqual(marker, { callId: 'call-start', video: h.video })
    // The marker refuses every later start, even an identical one.
    const again = call(h.guard, 'audio_transcribe', start, 'call-again')
    assert.ok(denied(again))
    assert.equal(again.reason, '本集已经提交。原收据缺失时保留现场并报告，不要重开任务。')
  }
})

test('a start is refused once a receipt exists, and for another method, purpose or source', () => {
  const h = layout()
  const start = { project: h.workspace, method: 'start', purpose: 'screenplay', input: h.video }
  for (const args of [{ ...start, method: 'refresh' }, { ...start, method: 'status' }, { ...start, purpose: 'subtitles' },
    { ...start, input: join(h.other, '0001.mp4') }, { ...start, input: undefined, inputs: [h.video, h.video] },
    { ...start, inputs: [h.video] }, { ...start, project: h.base }]) {
    assert.ok(denied(call(h.guard, 'audio_transcribe', args)), JSON.stringify(args))
  }
  assert.equal(existsSync(join(h.workspace, '.recognition-admitted.json')), false)
  mkdirSync(join(h.workspace, 'transcript', 'jobs'), { recursive: true })
  writeFileSync(join(h.workspace, 'transcript', 'jobs', '0001-v1.json'), '{}')
  const receipted = call(h.guard, 'audio_transcribe', start)
  assert.ok(denied(receipted))
  assert.equal(receipted.reason, '已有语音收据，查询原任务并沿用结果。')
  assert.equal(existsSync(join(h.workspace, '.recognition-admitted.json')), false)
})

test('inspect reads only an existing original receipt named NNNN-vN.json in this episode\'s jobs directory', () => {
  const h = layout()
  const jobs = join(h.workspace, 'transcript', 'jobs')
  mkdirSync(join(jobs, 'nested'), { recursive: true })
  writeFileSync(join(jobs, '0001-v2.json'), '{}')
  writeFileSync(join(jobs, 'draft.json'), '{}')
  writeFileSync(join(jobs, 'nested', '0001-v1.json'), '{}')
  mkdirSync(join(jobs, '0002-v1.json'))
  writeFileSync(join(h.workspace, '0001-v1.json'), '{}')
  const inspect = receipt => call(h.guard, 'audio_transcribe', { project: h.workspace, method: 'inspect', receipt })
  assert.equal(inspect('transcript/jobs/0001-v2.json'), undefined)
  assert.equal(inspect(join(jobs, '0001-v2.json')), undefined)
  for (const receipt of ['transcript/jobs/draft.json', 'transcript/jobs/nested/0001-v1.json', 'transcript/jobs/0002-v1.json',
    'transcript/jobs/0003-v1.json', '0001-v1.json', join(h.other, '0001-v1.json'), undefined]) {
    const outcome = inspect(receipt)
    assert.ok(denied(outcome), String(receipt))
    assert.equal(outcome.reason, '请用本集工具实际返回的原收据查询。')
  }
})

test('the episode prompt asks for read-ahead of this episode\'s own directory before the work starts', () => {
  const prompt = readFileSync(new URL('../episode-prompt.txt', import.meta.url), 'utf8')
  assert.match(prompt, /开工先调一次 drama_prep（directory="\{video_dir\}"）/u)
  assert.ok(prompt.indexOf('开工先调一次 drama_prep') < prompt.indexOf('用 video_inspect metadata'))
  assert.match(prompt, /video_ocr 返回 scan_status=preparing 时先做语音和看帧.*不在 bash 里另跑 FFmpeg 或 OCR/u)
})
