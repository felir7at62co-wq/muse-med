import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const episode = '01'
const draftFiles = ['draft_content.json', 'draft_meta_info.json']
const receiptPath = 'transcript/jobs/synthetic-v1.json'
const historicalWarning = '先前的转写诊断只有 0 个词，字幕待复核。'
const noteRelative = 'video_tasks/episode-warnings/EP01.json'
const outputPath = 'exports/candidate.mp4'
const writeJson = async (path, value) => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value) + '\n', { flag: 'wx' })
}
const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex')

/** Seed only the synthetic provider and draft boundary after the real render recorded its inputs. */
export async function bindStageEvidence(cwd) {
  const project = await realpath(cwd)
  const output = join(project, outputPath)
  const source = JSON.parse(await readFile(output + '.source-record.json', 'utf8'))
  const rendered = source.delivery_inputs
  assert.equal(source.episode, episode)
  assert.equal(source.output.sha256, await hash(output))
  assert.equal(rendered.subtitle_display, 'external')
  assert.equal(rendered.videos.length, 1)
  assert.equal(rendered.videos[0].shot, 1)
  // This owner uses the no-formal-picture-clock fixture already used for the
  // animation delivery replay. The stricter PTS/native draft is a different owner.
  assert.equal(rendered.picture_clock, undefined)
  assert.equal(rendered.subtitle_visual_verification, undefined)

  const selected = join(project, 'video/01/shot_001.mp4')
  const prepared = JSON.parse(await readFile(join(project, 'editing/01-sources.json'), 'utf8'))
  const audio = prepared.shots[0].audio
  assert.equal(await hash(audio), rendered.videos[0].sha256)
  const subtitle = join(project, 'editing/01.srt')
  const timeline = join(project, 'editing/01-timeline.json')
  const materialClaims = new Map(source.input_files.map(file => [file.path, file.sha256]))
  assert.equal(materialClaims.get(selected), await hash(selected))
  assert.equal(materialClaims.get(subtitle), await hash(subtitle))
  assert.equal(materialClaims.get(timeline), await hash(timeline))
  assert.equal(materialClaims.get(selected), rendered.videos[0].sha256)
  assert.equal(materialClaims.get(subtitle), rendered.subtitle_sha256)
  assert.equal(materialClaims.get(timeline), rendered.timeline_sha256)
  const master = [...materialClaims].filter(([, value]) => value === rendered.master_audio_sha256)
    .map(([file]) => file).filter(file => file.endsWith('.wav'))
  assert.equal(master.length, 1)
  const materials = await Promise.all([timeline, subtitle, master[0], selected].map(async path => ({
    path, sha256: await hash(path),
  })))

  const draft = join(project, '02_剪映草稿', '第01集')
  const files = []
  for (const path of draftFiles) {
    await writeJson(join(draft, path), {})
    files.push({ path, sha256: await hash(join(draft, path)) })
  }
  await writeJson(join(draft, 'muse-episode-source.json'), {
    version: 1, episode, audio_mode: 'independent', track_verification: 'independent-v1',
    timeline_sha256: rendered.timeline_sha256, subtitle_sha256: rendered.subtitle_sha256,
    master_audio_sha256: rendered.master_audio_sha256, videos: rendered.videos, files, materials,
  })
  await writeJson(join(project, receiptPath), {
    status: 'complete', stem: 'synthetic', version: 1, source: audio, sourceSha256: rendered.videos[0].sha256,
  })
  const word = { text: '现在做饭', start: 1, end: 2 }
  await writeJson(join(project, 'transcript/raw/synthetic-v1.json'), [{ start: word.start, end: word.end, words: [word] }])
  await writeJson(join(project, 'speech-coverage.json'), {
    shots: [{ shot: 1, receipt: receiptPath }],
    display: { embedded: false, subtitle_sha256: rendered.subtitle_sha256,
      video_sha256: [rendered.videos[0].sha256] },
  })
  await writeJson(join(project, noteRelative), {
    script_id: '731', episode, output_sha256: source.output.sha256, warnings: [historicalWarning],
  })
  assert.ok(Number.isFinite(Date.parse(source.rendered_at)))
  return { subtitle, subtitleSha: rendered.subtitle_sha256, output, outputSha: source.output.sha256,
    renderedAt: source.rendered_at }
}

/** Check observed state and the actual tools' output without substituting a fake verdict. */
export async function assertHistoricalWarnings(cwd, report, bound) {
  const candidate = report.delivery_package
  assert.equal(candidate.status, 'candidate')
  assert.equal(await hash(candidate.video), bound.outputSha)
  const receipt = JSON.parse(await readFile(candidate.receipt, 'utf8'))
  const stateFolder = join(cwd, '_probe/delivery-config/episode-reviews', episode)
  const state = JSON.parse(await readFile(join(stateFolder, candidate.sha256 + '.json'), 'utf8'))
  assert.equal(state.status, 'verified')
  assert.equal(state.sha256, bound.outputSha)
  assert.equal('speech_pending' in receipt, false)
  assert.deepEqual(state.pending, [])
  const check = report.checks.find(item => item.id === 'speech_coverage')
  assert.ok(check?.ok)
  assert.match(check.detail, /无待核的声文决定/u)
  assert.deepEqual(report.historical_warnings, [historicalWarning])
  assert.ok(!report.warnings.includes(historicalWarning))
  assert.ok(!report.warnings.some(warning => warning.includes('画面、对白与字幕同步仍待内容验收')))
  const note = JSON.parse(await readFile(join(cwd, noteRelative), 'utf8'))
  assert.deepEqual(note.warnings, [historicalWarning])
  assert.equal(state.candidate_receipt, candidate.receipt)
  assert.equal('repair_subtitle' in state, false)
  assert.deepEqual(await readdir(stateFolder), [candidate.sha256 + '.json'])
  await assert.rejects(readdir(join(cwd, '00成片')), { code: 'ENOENT' })
  assert.equal(await hash(bound.subtitle), bound.subtitleSha)
  assert.equal(await hash(bound.output), bound.outputSha)
  return { stage: candidate.status, review: state.status, pending: state.pending,
    speechEvidence: check.id, historicalWarnings: report.historical_warnings }
}
