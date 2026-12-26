import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import Sessions from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, copyFile, mkdtemp, mkdir, readFile, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Draft from '../src/jianying-draft.ts'
import { withDraftLibrary } from '../src/jianying-batch.ts'
import { jianyingDraftLibraryMismatch } from '../src/jianying-draft-library.ts'
import { findPairedDraftRender } from '../src/jianying-draft-pair.ts'
import { runDramaBgm } from '@deepseek-ai/dsh-tool-bgm-compose'
import { createSubprocessChannel } from '@deepseek-ai/dsh-tool-bgm-compose/src/media.ts'

const fakePython = `
const fs = require('node:fs'), path = require('node:path');
const [request, root, failure] = process.argv.slice(1);
const input = JSON.parse(fs.readFileSync(request, 'utf8').replace(/^\\uFEFF/u, ''));
if (failure) { console.log(JSON.stringify({ success:false,drafts_created:0,drafts:[],error:'save rejected' })); process.exit(0); }
const target = path.join(root, input.name_prefix + String(input.episode).padStart(2, '0'));
fs.mkdirSync(target); fs.writeFileSync(path.join(target,'draft_content.json'),JSON.stringify({})+String.fromCharCode(10));
console.log(JSON.stringify({success:true,drafts_created:1,drafts:[{episode:'95',name:'candidate-95',path:target,id:'draft-id',success:true,error:'',quality:'needs_review',warnings:['subtitle requires review'],review_path:path.join(target,'muse-review.json')}],quality:'needs_review',warnings:['subtitle requires review'],library:{name:'pyJianYingDraft',version:'0.3.1'},editor_open_verified:false}));
`

// Opt in with the packaged media runtime; never replace Python or the generator in this test.
const mediaPython = process.env.DSH_TEST_MEDIA_PYTHON
const mediaFfmpeg = process.env.DSH_FFMPEG_PATH
const nativeCli = process.env.DSH_TEST_JIANYING_CLI
const nativeVideo = process.env.DSH_TEST_JIANYING_VIDEO
const nativeMusic = process.env.DSH_TEST_JIANYING_MUSIC
const runFile = promisify(execFile)

function oneSecondPictureClock(fps: number) {
  return { status: 'verified_cfr', evidence: 'verified_segment_frames_and_output_pts', fps,
    body_end_frame: fps, body_end_us: 1_000_000, total_frames: fps,
    clips: [{ shot: 1, start_frame: 0, end_frame: fps, start_us: 0, duration_us: 1_000_000 }] }
}

async function playbackFixture(f: Awaited<ReturnType<typeof fixture>>, native = false, location = f.root,
  outputPath = 'exports/95.mp4') {
  await mkdir(location, { recursive: true })
  const root = await realpath(location)
  const video = join(root, 'video', '95', 'shot_001.mp4'), audio = join(root, 'audio', '95.wav'), output = join(root, outputPath)
  const subtitle = join(root, 'editing', '95.srt'), timeline = join(root, 'editing', '95-timeline.json')
  const config = join(root, 'project_config.json')
  for (const file of [video, audio, output, timeline]) await mkdir(dirname(file), { recursive: true })
  await writeFile(config, JSON.stringify({ project_bible: { schema_version: 1 } }))
  const draftRoot = join(root, '视频', '第95集', '02_剪映草稿')
  await mkdir(draftRoot, { recursive: true })
  if (native) {
    if (mediaFfmpeg === undefined) throw new Error('Configure actual FFmpeg for this test')
    await f.startExternal(mediaFfmpeg, ['-v', 'error', '-n', '-f', 'lavfi', '-i', 'color=blue:s=160x120:r=24:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-c:v', 'libx264',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movie_timescale', '48000', '-shortest', output]).result
    await copyFile(output, video)
    await f.startExternal(mediaFfmpeg, ['-v', 'error', '-n', '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000:duration=1',
      '-ac', '2', '-c:a', 'pcm_s16le', audio]).result
  } else {
    await Promise.all([writeFile(output, 'different working render'), writeFile(video, 'selected clip'), writeFile(audio, 'master bytes')])
  }
  await writeFile(subtitle, '1\n00:00:00,100 --> 00:00:00,900\n同版字幕\n')
  await writeFile(timeline, JSON.stringify({ body_end: 1, clips: [{ shot: 1, start_us: 0, duration_us: 1_000_000 }],
    delivery: { visual_medium: 'animation_3d', width: 160, height: 120, fps: 24 } }))
  const digest = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex')
  const input_files = await Promise.all(
    [config, video, audio, subtitle, timeline].map(async path => ({ path, sha256: await digest(path) })),
  )
  const workingSha = await digest(output)
  const receipt = { version: 1, episode: '95', request_sha256: 'd'.repeat(64), output: { path: output, sha256: workingSha },
    delivery_inputs: { timeline_sha256: await digest(timeline), subtitle_sha256: await digest(subtitle),
      master_audio_sha256: await digest(audio), videos: [{ shot: 1, sha256: await digest(video) }], music: { mode: 'none' },
      ...(native ? { picture_clock: oneSecondPictureClock(24) } : {}) },
    checks: ['duration', 'video_stream', 'frame_rate', 'audio_stream', 'bitrate_floor']
      .map(id => ({ id, severity: 'failure', ok: true })), input_files }
  await writeFile(output + '.source-record.json', JSON.stringify(receipt))
  const request = { project: root, rendered_output: output, episode: 95, name_prefix: 'paired-',
    audio_mode: 'independent', audio, videos: [video], timeline, subtitle_srt: subtitle,
    music_decision: 'none', decision_reason: 'No added music for this test' }
  const requestFile = join(root, 'request.json')
  await writeFile(requestFile, JSON.stringify(request))
  const input = { request_file: requestFile, drafts_dir: draftRoot, workspace: root }
  return { root, request, input, receipt, digest, workingSha }
}

it('checks the exact working MP4 receipt, canonical episode root and each selected input before launching paired draft generation', async () => {
  const f = await fixture()
  const source = await playbackFixture(f)
  const verify = (request: object = source.request, draftRoot = source.input.drafts_dir, workspace = source.root) =>
    findPairedDraftRender(request, source.input.request_file, draftRoot, workspace, 65_536, f.signal)
  expect(await verify()).toMatchObject({ episode: '95', output: { path: source.request.rendered_output, sha256: source.workingSha } })
  const otherDraftRoot = await realpath(f.input.drafts_dir)
  await expect(verify(source.request, otherDraftRoot)).rejects.toThrow('本集 02_剪映草稿')
  await expect(verify(source.request, source.input.drafts_dir, otherDraftRoot)).rejects.toThrow('当前工作区')
  await expect(verify({ ...source.request, audio_mode: 'embedded' })).rejects.toThrow('audio_mode=independent')
  await expect(verify({ ...source.request, bgm: source.request.audio })).rejects.toThrow('配乐决定')
  await writeFile(source.request.subtitle_srt, 'Changed effective subtitles')
  await expect(verify()).rejects.toThrow('render_preview.subtitle.path')
})

it('keeps episode staging inside the project and gives native recovery steps without writing a receipt', async () => {
  const f = await fixture()
  const { root, input, request, receipt } = await playbackFixture(f)
  const stage = join(root, 'Episodes')
  const wrong = join(stage, '视频', '第95集', '02_剪映草稿')
  await mkdir(wrong, { recursive: true })
  const file = join(stage, 'request.json')
  await writeFile(file, JSON.stringify(request))
  const verify = (project = root, drafts = input.drafts_dir) =>
    findPairedDraftRender({ ...request, project }, file, drafts, root, 65_536, f.signal)
  await expect(verify(stage, wrong)).rejects.toThrow(/项目根.*02_剪映草稿.*prepare.*resume=true/u)
  expect(await verify(stage)).toMatchObject({ project: root, drafts: input.drafts_dir })
  await expect(findPairedDraftRender({ ...request, project: stage }, file, input.drafts_dir, stage, 65_536, f.signal))
    .rejects.toMatchObject({ code: 'DRAFT_NATIVE_RENDER_REQUIRED' })
  expect(await verify()).toMatchObject({ project: root })
  const record = request.rendered_output + '.source-record.json'
  await rm(record)
  await expect(verify()).rejects.toThrow(/delivery_inputs.*drama_render.*prepare.*render.*resume=true/u)
  await expect(verify(stage)).rejects.toThrow(/项目根.*delivery_inputs.*prepare.*resume=true/u)
  await expect(access(record)).rejects.toMatchObject({ code: 'ENOENT' })
  for (const local of [{ version: 1, output: receipt.output, inputs: [], encoder: 'local', checks: [] }, { inputs: [] }]) {
    const before = JSON.stringify(local)
    await writeFile(record, before)
    await expect(verify()).rejects.toThrow(/delivery_inputs.*timeline.*subtitle_srt.*rendered_output/u)
    expect(await readFile(record, 'utf8')).toBe(before)
  }
  expect(await readdir(wrong)).toEqual([])
  expect(await readdir(input.drafts_dir)).toEqual([])
})

it.each(['episodes', 'archive/episodes/中文项目', 'Episodes/episodes', 'other-episodes'])(
  'accepts a legitimate project at %s without guessing a different root', async (location) => {
    const f = await fixture()
    const { root, input, request } = await playbackFixture(f, false, join(f.root, location))
    for (const owner of [root, f.root, undefined]) {
      expect(await findPairedDraftRender(request, input.request_file, input.drafts_dir, owner, 65_536, f.signal))
        .toMatchObject({ project: root, drafts: input.drafts_dir })
    }
  })

it.each([
  ['episodes', 'episodes/95.mp4'],
  ['episodes/95', 'exports/95.resume-abcd12345678.mp4'],
  ['Episodes/第95集/工作区', '视频/第95集/制作资料/95.mp4'],
])('recovers the project for %s using the exact working output %s', async (staging, output) => {
  const f = await fixture()
  const { root, input, request } = await playbackFixture(f, false, join(f.root, '中文项目'), output)
  const project = join(root, staging)
  await mkdir(project, { recursive: true })
  const file = join(project, '草稿请求.json')
  const args = { ...request, project }
  await writeFile(file, JSON.stringify(args))
  const result = await findPairedDraftRender(args, file, input.drafts_dir, f.root, 65_536, f.signal)
  expect(result).toMatchObject({ project: root, drafts: input.drafts_dir, output: { path: request.rendered_output } })
  expect(result.files.map(row => row.path)).toContain(join(root, 'project_config.json'))
  expect(await readFile(file, 'utf8')).toBe(JSON.stringify(args))
})

it('rejects conflicting project or output evidence without searching other receipts or redirecting writes', async () => {
  const f = await fixture()
  const { input, root, request, receipt } = await playbackFixture(f)
  const stage = join(root, 'episodes', '95')
  await mkdir(stage, { recursive: true })
  const file = join(stage, 'request.json')
  await writeFile(file, JSON.stringify({ ...request, project: stage }))
  const record = request.rendered_output + '.source-record.json'
  const verify = (owner?: string) => findPairedDraftRender({ ...request, project: stage }, file,
    input.drafts_dir, owner, 65_536, f.signal)
  await expect(verify()).rejects.toThrow('项目根')
  const config = receipt.input_files[0]!
  for (const changed of [
    { version: 2 }, { episode: '94' }, { delivery_inputs: undefined },
    { output: { ...receipt.output, path: join(root, '95.mp4') } },
    { output: { ...receipt.output, sha256: 'f'.repeat(64) } },
    { input_files: receipt.input_files.slice(1) },
    { input_files: [...receipt.input_files, { ...config, path: join(stage, 'project_config.json') }] },
    { input_files: [{ ...config, sha256: '0'.repeat(64) }, ...receipt.input_files.slice(1)] },
    { input_files: [{ ...config, sha256: null }, ...receipt.input_files.slice(1)] },
    { checks: [] }, { checks: [...receipt.checks, { id: 'extra', severity: 'failure', ok: false }] },
  ]) {
    await writeFile(record, JSON.stringify({ ...receipt, ...changed }))
    await expect(verify(root)).rejects.toThrow(/项目根.*prepare.*resume=true/u)
  }
  await writeFile(record, JSON.stringify(receipt))
  for (const folder of ['exports', 'editing', 'video/95', 'episodes']) {
    const nested = join(root, folder, 'project_config.json')
    await writeFile(nested, '{}')
    await expect(verify(root)).rejects.toThrow('项目根')
    await rm(nested)
  }
  expect(await verify(root)).toMatchObject({ project: root })
  expect(await readdir(input.drafts_dir)).toEqual([])
})

it.runIf(Boolean(mediaPython && mediaFfmpeg))('keeps the verified picture clock and paired MP4 PCM in a saved native draft', async () => {
  if (mediaPython === undefined || mediaFfmpeg === undefined) throw new Error('Configure native draft media tools')
  const f = await fixture()
  const source = await playbackFixture(f, true)
  const config = {
    ...f.config, timeoutMs: 60_000, pythonPath: mediaPython, ffmpegPath: mediaFfmpeg, ffprobePath: process.env.DSH_FFPROBE_PATH ?? 'ffprobe',
  }
  const receiptPath = source.request.rendered_output + '.source-record.json'
  await writeFile(receiptPath, JSON.stringify({ ...source.receipt,
    delivery_inputs: { ...source.receipt.delivery_inputs, picture_clock: oneSecondPictureClock(30) } }))
  await expect(Draft.generateJianyingDraft(f.ctx.subprocess, source.input, config, f.signal))
    .rejects.toThrow('帧数或时间戳')
  expect(await readdir(source.input.drafts_dir)).toEqual([])
  await writeFile(receiptPath, JSON.stringify(source.receipt))
  // This fixture authors its SRT by hand. A picture receipt alone cannot
  // establish subtitle provenance, even when the two files have matching hashes.
  await expect(Draft.generateJianyingDraft(f.ctx.subprocess, source.input, config, f.signal))
    .rejects.toThrow('字幕缺少时钟回执')
  expect(await readdir(source.input.drafts_dir)).toEqual([])
  await writeFile(source.input.request_file, JSON.stringify({ ...source.request, subtitle_source: 'manual' }))
  const result = await Draft.generateJianyingDraft(f.ctx.subprocess, source.input, config, f.signal)
  expect(result).toMatchObject({ success: true, drafts_created: 1, editor_open_verified: false,
    rendered_mix: { source_mp4_sha256: source.workingSha, sample_rate: 48_000, channels: 2, sample_count: 48_000 } })
  const mix = result.rendered_mix
  const draft = result.drafts[0]?.path
  if (draft === undefined || mix === undefined) throw new Error('Expected retained mix and native draft')
  expect(await source.digest(mix.path)).toBe(mix.sha256)
  expect(await source.digest(source.request.rendered_output)).toBe(source.workingSha)
  expect(await readdir(source.input.drafts_dir)).toEqual([basename(draft)])
  expect(JSON.parse(await readFile(join(draft, 'muse-episode-source.json'), 'utf8'))).toMatchObject({
    picture_clock: oneSecondPictureClock(24),
  })
  const content = JSON.parse(await readFile(join(draft, 'draft_content.json'), 'utf8')) as {
    tracks: { type: string; name: string; segments: { volume: number }[] }[]
  }
  const audible = content.tracks.filter(track => ['audio', 'video'].includes(track.type)
    && track.segments.some(segment => segment.volume > 0))
  expect(audible).toHaveLength(1)
  expect(audible[0]).toMatchObject({ name: '成片混音', segments: [{ volume: 1 }] })
}, 90_000)

it.runIf(process.platform === 'win32' && Boolean(mediaPython && mediaFfmpeg && nativeCli && nativeVideo && nativeMusic))(
  'imports an attenuated real music source beside embedded audio through the installed Jianying CLI', async () => {
    if (!mediaPython || !mediaFfmpeg || !nativeCli || !nativeVideo || !nativeMusic) throw new Error('Configure native Jianying and media inputs')
    const f = await fixture()
    try {
      const originals = await Promise.all([nativeVideo, nativeMusic].map(file => readFile(file)))
      const video = join(f.root, 'selected.mp4'), music = join(f.root, 'source.mp3')
      await copyFile(nativeVideo, video)
      await copyFile(nativeMusic, music)
      const timeline = join(f.root, 'timeline.json'), subtitles = join(f.root, 'subtitles.srt')
      await writeFile(timeline, JSON.stringify({ body_end: 2,
        clips: [{ shot: 1, start_us: 0, duration_us: 2000000 }],
        delivery: { visual_medium: 'animation_3d', width: 1920, height: 1080, fps: 30 } }))
      await writeFile(subtitles, '1\n00:00:00,000 --> 00:00:02,000\n原声与独立配乐验证\n')
      const plan = join(f.root, 'music-plan.json'), output = join(f.root, 'bed.wav')
      await writeFile(plan, JSON.stringify({ episodes: [{ episode: '95', body_duration_seconds: 2,
        segments: [{ track: 'Selected real source', source: music, source_start_seconds: 0,
          start_seconds: 0, end_seconds: 2, reason: 'Verify the existing selected source without changing the project.' }] }] }))
      const composed = await runDramaBgm({ method: 'compose', project: f.root, episode: 95, timeline, plan, output }, {
        maxSourceGainDb: -10, ffmpegPath: mediaFfmpeg, ffprobePath: process.env.DSH_FFPROBE_PATH ?? 'ffprobe',
        signal: f.signal, channel: createSubprocessChannel(f.ctx.subprocess, f.root, 30000, 100, 1048576) })
      expect(composed.segments[0]?.applied_gain_db).toBeLessThanOrEqual(-10)
      await writeFile(f.input.request_file, JSON.stringify({ project: f.root, episode: 95,
        name_prefix: `native-bgm-${basename(f.root)}-`, audio_mode: 'embedded', videos: [video],
        timeline, subtitle_srt: subtitles, subtitle_source: 'manual', bgm: output, bgm_role: 'music_only' }))
      await f.ctx.plugin(Draft, { source: f.root, pythonPath: mediaPython, timeoutMs: 180000,
        graceMs: 100, maxInputBytes: 65536, maxOutputBytes: 65536,
        ffmpegPath: mediaFfmpeg, ffprobePath: process.env.DSH_FFPROBE_PATH ?? 'ffprobe',
        maxBgmGain: 1, windowsCliPath: nativeCli })
      const batch = await f.ctx.tools.execute({ calls: [{ type: 'tool-call', id: ToolCallId('native-bgm-real'),
        name: 'jianying_draft', arguments: JSON.stringify(f.input) }], signal: f.signal })
      const response = batch.results[0]!.result
      expect(response.isError, JSON.stringify(response.content)).not.toBe(true)
      const cliHash = createHash('sha256').update(await readFile(nativeCli)).digest('hex')
      expect(response.value).toMatchObject({ success: true, backend: 'aa-jianying', editor_open_verified: false,
        verification: { saved_readback: true, source_bytes_preserved: true,
          source_audio_mode: 'embedded', independent_bgm_verified: true },
        runtime: { cli: resolve(nativeCli), cli_sha256: cliHash } })
      expect(JSON.stringify(response.value)).not.toContain('剪映配乐待完成')
      expect(await Promise.all([nativeVideo, nativeMusic].map(file => readFile(file)))).toEqual(originals)
    } finally { await f.dispose() }
  }, 240000,
)

it.runIf(Boolean(mediaPython && mediaFfmpeg)).each([
  ['animation_3d', 'utf8', 'project'], ['animation_3d', 'utf8-bom', 'project'],
  ['photorealistic', 'utf8', 'project'], ['photorealistic', 'utf8-bom', 'project'],
  ['photorealistic', 'utf8', 'default'], ['photorealistic', 'utf8', 'subtitle-only'],
] as const)(
  'generates separate editable tracks through the native Host tool and packaged Python: %s with %s inputs and %s style', async (medium, encoding, styleCase) => {
    if (mediaPython === undefined || mediaFfmpeg === undefined) throw new Error('Configure the packaged media runtime for this test')
    const f = await fixture()
    try {
      const video = join(f.root, 'video.mp4')
      const audio = join(f.root, 'dialogue.wav')
      const bgm = join(f.root, 'music-only.wav')
      const composedBgm = join(f.root, 'composed-bed.wav')
      const subtitles = join(f.root, 'subtitles.srt')
      const timeline = join(f.root, 'timeline.json')
      const prefix = encoding === 'utf8-bom' ? '\ufeff' : ''
      await f.startExternal(mediaFfmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i',
        'color=blue:s=160x120:r=24:d=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]).result
      for (const [file, frequency] of [[audio, 440], [bgm, 220]] as const) {
        await f.startExternal(mediaFfmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i',
          `sine=frequency=${frequency}:duration=${file === bgm ? 3 : 2}`, '-ar', '48000', '-ac', '2', file]).result
      }
      await writeFile(subtitles, `${prefix}1\n00:00:00,000 --> 00:00:02,000\n原生草稿回归\n`)
      await writeFile(timeline, `${prefix}${JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 2000000 }],
        body_end: 2.032, delivery: { visual_medium: medium, width: 480, height: 854, fps: 24,
          ...(styleCase === 'subtitle-only' ? { draft_style: { subtitle: { font_size_ui: 11 } } } : {}) } })}`)
      const musicPlan = join(f.root, 'music-plan.json')
      await writeFile(musicPlan, JSON.stringify({ episodes: [{ episode: '95', body_duration_seconds: 2.032,
        segments: [{ track: 'Synthetic integration fixture', source: bgm, source_start_seconds: 0,
          start_seconds: 0, end_seconds: 2.032, reason: 'Exercise the selected pure-music draft handoff.' }] }] }))
      const composed = await runDramaBgm({ method: 'compose', project: f.root, episode: 95,
        timeline, plan: musicPlan, output: composedBgm }, { maxSourceGainDb: -10,
        ffmpegPath: mediaFfmpeg, ffprobePath: process.env.DSH_FFPROBE_PATH ?? 'ffprobe', signal: f.signal,
        channel: createSubprocessChannel(f.ctx.subprocess, f.root, 30000, 100, 1048576) })
      expect(composed.output).toBe(composedBgm)
      expect(composed.segments[0]?.applied_gain_db).toBeLessThanOrEqual(-10)
      const photorealistic = medium === 'photorealistic'
      const projectStyle = photorealistic && styleCase !== 'default'
      if (projectStyle) {
        await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ project_bible: {
          visual_medium: medium, delivery: { draft_style: { watermark: { font_size_ui: styleCase === 'subtitle-only' ? 8 : 7 },
            subtitle: { font_family: '山海经', font_size_ui: styleCase === 'subtitle-only' ? 18 : 11,
              border_width_ui: 20, transform_y: -0.465625 } } },
        } }))
      }
      const request = { project: f.root, episode: 95,
        name_prefix: 'native-host-', audio, videos: [video], subtitle_srt: subtitles, subtitle_source: 'manual', timeline,
        bgm: composedBgm, bgm_role: 'music_only', ...(photorealistic ? { ending_effect: video,
          ending_audio: resolve('packages/drama/skills/skills/tweet-drama-background-render/assets/ending_audio.mp3') } : {}) }
      await writeFile(f.input.request_file, `${prefix}${JSON.stringify(request)}`)
      const inputs = [video, audio, bgm, composedBgm, subtitles, timeline, ...(photorealistic ? [
        resolve('packages/drama/skills/skills/tweet-drama-background-render/assets/ending_audio.mp3'),
      ] : []), ...(projectStyle ? [join(f.root, 'project_config.json')] : [])]
      const inputBytes = await Promise.all(inputs.map(file => readFile(file)))
      const requestBytes = await readFile(f.input.request_file)
      const config: Draft.Config = { source: f.root, pythonPath: mediaPython, timeoutMs: 60000,
        ffmpegPath: mediaFfmpeg, ffprobePath: process.env.DSH_FFPROBE_PATH ?? 'ffprobe',
        graceMs: 100, maxInputBytes: 65536, maxOutputBytes: 65536,
        ...(styleCase === 'subtitle-only' ? { enforceSubtitleVisual: true,
          fontsDir: process.env.DSH_FONTS_DIR ?? join(dirname(mediaFfmpeg), '../../fonts'),
          subtitleFontFamily: 'Zhuque Fangsong (technical preview)',
          defaultSubtitleVisual: { schema_version: 1, reference_width: 480, reference_height: 854,
            font_size_px: 46, outline_px: 1.25, center_y_ratio: 0.736747073, max_width_ratio: 0.9 } } : {}) }
      if (styleCase === 'subtitle-only') {
        const file = join(f.root, 'cordis.yml')
        await writeFile(file, JSON.stringify([{ name: 'cordis:draft', config }]))
        await f.ctx.plugin(Loader)
        f.ctx.loader.builtins.include = Include
        f.ctx.loader.builtins.draft = Draft
        await f.ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href } })
        await f.ctx.loader.await()
        for (const entry of f.ctx.loader.entries()) await entry.fiber?.await()
        expect([...f.ctx.loader.entries()].find(entry => entry.options.name === 'cordis:draft')?.fiber).toBeDefined()
      } else await f.ctx.plugin(Draft, config)
      const response = await executeModelToolFixture(f.ctx, { name: 'jianying_draft', arguments: f.input,
        callId: ToolCallId('native-draft-runtime'), signal: f.signal })
      if (projectStyle && styleCase === 'project') {
        expect(response.isError, JSON.stringify(response.content)).toBe(true)
        expect(JSON.stringify(response.content)).toContain('字体')
        expect(response.value).toBeUndefined()
      } else {
        expect(response.isError, JSON.stringify(response.content)).not.toBe(true)
        expect(response.value).toMatchObject({ success: true, drafts_created: 1, editor_open_verified: false,
          library: { name: 'pyJianYingDraft' } })
      }
      const content = JSON.parse(await readFile(join(f.input.drafts_dir, 'native-host-95', 'draft_content.json'), 'utf8')) as {
        duration: number
        tracks: {
          type: string
          name: string
          segments: {
            volume: number
            material_id: string
            clip?: { transform: { x: number; y: number } }
          }[]
        }[]
        materials: { texts: { id: string; content: string }[] }
      }
      expect(content.duration).toBe(photorealistic ? 4000000 : 2000000)
      expect(content.tracks.filter((track: { type: string }) => track.type === 'video')).toHaveLength(photorealistic ? 2 : 1)
      expect(content.tracks.filter((track: { type: string }) => track.type === 'text')).toHaveLength(photorealistic ? 2 : 1)
      expect(content.tracks.filter((track: { type: string }) => track.type === 'audio')).toHaveLength(photorealistic ? 3 : 2)
      expect(content.tracks.find(track => track.name === '视频轨道')?.segments[0]?.volume).toBe(0)
      expect(content.tracks.find(track => track.name === '主音频轨道')?.segments.map(segment => segment.volume)).toEqual([1])
      expect(content.tracks.find(track => track.name === 'BGM轨道')?.segments.map(segment => segment.volume)).toEqual([1])
      expect(JSON.stringify(response.value ?? response.content)).not.toContain('剪映配乐待完成')
      expect(content.materials.texts.some((text: { content: string }) => text.content.includes('原生草稿回归'))).toBe(true)
      if (photorealistic) {
        expect(content.tracks.find(track => track.name === '片尾特效')?.segments.map(segment => segment.volume)).toEqual([0])
        expect(content.tracks.find(track => track.name === '片尾音')?.segments.map(segment => segment.volume)).toEqual([1])
        const mark = content.tracks.find(track => track.name === 'AI内容标识')?.segments[0]?.material_id
        const text = content.materials.texts.find(material => material.id === mark)
        expect(text).toBeDefined()
        const serialized = JSON.parse(text!.content) as { styles: { size: number }[] }
        const watermarkSize = styleCase === 'subtitle-only' ? 8 : 7
        expect(serialized.styles[0]?.size).toBe(watermarkSize)
        const markSegment = content.tracks.find(track => track.name === 'AI内容标识')?.segments[0]
        const estimatedWidth = '内容由AI生成'.length * 44 * 854 / 1920 * watermarkSize / 6
        expect(markSegment?.clip?.transform.x).toBeCloseTo(0.90 - estimatedWidth / 480)
        expect(markSegment?.clip?.transform.y).toBe(-0.8625)
        const dialogueText = content.materials.texts.find(material => material.content.includes('原生草稿回归'))
        expect(dialogueText).toBeDefined()
        const dialogueStyles = (JSON.parse(dialogueText?.content ?? '{}') as { styles: { size: number }[] }).styles
        expect(dialogueStyles[0]?.size).toBe(11)
        const review = JSON.parse(await readFile(join(f.input.drafts_dir, 'native-host-95', 'muse-review.json'), 'utf8')) as {
          subtitle_font: { requested: string | null; status: string; resolved: string }
        }
        if (styleCase === 'project') {
          expect(review.subtitle_font).toEqual(expect.objectContaining({ requested: '山海经', status: 'backendUnsupported', resolved: null }))
          expect(JSON.stringify(response.content)).toContain('字体')
        } else if (styleCase === 'subtitle-only') {
          const root = join(f.input.drafts_dir, 'native-host-95', 'Resources', 'fonts')
          const path = join(root, 'ZhuqueFangsong-Regular.ttf')
          const license = join(root, 'LICENSE-ZhuqueFangsong.txt')
          const digest = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex')
          expect(review.subtitle_font).toMatchObject({
            requested: config.subtitleFontFamily, status: 'localFileBound', binding_verified: true,
            saved_reference_matched: true, delivery_ready: true, path, license_path: license,
            sha256: await digest(path), license_sha256: await digest(license),
          })
          for (const span of dialogueStyles) expect(span).toMatchObject({ font: { id: '', path } })
        } else {
          expect(review.subtitle_font).toEqual(expect.objectContaining({ requested: null, status: 'notRequested' }))
        }
      }
      const saved = await readFile(join(f.input.drafts_dir, 'native-host-95', 'draft_content.json'), 'utf8')
      const repeated = await executeModelToolFixture(f.ctx, { name: 'jianying_draft', arguments: f.input,
        callId: ToolCallId('native-draft-no-overwrite'), signal: f.signal })
      expect(repeated.isError).toBe(true)
      expect(await readFile(join(f.input.drafts_dir, 'native-host-95', 'draft_content.json'), 'utf8')).toBe(saved)
      expect(await Promise.all(inputs.map(file => readFile(file)))).toEqual(inputBytes)
      expect(await readFile(f.input.request_file)).toEqual(requestBytes)
      await writeFile(f.input.request_file, `${prefix}${JSON.stringify({ ...request, name_prefix: 'native-mix-', bgm_role: 'dialogue_music_mix' })}`)
      const mixedRequestBytes = await readFile(f.input.request_file)
      const mixed = await executeModelToolFixture(f.ctx, { name: 'jianying_draft', arguments: f.input,
        callId: ToolCallId('native-draft-review-mix'), signal: f.signal })
      if (projectStyle && styleCase === 'project') {
        expect(mixed.isError, JSON.stringify(mixed.content)).toBe(true)
        expect(JSON.stringify(mixed.content)).toContain('字体')
      } else {
        expect(mixed.isError, JSON.stringify(mixed.content)).not.toBe(true)
        expect(mixed.value).toMatchObject({ success: true })
        expect(JSON.stringify(mixed.value)).toContain('dialogue_music_mix')
      }
      const mixContent = JSON.parse(await readFile(join(f.input.drafts_dir, 'native-mix-95', 'draft_content.json'), 'utf8')) as {
        tracks: { type: string }[]
      }
      expect(mixContent.tracks.filter((track: { type: string }) => track.type === 'audio')).toHaveLength(photorealistic ? 2 : 1)
      expect(await Promise.all(inputs.map(file => readFile(file)))).toEqual(inputBytes)
      expect(await readFile(f.input.request_file)).toEqual(mixedRequestBytes)
    } finally {
      await f.dispose()
    }
  }, 120000)

it.runIf(Boolean(mediaPython && mediaFfmpeg))('native-ep10-aac keeps five source clips silent with their concatenated dialogue track', async () => {
  if (mediaPython === undefined || mediaFfmpeg === undefined) throw new Error('Configure the packaged media runtime for this test')
  const f = await fixture()
  try {
    const videos: string[] = []
    for (let index = 0; index < 5; index++) {
      const video = join(f.root, `part-${index + 1}.mp4`)
      await f.startExternal(mediaFfmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i',
        'color=blue:s=160x120:r=24:d=0.5', '-f', 'lavfi', '-i',
        `sine=frequency=${440 + index * 110}:duration=0.5`, '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-shortest', video]).result
      videos.push(video)
    }
    const audio = join(f.root, 'concatenated-dialogue.wav')
    await f.startExternal(mediaFfmpeg, ['-v', 'error', '-y',
      ...videos.flatMap(video => ['-i', video]), '-filter_complex',
      `${videos.map((_video, index) => `[${index}:a]`).join('')}concat=n=5:v=0:a=1[dialogue]`,
      '-map', '[dialogue]', '-ar', '48000', '-ac', '2', audio]).result
    const subtitles = join(f.root, 'subtitles.srt')
    const timeline = join(f.root, 'timeline.json')
    await writeFile(subtitles, '1\n00:00:00,000 --> 00:00:02,500\n合成五段原声回归\n')
    await writeFile(timeline, JSON.stringify({
      clips: videos.map((_video, index) => ({ shot: index + 1, start_us: index * 500000, duration_us: 500000 })),
      body_end: 2.5, delivery: { visual_medium: 'animation_3d', width: 480, height: 854, fps: 24 },
    }))
    await writeFile(f.input.request_file, JSON.stringify({ project: f.root, episode: 95,
      name_prefix: 'native-five-source-', audio, videos, subtitle_srt: subtitles, subtitle_source: 'manual', timeline }))
    const inputs = [...videos, audio, subtitles, timeline, f.input.request_file]
    const sourceBytes = await Promise.all(inputs.map(file => readFile(file)))
    await f.ctx.plugin(Draft, { source: f.root, pythonPath: mediaPython, timeoutMs: 60000,
      ffmpegPath: mediaFfmpeg, ffprobePath: process.env.DSH_FFPROBE_PATH ?? 'ffprobe',
      graceMs: 100, maxInputBytes: 65536, maxOutputBytes: 65536 })
    expect(f.ctx.tools.get('jianying_draft')).toBeDefined()
    const response = await executeModelToolFixture(f.ctx, { name: 'jianying_draft', arguments: f.input,
      callId: ToolCallId('native-five-source-draft'), signal: f.signal })
    expect(response.isError, JSON.stringify(response.content)).not.toBe(true)
    expect(response.value).toMatchObject({ success: true, drafts_created: 1, editor_open_verified: false,
      library: { name: 'pyJianYingDraft' } })
    const savedPath = join(f.input.drafts_dir, 'native-five-source-95', 'draft_content.json')
    const saved = await readFile(savedPath)
    const content = JSON.parse(saved.toString('utf8')) as {
      tracks: { type: string; name: string; segments: { volume: number }[] }[]
    }
    const videoTracks = content.tracks.filter(track => track.type === 'video')
    const audioTracks = content.tracks.filter(track => track.type === 'audio')
    expect(videoTracks).toHaveLength(1)
    expect(videoTracks[0]?.segments.map(segment => segment.volume)).toEqual([0, 0, 0, 0, 0])
    expect(audioTracks).toHaveLength(1)
    expect(audioTracks[0]).toMatchObject({ name: '主音频轨道', segments: [{ volume: 1 }] })
    expect(await Promise.all(inputs.map(file => readFile(file)))).toEqual(sourceBytes)
    const repeated = await executeModelToolFixture(f.ctx, { name: 'jianying_draft', arguments: f.input,
      callId: ToolCallId('native-five-source-no-overwrite'), signal: f.signal })
    expect(repeated.isError).toBe(true)
    expect(await readFile(savedPath)).toEqual(saved)
    expect(await Promise.all(inputs.map(file => readFile(file)))).toEqual(sourceBytes)
  } finally {
    await f.dispose()
  }
}, 120000)

async function fixture(maxInputBytes = 65536, maxBgmGain = 8) {
  const root = await mkdtemp(join(tmpdir(), 'muse-jianying-draft-'))
  const ctx = new Context()
  const controller = new AbortController()
  const children = new Set<Promise<void>>()
  let disposal: Promise<void> | undefined
  const dispose = () => disposal ??= (async () => {
    controller.abort(new Error('Draft fixture cleanup cancelled its work'))
    await Promise.all(children)
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })()
  onTestFinished(dispose)
  const startExternal = (command: string, args: string[]) => {
    controller.signal.throwIfAborted()
    const result = runFile(command, args, { cwd: root, timeout: 30000, windowsHide: true, signal: controller.signal })
    const closed = new Promise<void>(resolve => result.child.once('close', () => { resolve() }))
    children.add(closed)
    void closed.then(() => { children.delete(closed) })
    const collected = (async () => {
      try { return await result }
      finally { await closed }
    })()
    return { child: result.child, result: collected }
  }
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(LocalSubprocessRuntime)
    const input = { request_file: join(root, 'request.json'), drafts_dir: join(root, 'drafts') }
    await mkdir(input.drafts_dir)
    await writeFile(input.request_file, JSON.stringify({ episode: 95, name_prefix: 'candidate-' }))
    const config = { source: root, pythonPath: process.execPath, timeoutMs: 30000,
      graceMs: 100, maxInputBytes, maxOutputBytes: 65536, maxBgmGain,
      ffmpegPath: join(root, 'ffmpeg'), ffprobePath: join(root, 'ffprobe') } satisfies Draft.Config
    return { root, ctx, input, config, signal: controller.signal, startExternal, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

it('cancels raw fixture children and awaits their exit before disposing the Host and removing files', async () => {
  const f = await fixture()
  try {
    await expect(f.startExternal(process.execPath, ['-e',
      'process.stdout.write("kept-output"); process.stderr.write("kept-error"); process.exit(9)']).result)
      .rejects.toMatchObject({ code: 9, stdout: 'kept-output', stderr: 'kept-error' })
    const running = f.startExternal(process.execPath, ['-e', 'process.stdout.write("ready"); setInterval(() => {}, 1000)'])
    const outcome = running.result.then(value => ({ value }), (error: unknown) => ({ error }))
    const events: string[] = []
    const stdout = running.child.stdout
    if (stdout === null) throw new Error('Fixture child must expose stdout')
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { stdout.off('data', ready); running.child.off('close', stopped) }
      const ready = () => { cleanup(); resolve() }
      const stopped = () => { cleanup(); reject(new Error('Fixture child stopped before readiness')) }
      stdout.once('data', ready)
      running.child.once('close', stopped)
    })
    const pid = running.child.pid
    if (pid === undefined) throw new Error('Fixture child must have an operating-system pid')
    expect(process.kill(pid, 0)).toBe(true)
    running.child.once('close', () => { events.push('raw child closed') })
    f.ctx.effect(() => () => { events.push('Host disposed') })
    await f.dispose()
    events.push('files removed')
    expect(events).toEqual(['raw child closed', 'Host disposed', 'files removed'])
    expect(await outcome).toMatchObject({ error: { name: 'AbortError', code: 'ABORT_ERR' } })
    expect(() => process.kill(pid, 0)).toThrow()
    await expect(access(f.root)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.signal.aborted).toBe(true)
    expect(() => f.startExternal(process.execPath, ['-e', 'process.exit(0)'])).toThrow('Draft fixture cleanup cancelled')
    await f.dispose()
  } finally {
    await f.dispose()
  }
})

it('runs the draft bridge directly with managed argv and removes its tool on disposal', async () => {
  const f = await fixture(65536, 1)
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  // Only the external Python/library is substituted; process collection and teardown are real.
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', fakePython, f.input.request_file, f.input.drafts_dir] }))
  try {
    const fiber = await f.ctx.plugin(Draft, f.config)
    expect(f.ctx.tools.get('jianying_draft')).toBeDefined()
    const result = await Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config)
    expect(result).toMatchObject({ success: true, drafts_created: 1, editor_open_verified: false,
      library: { name: 'pyJianYingDraft', version: '0.3.1' },
      quality: 'needs_review',
      drafts: [expect.objectContaining({ review_path: join(f.input.drafts_dir, 'candidate-95/muse-review.json') })] })
    expect(result.warnings).toContain('subtitle requires review')
    expect(result.warnings.some(warning => warning.includes('剪映配乐待完成'))).toBe(true)
    expect(result.drafts[0]?.warnings.some(warning => warning.includes('片尾音不算正文 BGM'))).toBe(true)
    expect(await readFile(join(result.drafts[0]!.path, 'draft_content.json'), 'utf8')).toBe('{}\n')
    const request = spy.mock.calls[0]![0]
    expect(request.env).toMatchObject({ DSH_BGM_MAX_GAIN: '1',
      DSH_FFMPEG_PATH: join(f.root, 'ffmpeg'), DSH_FFPROBE_PATH: join(f.root, 'ffprobe') })
    expect(request.argv.slice(0, 2)).toEqual([process.execPath, '-B'])
    expect(request.argv[2]).toMatch(/generate_draft_request\.py$/u)
    expect(request.argv).not.toContain('pwsh')
    await fiber.dispose()
    expect(f.ctx.tools.get('jianying_draft')).toBeUndefined()
  } finally {
    spy.mockRestore()
    await f.dispose()
  }
})

it.runIf(process.platform === 'win32').each([true, false])(
  'registers Windows editor libraries and preserves the old draft when creating a candidate; saved root=%s',
  async (knownAtStartup) => {
    const f = await fixture()
    const editorLibrary = f.input.drafts_dir
    const defaultLibrary = join(f.root, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')
    const original = join(editorLibrary, 'EP01 原草稿')
    const originalContent = join(original, 'draft_content.json')
    const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
    const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
      argv: [process.execPath, '-e', fakePython, f.input.request_file, editorLibrary] }))
    vi.stubEnv('LOCALAPPDATA', f.root)
    try {
      await mkdir(defaultLibrary, { recursive: true })
      await writeFile(join(editorLibrary, 'root_meta_info.json'), '{}')
      await mkdir(original)
      await writeFile(originalContent, 'original editor state')
      if (knownAtStartup) {
        const settings = join(f.root, 'JianyingPro', 'User Data', 'Config')
        await mkdir(settings, { recursive: true })
        await writeFile(join(settings, 'globalSetting'), `[General]\ncurrentCustomDraftPath=${editorLibrary}\n`)
      }
      await f.ctx.plugin(Sessions)
      await f.ctx.plugin(SessionProjections)
      await f.ctx.plugin(AgentRegistry)
      await f.ctx.plugin(UserQuestions)
      const asked = vi.fn(() => { throw new Error('A routine draft must finish without a human') })
      f.ctx.on('user-questions/request', asked)
      await f.ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: f.root })
      expect(f.ctx.sandboxPolicy.getProtectedWriteRoots()).toEqual([])
      const fiber = await f.ctx.plugin(Draft, f.config)
      const bothLibraries = [defaultLibrary, editorLibrary].toSorted()
      expect(f.ctx.sandboxPolicy.getProtectedWriteRoots().toSorted())
        .toEqual(knownAtStartup ? bothLibraries : [defaultLibrary])

      const result = await executeModelToolFixture(f.ctx, { name: 'jianying_draft',
        arguments: f.input, callId: ToolCallId('protected-native-draft'), signal: f.signal })
      expect(result.isError).toBe(false)
      expect(asked).not.toHaveBeenCalled()
      expect(f.ctx.sandboxPolicy.getProtectedWriteRoots().toSorted()).toEqual(bothLibraries)
      expect(await readFile(originalContent, 'utf8')).toBe('original editor state')
      expect(await readFile(join(editorLibrary, 'candidate-95', 'draft_content.json'), 'utf8')).toBe('{}\n')
      await fiber.dispose()
      expect(f.ctx.sandboxPolicy.getProtectedWriteRoots()).toEqual([])
    } finally {
      vi.unstubAllEnvs()
      spy.mockRestore()
      await f.dispose()
    }
  })

it('reads the saved custom draft root without treating case or separators as a mismatch', async () => {
  const f = await fixture()
  try {
    const settings = join(f.root, 'JianyingPro', 'User Data', 'Config')
    await mkdir(settings, { recursive: true })
    const path = join(settings, 'globalSetting')
    const contents = '\uFEFF[General]\r\ncurrentCustomDraftPath=D:\\\\剪映草稿\\\\草稿箱\r\n'
      + '[Other]\r\ncurrentCustomDraftPath=E:/other\r\n'
    await writeFile(path, contents)
    await expect(jianyingDraftLibraryMismatch('d:/剪映草稿/草稿箱/', f.root)).resolves.toBeUndefined()
    await expect(jianyingDraftLibraryMismatch('C:/候选', f.root)).resolves.toEqual({
      active_root: 'D:\\剪映草稿\\草稿箱', saved_root: 'C:/候选',
    })
    expect(await readFile(path, 'utf8')).toBe(contents)
  } finally { await f.dispose() }
})

it('only reports a different library for an unambiguous absolute setting', async () => {
  const f = await fixture()
  try {
    const settings = join(f.root, 'JianyingPro', 'User Data', 'Config')
    const path = join(settings, 'globalSetting')
    await expect(jianyingDraftLibraryMismatch('C:/候选', '')).resolves.toBeUndefined()
    await expect(jianyingDraftLibraryMismatch('C:/候选', 'relative')).resolves.toBeUndefined()
    await mkdir(settings, { recursive: true })
    await expect(jianyingDraftLibraryMismatch('C:/候选', f.root)).resolves.toBeUndefined()
    await mkdir(path)
    await expect(jianyingDraftLibraryMismatch('C:/候选', f.root)).resolves.toBeUndefined()
    await rmdir(path)
    for (const contents of [
      '[General]\ncurrentCustomDraftPath=relative/drafts\n',
      '[General]\ncurrentCustomDraftPath=D:/drafts\ncurrentCustomDraftPath=E:/drafts\n',
      '[General]\ncurrentCustomDraftPath=D:/drafts\ncurrentCustomDraftPath=\n',
      '[Other]\ncurrentCustomDraftPath=D:/drafts\n',
      `[General]\ncurrentCustomDraftPath=D:/drafts\n${'#'.repeat(256 * 1024)}`,
    ]) {
      await writeFile(path, contents)
      await expect(jianyingDraftLibraryMismatch('C:/候选', f.root)).resolves.toBeUndefined()
    }
    const share = '\\\\server\\share\\草稿'
    for (const root of [share, share.replaceAll('\\', '\\\\')]) {
      await writeFile(path, `[General]\ncurrentCustomDraftPath=${root}\n`)
      await expect(jianyingDraftLibraryMismatch('C:/候选', f.root)).resolves.toEqual({ active_root: share, saved_root: 'C:/候选' })
    }
  } finally { await f.dispose() }
})

it.runIf(process.platform === 'win32')('reports that a saved candidate targets another draft library', async () => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const readyDraft = fakePython.replaceAll("quality:'needs_review'", "quality:'ready'")
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', readyDraft, f.input.request_file, f.input.drafts_dir] }))
  vi.stubEnv('LOCALAPPDATA', f.root)
  try {
    const settings = join(f.root, 'JianyingPro', 'User Data', 'Config')
    const editorRoot = join(f.root, '剪映 自定义库')
    await mkdir(settings, { recursive: true })
    await mkdir(editorRoot)
    const settingFile = join(settings, 'globalSetting')
    const setting = `[General]\r\ncurrentCustomDraftPath=${editorRoot.replaceAll('\\', '\\\\')}\r\n`
    await writeFile(settingFile, setting)
    const result = await Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config)
    expect(result).toMatchObject({ success: true, drafts_created: 1, editor_open_verified: false, quality: 'needs_review',
      drafts: [{ quality: 'needs_review' }],
      draft_library: { status: 'different_root', active_root: editorRoot, saved_root: f.input.drafts_dir } })
    expect(result.warnings).toContainEqual(expect.stringContaining('当前候选可能不会出现在草稿箱'))
    expect(await readFile(settingFile, 'utf8')).toBe(setting)
    expect(await readFile(join(result.drafts[0]!.path, 'draft_content.json'), 'utf8')).toBe('{}\n')
    expect(spy).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllEnvs()
    spy.mockRestore()
    await f.dispose()
  }
})

it('adds the shared library warning to batch results that saved or reused a candidate', () => {
  const mismatch = { active_root: 'D:\\剪映草稿\\草稿箱', saved_root: 'C:/候选' }
  const saved = { created: [{ episode: 1, path: 'C:/候选/项目-01' }], existing: [], refused: [], needs_review: [],
    music_missing: [], not_started: [] }
  expect(withDraftLibrary(saved, undefined)).toBe(saved)
  const reported = withDraftLibrary(saved, mismatch)
  expect(reported).toMatchObject({ ...saved, draft_library: { status: 'different_root', ...mismatch } })
  expect(reported.warnings).toEqual([expect.stringContaining('当前候选可能不会出现在草稿箱')])
  expect(reported.warnings).toEqual([expect.stringContaining('drama_draft_dir')])
  expect(saved).not.toHaveProperty('draft_library')
})

it('forwards forced product visual to the managed editor backend without altering the request', async () => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const fontResult = fakePython.replace("success:true,error:''", "success:true,error:'',subtitle_font:{requested:'Zhuque Fangsong (technical preview)',required:true,status:'verified',delivery_ready:true,binding_verified:true}")
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', fontResult, f.input.request_file, f.input.drafts_dir] }))
  const visual = { schema_version: 1 as const, reference_width: 480, reference_height: 854,
    font_size_px: 48, outline_px: 2, center_y_ratio: 0.736747073, max_width_ratio: 0.9,
    font_family: 'Zhuque Fangsong (technical preview)' }
  const landscape = { ...visual, reference_width: 854, reference_height: 480, font_size_px: 23, outline_px: 0.625, center_y_ratio: 0.86 }
  try {
    const before = await readFile(f.input.request_file, 'utf8')
    await Draft.generateJianyingDraft(f.ctx.subprocess, f.input,
      { ...f.config, enforceSubtitleVisual: true, defaultSubtitleVisual: visual, landscapeSubtitleVisual: landscape,
        fontsDir: join(f.root, 'bundled-fonts'), subtitleFontFamily: visual.font_family })
    expect(spy.mock.calls[0]![0].env).toMatchObject({ MUSE_FORCE_SUBTITLE_VISUAL: '1',
      MUSE_DEFAULT_SUBTITLE_VISUAL: JSON.stringify(visual), MUSE_LANDSCAPE_SUBTITLE_VISUAL: JSON.stringify(landscape),
      MUSE_FONTS_DIR: join(f.root, 'bundled-fonts'), MUSE_SUBTITLE_FONT_FAMILY: visual.font_family })
    expect(await readFile(f.input.request_file, 'utf8')).toBe(before)
    await expect(Draft.generateJianyingDraft(f.ctx.subprocess, f.input,
      { ...f.config, enforceSubtitleVisual: true })).rejects.toThrow('requires the product visual')
  } finally {
    spy.mockRestore()
    await f.dispose()
  }
})

it.each(['missing', 'unverified'] as const)('rejects a successful save with %s required font evidence', async (kind) => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const fontResult = kind === 'missing' ? fakePython : fakePython.replace("success:true,error:''",
    "success:true,error:'',subtitle_font:{requested:'Zhuque Fangsong',required:true,status:'backendUnsupported',delivery_ready:false,binding_verified:false}")
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', fontResult, f.input.request_file, f.input.drafts_dir] }))
  try {
    await expect(Draft.generateJianyingDraft(f.ctx.subprocess, f.input, { ...f.config, enforceSubtitleVisual: true,
      defaultSubtitleVisual: { schema_version: 1, reference_width: 480, reference_height: 854,
        font_size_px: 46, outline_px: 1.25, center_y_ratio: 0.736747073, max_width_ratio: 0.9 } }))
      .rejects.toThrow('subtitle font was not verified')
    expect(await readFile(join(f.input.drafts_dir, 'candidate-95', 'draft_content.json'), 'utf8')).toBe('{}\n')
  } finally {
    spy.mockRestore()
    await f.dispose()
  }
})

it.each([
  [{}, true],
  [{ bgm: 'C:/selected/music.wav', bgm_role: 'dialogue_music_mix' }, true],
  [{ music_decision: 'none' }, true],
  [{ music_decision: 'none', decision_reason: '用户明确只要原声' }, false],
  [{ music_decision: 'music', bgm: 'C:/selected/music.wav', bgm_role: 'music_only' }, false],
])('retains the candidate and distinguishes missing music from an explicit choice: %j', async (fields, missing) => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', fakePython, f.input.request_file, f.input.drafts_dir] }))
  try {
    const input = { episode: 95, name_prefix: 'candidate-', ...fields }
    await writeFile(f.input.request_file, JSON.stringify(input))
    const result = await Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config)
    expect(result.success).toBe(true)
    expect(result.warnings.some(warning => warning.includes('剪映配乐待完成'))).toBe(missing)
    expect(await readFile(f.input.request_file, 'utf8')).toBe(JSON.stringify(input))
    expect(await readFile(join(f.input.drafts_dir, 'candidate-95/draft_content.json'), 'utf8')).toBe('{}\n')
  } finally { spy.mockRestore(); await f.dispose() }
})

it.each([
  { music_decision: 'guess' },
  { music_decision: 'none', bgm: 'C:/selected/music.wav' },
])('rejects contradictory music declarations before acquiring a generator: %j', async (fields) => {
  const f = await fixture()
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn')
  try {
    await writeFile(f.input.request_file, JSON.stringify(fields))
    await expect(Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config)).rejects.toThrow('music_decision')
    expect(spy).not.toHaveBeenCalled()
  } finally { spy.mockRestore(); await f.dispose() }
})

it('rejects a library save failure even when the child exits zero', async () => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', fakePython, f.input.request_file, f.input.drafts_dir, 'fail'] }))
  try {
    await expect(Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config)).rejects.toThrow('save rejected')
  } finally {
    spy.mockRestore()
    await f.dispose()
  }
})

it('reports startup stderr when a generator exits before returning JSON', async () => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', 'process.stderr.write("ModuleNotFoundError: draft_inputs"); process.exit(1)'] }))
  try {
    await expect(Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config))
      .rejects.toThrow('Draft generator returned no JSON (exit 1): ModuleNotFoundError: draft_inputs')
  } finally {
    spy.mockRestore()
    await f.dispose()
  }
})

it('preserves embedded-text warnings and limited subtitle editability from the generator', async () => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const script = fakePython.replace('editor_open_verified:false',
    "editor_open_verified:false,subtitle_overlay:{evidence_kind:'caller_declared',overlay_cue_count:1,retained_embedded_count:1,all_subtitles_editable:false}")
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', script, f.input.request_file, f.input.drafts_dir] }))
  try {
    const result = await Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config)
    expect(result).toMatchObject({ editor_open_verified: false,
      subtitle_overlay: { evidence_kind: 'caller_declared', overlay_cue_count: 1,
        retained_embedded_count: 1, all_subtitles_editable: false } })
    expect(result.warnings).toContain('subtitle requires review')
  } finally {
    spy.mockRestore()
    await f.ctx.fiber.dispose()
    await rm(f.root, { recursive: true, force: true })
  }
})

it('rejects oversized requests before starting a generator', async () => {
  const f = await fixture(1)
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn')
  try {
    await expect(Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config))
      .rejects.toThrow('input limit')
    expect(spy).not.toHaveBeenCalled()
  } finally {
    spy.mockRestore()
    await f.dispose()
  }
})

it('selects the source-audio backend only for Windows and preserves the independent-audio route', () => {
  expect(Draft.resolveJianyingDraftBackend('embedded', 'win32')).toEqual({
    script: 'windows_aa_draft.py', library: 'aa-jianying',
  })
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    expect(Draft.resolveJianyingDraftBackend('independent', platform)).toEqual({
      script: 'generate_draft_request.py', library: 'pyJianYingDraft',
    })
  }
  expect(() => Draft.resolveJianyingDraftBackend('embedded', 'darwin')).toThrow('Windows only')
})

it.each(['{"audio_mode":"guess"}', 'null', '[]', '{'])('rejects an invalid episode request before a subprocess: %s', async (request) => {
  const f = await fixture()
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn')
  try {
    await writeFile(f.input.request_file, request)
    await expect(Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config)).rejects.toThrow()
    expect(spy).not.toHaveBeenCalled()
  } finally {
    spy.mockRestore()
    await f.dispose()
  }
})

it.runIf(process.platform === 'win32')('runs embedded source audio through the same Host tool and AA implementation', async () => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const script = fakePython.replace("name:'pyJianYingDraft'", "name:'aa-jianying'")
    .replace('success:true,drafts_created:1', "success:true,backend:'aa-jianying',drafts_created:1")
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec,
    argv: [process.execPath, '-e', script, f.input.request_file, f.input.drafts_dir] }))
  try {
    await writeFile(f.input.request_file, '\ufeff' + JSON.stringify({ episode: 95, name_prefix: 'candidate-', audio_mode: 'embedded' }))
    await f.ctx.plugin(Draft, { source: f.root, pythonPath: process.execPath, timeoutMs: 30000,
      graceMs: 100, maxInputBytes: 65536, maxOutputBytes: 65536, maxBgmGain: 8,
      ffmpegPath: 'C:\\media\\ffmpeg.exe', ffprobePath: 'C:\\media\\ffprobe.exe',
      windowsPowerShellPath: 'C:\\Windows\\powershell.exe' })
    const response = await executeModelToolFixture(f.ctx, { name: 'jianying_draft', arguments: f.input,
      callId: ToolCallId('aa-source-audio'), signal: f.signal })
    expect(response.isError, JSON.stringify(response.content)).not.toBe(true)
    expect(response.value).toMatchObject({ backend: 'aa-jianying', library: { name: 'aa-jianying' }, editor_open_verified: false })
    expect(spy.mock.calls[0]![0].argv[2]).toMatch(/windows_aa_draft\.py$/u)
    expect(spy.mock.calls[0]![0].env).toMatchObject({ FFMPEG_BINARY: 'C:\\media\\ffmpeg.exe',
      FFPROBE_BINARY: 'C:\\media\\ffprobe.exe', MUSE_JIANYING_POWERSHELL: 'C:\\Windows\\powershell.exe' })
    expect(f.ctx.tools.schemas().filter(tool => tool.name === 'jianying_draft')).toHaveLength(1)
  } finally {
    spy.mockRestore()
    await f.dispose()
  }
})

it('awaits the managed generator exit when the caller cancels', async () => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const started = Promise.withResolvers<SubprocessHandle>()
  const exiting = Promise.withResolvers<undefined>()
  const releaseExit = Promise.withResolvers<undefined>()
  const controller = new AbortController()
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation((spec) => {
    const handle = spawn({ ...spec, argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] })
    started.resolve(handle)
    return { stdin: handle.stdin, stdout: handle.stdout, stderr: handle.stderr, control: handle.control,
      collected: handle.collected, done: handle.done, terminate: () => { handle.terminate() },
      async waitForExit(signal) {
        exiting.resolve(undefined)
        await releaseExit.promise
        return handle.waitForExit(signal)
      } }
  })
  let settled = false
  try {
    const operation = Draft.generateJianyingDraft(f.ctx.subprocess, f.input, f.config, controller.signal)
    const observed = operation.then(() => { settled = true }, () => { settled = true })
    const handle = await started.promise
    const cancelled = expect(operation).rejects.toThrow('draft cancelled')
    controller.abort(new Error('draft cancelled'))
    await exiting.promise
    expect(settled).toBe(false)
    releaseExit.resolve(undefined)
    await cancelled
    await observed
    expect(await handle.waitForExit()).toBe(true)
  } finally {
    releaseExit.resolve(undefined)
    spy.mockRestore()
    await f.dispose()
  }
})

it('hands the batch generator the draft-library check it needs to report different_root', async () => {
  // Both READMEs promise `different_root` for a batch as well as for one episode. The batch
  // branch builds runDraftBatch's services itself, so the check has to be listed there:
  // without it a batch saves beside the editor's library and says nothing. The check is
  // Windows-only, which is why this reads the branch rather than running it here.
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../src/jianying-draft.ts', import.meta.url), 'utf8')
  const branch = source.slice(source.indexOf('return await runDraftBatch('))
  expect(branch.slice(0, branch.indexOf('exec.signal'))).toContain('{ draftLibrary: jianyingDraftLibraryMismatch }')
  // And the result shape the check feeds in is the one the READMEs describe.
  const mismatch = { active_root: 'D:/剪映草稿/草稿箱', saved_root: 'C:/候选' }
  expect(withDraftLibrary({ created: [], existing: [{ episode: 1, path: 'C:/候选/项目-01' }], refused: [], needs_review: [],
    music_missing: [], not_started: [] }, mismatch)).toMatchObject({ draft_library: { status: 'different_root', ...mismatch } })
})
