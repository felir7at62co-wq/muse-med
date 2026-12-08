/** Same-source trials retain exact picture/PCM while staying outside formal repair approval. */
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { fileSha256 } from '../src/cache.ts'
import { repairLocalClip } from '../src/local-clip.ts'
import { patchLocalDialogue } from '../src/local-dialogue-patch.ts'
import { sameSourceDialogueTrialSchema, trialSameSourceDialogue } from '../src/same-source-dialogue-trial.ts'
import { createMediaRunner, ffmpeg, ffprobe, hasFfmpeg } from './audio-ffmpeg-harness.ts'

async function fixture(channels: 1 | 2 = 2, volume = 1) {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'dsh-same-source-trial-')))
  const runner = createMediaRunner(), original = join(project, 'original.mp4')
  onTestFinished(async () => { await runner.dispose(); await rm(project, { recursive: true, force: true }) })
  const toolkit = { ffmpeg, ffprobe, channel: runner.channel }
  const encoded = await runner.runCommand(ffmpeg, ['-n', '-v', 'error', '-threads', '1',
    '-f', 'lavfi', '-i', 'testsrc2=size=128x96:rate=24:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=337:sample_rate=48000:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=823:sample_rate=48000:duration=2',
    '-filter_complex', `[1:a][2:a]concat=n=2:v=0:a=1,volume=${volume}[voice]`,
    '-map', '0:v:0', '-map', '[voice]', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p',
    '-ac', String(channels), '-c:a', 'aac', original])
  expect(encoded.code, encoded.stderr).toBe(0)
  const reordered = await repairLocalClip(toolkit, { project, episode: 14, input: original,
    frameRanges: [{ startFrame: 48, endFrame: 96 }, { startFrame: 0, endFrame: 48 }] })
  const recipe = { target: { startSample: 24_000, endSample: 33_600 },
    donor: { startSample: 120_000, endSample: 128_640 }, ambience: { startSample: 168_000, endSample: 168_960 },
    gain: .72, fadeSamples: 264 }
  const args = { project, episode: 14, reordered, recipe }
  const decode = async (path: string, name: string, playbackSamples: number) => {
    const clock = await runner.runCommand(ffprobe, ['-v', 'error', '-select_streams', 'a:0',
      '-show_entries', 'stream=sample_rate,channels,time_base,start_pts,duration_ts', '-of', 'json', path])
    expect(clock.code, clock.stderr).toBe(0)
    const { streams } = z.object({ streams: z.array(z.unknown()) }).parse(JSON.parse(clock.stdout))
    expect(streams).toEqual([
      { sample_rate: '48000', channels, time_base: '1/48000', start_pts: 0, duration_ts: playbackSamples },
    ])
    const output = join(project, name)
    // Raw AAC decoding can include encoder padding beyond the stream's playback duration.
    const result = await runner.runCommand(ffmpeg, ['-n', '-v', 'error', '-i', path, '-map', '0:a:0',
      '-af', `atrim=end_sample=${playbackSamples}`, '-c:a', 'pcm_s16le', '-f', 's16le', output])
    expect(result.code, result.stderr).toBe(0)
    const pcm = await readFile(output)
    expect(pcm.length).toBe(playbackSamples * channels * 2)
    return pcm
  }
  const video = async (path: string) => {
    const result = await runner.runCommand(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_packets',
      '-show_data_hash', 'sha256', '-show_entries', 'stream=time_base,start_pts,duration_ts:stream_tags=:stream_disposition=:packet=pts,dts,duration,flags,data_hash,size', '-of', 'json', path])
    expect(result.code, result.stderr).toBe(0)
    return result.stdout
  }
  return { args, runner, toolkit, decode, video }
}

it.skipIf(!hasFfmpeg).each([1, 2] as const)('preserves video packets and outside-target 48k PCM for %s channels', async (channels) => {
  const f = await fixture(channels)
  const noPadding = { ...f.args.recipe, donor: { startSample: 120_000, endSample: 129_600 }, ambience: undefined, fadeSamples: 1 }
  const args = channels === 1 ? { ...f.args, recipe: noPadding } : f.args
  const result = await trialSameSourceDialogue(f.toolkit, args)
  expect(result).toMatchObject({ kind: 'muse_same_source_dialogue_trial', version: 1, reordered: args.reordered,
    recipe: args.recipe, reviewStatus: 'pending_review', listeningVerified: false, sourceApproved: false,
    audio: { sampleRate: 48_000, sampleFormat: 's16le', channels, samples: 192_000 } })
  expect(await readdir(dirname(result.output.path))).toEqual(['clip.mp4', 'trial.json'])
  expect(sameSourceDialogueTrialSchema.parse(JSON.parse(await readFile(join(dirname(result.output.path), 'trial.json'), 'utf8')))).toEqual(result)
  expect(await fileSha256(result.output.path)).toBe(result.output.sha256)
  expect(await fileSha256(args.reordered.output.path)).toBe(args.reordered.output.sha256)
  expect(await f.video(result.output.path)).toBe(await f.video(args.reordered.output.path))
  const before = await f.decode(args.reordered.output.path, 'before-test.pcm', 192_000)
  const after = await f.decode(result.output.path, 'after-test.pcm', 192_000)
  const stride = channels * 2, start = args.recipe.target.startSample * stride, end = args.recipe.target.endSample * stride
  expect(after.subarray(0, start)).toEqual(before.subarray(0, start))
  expect(after.subarray(end)).toEqual(before.subarray(end))
  expect(after.subarray(start, start + stride)).toEqual(before.subarray(start, start + stride))
  expect(after.subarray(end - stride, end)).toEqual(before.subarray(end - stride, end))
  expect(result.audio.beforeSha256).not.toBe(result.audio.afterSha256)
  expect(result.audio.targetBeforeSha256).not.toBe(result.audio.targetAfterSha256)
}, 45_000)

it.skipIf(!hasFfmpeg)('rejects wrong SHA, overlap and invalid recipes without publishing or weakening cross-source rules', async () => {
  const f = await fixture()
  const editing = join(f.args.project, 'editing'), prior = await readdir(editing)
  const changed = { ...f.args.reordered, output: { ...f.args.reordered.output, sha256: 'a'.repeat(64) } }
  await expect(trialSameSourceDialogue(f.toolkit, { ...f.args, reordered: changed })).rejects.toThrow('摘要')
  await expect(trialSameSourceDialogue(f.toolkit, { ...f.args,
    reordered: { ...f.args.reordered, output: { ...f.args.reordered.output, sha256: 'invalid' } } })).rejects.toThrow('帧钟')
  const invalid = [
    { ...f.args.recipe, donor: f.args.recipe.target },
    { ...f.args.recipe, ambience: { startSample: 24_000, endSample: 24_960 } },
    { ...f.args.recipe, donor: { startSample: 120_000, endSample: 125_760 } },
    { ...f.args.recipe, fadeSamples: 481 }, { ...f.args.recipe, gain: 2.1 },
  ]
  for (const recipe of invalid) await expect(trialSameSourceDialogue(f.toolkit, { ...f.args, recipe })).rejects.toThrow('互不重叠')
  await expect(trialSameSourceDialogue(f.toolkit, { ...f.args,
    recipe: { ...f.args.recipe, target: { startSample: 192_000, endSample: 201_600 } } })).rejects.toThrow('采样窗口')
  await expect(trialSameSourceDialogue(f.toolkit, { ...f.args,
    reordered: { ...f.args.reordered, pictureClock: { status: 'unverified', matchingSamples: 0 } } })).rejects.toThrow('帧钟')
  expect(await readdir(editing)).toEqual(prior)
  await expect(patchLocalDialogue(f.toolkit, { project: f.args.project, episode: 14,
    target: { ...f.args.reordered.output, startMs: 500 }, donor: { ...f.args.reordered.output, startMs: 2500 }, durationMs: 180 }))
    .rejects.toThrow('两个不同')
}, 45_000)

it.skipIf(!hasFfmpeg)('rejects clipping and a failed or different readback without publishing', async () => {
  const f = await fixture(2, 6), editing = join(f.args.project, 'editing'), prior = await readdir(editing)
  await expect(trialSameSourceDialogue(f.toolkit, { ...f.args, recipe: { ...f.args.recipe, gain: 2 } })).rejects.toThrow('削波')
  expect(await readdir(editing)).toEqual(prior)
  const rejected = vi.fn(f.toolkit.channel.run).mockImplementation(async (command, args) => {
    if (args.includes('alac')) return { code: 37, stdout: '', stderr: 'fixture mux failure', interrupted: false, signal: null }
    return await f.toolkit.channel.run(command, args)
  })
  await expect(trialSameSourceDialogue({ ...f.toolkit, channel: { run: rejected } }, f.args)).rejects.toThrow('fixture mux failure')
  expect(await readdir(editing)).toEqual(prior)
  const altered = { run: async (command: string, args: readonly string[]) => {
    const outcome = await f.toolkit.channel.run(command, args)
    const path = args.at(-1)
    if (path?.endsWith('readback.pcm') && outcome.code === 0) {
      const bytes = await readFile(path); bytes[0] = (bytes[0]! + 1) % 256; await writeFile(path, bytes)
    }
    return outcome
  } }
  await expect(trialSameSourceDialogue({ ...f.toolkit, channel: altered }, f.args)).rejects.toThrow('逐样点')
  expect(await readdir(editing)).toEqual(prior)
  const occupiedReceipt = { run: async (command: string, args: readonly string[]) => {
    const outcome = await f.toolkit.channel.run(command, args)
    const path = args.at(-1)
    if (path?.endsWith('readback.pcm') && outcome.code === 0) {
      await writeFile(join(dirname(path), 'trial.json'), 'occupied receipt', { flag: 'wx' })
    }
    return outcome
  } }
  await expect(trialSameSourceDialogue({ ...f.toolkit, channel: occupiedReceipt }, f.args)).rejects.toHaveProperty('code', 'EEXIST')
  expect(await readdir(editing)).toEqual(prior)
  expect(await fileSha256(f.args.reordered.output.path)).toBe(f.args.reordered.output.sha256)
}, 45_000)

it.skipIf(!hasFfmpeg)('rejects a silent donor that would leave a silent target unchanged', async () => {
  const f = await fixture(1, 0)
  const editing = join(f.args.project, 'editing'), prior = await readdir(editing)
  await expect(trialSameSourceDialogue(f.toolkit, f.args)).rejects.toThrow('没有改变目标窗口')
  expect(await readdir(editing)).toEqual(prior)
  expect(await fileSha256(f.args.reordered.output.path)).toBe(f.args.reordered.output.sha256)
}, 45_000)
