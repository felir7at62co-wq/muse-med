/** Source playback stays local, version-bound and distinct from model listening. */
import { mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { parse } from 'yaml'
import { z } from 'zod'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import Llm, { LlmAdapter, createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import Prompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import Agents from '@deepseek-ai/dsh-agent'
import Loop from '@deepseek-ai/dsh-agent-loop'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { FsError } from '@deepseek-ai/dsh-fs'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Attachments from '@deepseek-ai/dsh-attachment-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { pcmWavDuration } from '@deepseek-ai/dsh-util-values'
import * as Discovery from '@deepseek-ai/dsh-tool-discovery'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Video from '../src/index.ts'
import { runMedia } from '../src/media.ts'

type Plan = { name: string; args: Record<string, unknown> }
class Model extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  plans: Plan[] = []
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const plan = this.plans.shift()
    if (plan === undefined) { yield { type: 'finish', reason: { kind: 'stop' } }; return }
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId(`clip-${this.requests.length}`),
      name: plan.name, arguments: JSON.stringify(plan.args) } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}
afterEach(() => { vi.restoreAllMocks() })

async function fixture(config: Partial<Video.Config> = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-source-audio-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const patch: unknown = parse(await readFile('apps/desktop-host/config/desktop.cordis.patch.yml', 'utf8'), {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
  })
  const plugin = z.object({ id: z.string().optional(), config: z.unknown().optional() })
  const entries = z.array(z.object({ insert: z.array(plugin).optional() })).parse(patch)
  const discovery = z.record(z.string(), z.unknown()).parse(
    entries.flatMap(row => row.insert ?? []).find(row => row.id === 'tool-discovery')?.config,
  )
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'llm', name: 'cordis:llm' }, { id: 'sessions', name: 'cordis:sessions' },
    { id: 'projections', name: 'cordis:projections' }, { id: 'prompt', name: 'cordis:prompt' },
    { id: 'tools', name: 'cordis:tools' }, { id: 'native', name: 'cordis:native' },
    { id: 'fs', name: 'cordis:fs', config: { cwd: root } },
    { id: 'cwd', name: 'cordis:cwd', config: { defaultDirectory: root } },
    { id: 'subprocess', name: 'cordis:subprocess' },
    { id: 'attachments', name: 'cordis:attachments', config: { dshHome: join(root, '.state') } },
    { id: 'policy', name: 'cordis:policy', config: { mode: 'danger-full-access', workspaceRoot: root } },
    { id: 'agents', name: 'cordis:agents' }, { id: 'loop', name: 'cordis:loop', config: { agents: [] } },
    { id: 'video', name: 'cordis:video', config: { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', maxConcurrent: 1, ...config } },
    { id: 'discovery', name: 'cordis:discovery', config: discovery },
  ], builtins: { llm: Llm, sessions: Sessions, projections: Projections, prompt: Prompt, tools: Tools, native: Native,
    fs: FsLocal, cwd: WorkingDirectory, subprocess: Subprocess, attachments: Attachments, policy: SandboxPolicy,
    agents: Agents, loop: Loop, video: Video, discovery: Discovery } })
  const model = new Model(); ctx.llm.registerAdapter(['synthetic'], model)
  const agent = await ctx.agentLoop.create(SessionId('source-audio'), { provider: 'synthetic', model: 'text-only' }, { cwd: root })
  const ffmpeg = await ctx.subprocess.resolveExecutable('ffmpeg')
  const source = join(root, 'source.mkv')
  await runMedia(ctx, [ffmpeg, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=navy:s=64x48:r=10:d=2',
    '-f', 'lavfi', '-i', 'aevalsrc=sin(2*PI*440*t)|-sin(2*PI*440*t):s=48000:d=2',
    '-c:v', 'libx264', '-threads', '1', '-c:a', 'pcm_s16le', '-shortest', source],
  { mode: 'danger-full-access', workspaceRoot: root }, undefined, { timeoutMs: 20_000, maxBytes: 4096, graceMs: 1000 })
  let count = 0
  const call = (args: Record<string, unknown>, signal = new AbortController().signal) => executeModelToolFixture(ctx, {
    name: 'video_audio_clip', callId: ToolCallId(`direct-${++count}`),
    arguments: { file_path: source, start_seconds: .3, end_seconds: 1.1, ...args }, agent, signal,
  })
  const video = [...ctx.loader.entries()].find(entry => entry.options.id === 'video')?.fiber
  if (video === undefined) throw new Error('Missing Loader-owned video plugin')
  return { root, ctx, source, agent, model, call, video }
}

it.each([false, true])('extracts complete antiphase stereo with complete review %s and no speech or model request', async (requireCompleteReview) => {
  const f = await fixture({ requireCompleteReview })
  let requests = 0
  f.ctx.provide('audioReviewTransport', { configuredRoutes: () => [{ provider: 'synthetic-audio', model: 'test' }],
    request: async () => { requests++; throw new Error('No paid route') } })
  const reply = await f.call({})
  expect(reply.isError, JSON.stringify(reply.content)).toBe(false)
  if (reply.value === undefined || reply.value === null || typeof reply.value !== 'object' || !('wav' in reply.value)) {
    throw new Error('Missing clip')
  }
  const value = reply.value
  const block = reply.content.find(item => item.type === 'file')
  if (block?.type !== 'file') throw new Error('Missing WAV attachment')
  const chunks: Uint8Array[] = []
  for await (const chunk of f.ctx.attachments.readFileStream(block.attachment)) chunks.push(chunk)
  const wav = Buffer.concat(chunks)
  expect(pcmWavDuration(wav)).toBeCloseTo(.8, 5)
  expect(value).toMatchObject({ status: 'replay_only', listening_verified: false, paid_request: false, channels: 2, sample_rate: 48_000,
    audio_start_seconds: .3, audio_end_seconds: 1.1, sha256: createHash('sha256').update(wav).digest('hex') })
  for (let offset = 44; offset + 4 <= wav.length; offset += 4) {
    expect(Math.abs(wav.readInt16LE(offset) + wav.readInt16LE(offset + 2))).toBeLessThanOrEqual(1)
  }
  expect(requests).toBe(0); expect(f.model.requests).toHaveLength(0)
})

it('discovers playback normally and logs the file while the next model request gets only a file handle', async () => {
  const f = await fixture()
  f.model.plans = [
    { name: 'tool_search', args: { query: '原片回听' } },
    { name: 'video_audio_clip', args: { file_path: f.source, start_seconds: .3, end_seconds: 1.1 } },
  ]
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '给我原视频这一小段原声，供我回听。' }] }))
  await f.agent.whenIdle()
  expect(f.model.requests).toHaveLength(3)
  expect(f.model.requests[0]!.tools?.some(tool => tool.name === 'video_audio_clip')).not.toBe(true)
  expect(f.model.requests[1]!.tools?.some(tool => tool.name === 'video_audio_clip')).toBe(true)
  const messages = f.agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(messages.every(message => !message.isError)).toBe(true)
  expect(messages.flatMap(message => message.content).some(block => block.type === 'file')).toBe(true)
  const serialized = JSON.stringify(f.model.requests[2]!.messages)
  expect(serialized).toContain('仅供回听，未听到')
  expect(serialized).not.toContain('"type":"file"')
  expect(serialized).not.toContain('"type":"audio"')
  const definition = f.model.requests[1]!.tools?.find(tool => tool.name === 'video_audio_clip')
  expect({ definition, requestToolNames: f.model.requests.map(request => request.tools?.map(tool => tool.name)),
    listeningVerified: false, paidRequest: false }).toMatchSnapshot()
})

it('rejects a stale expected source version before decoding', async () => {
  const f = await fixture()
  const target = await f.ctx.fs.resolve(f.source), before = await f.ctx.fs.stat(target)
  await writeFile(f.source, Buffer.concat([await readFile(f.source), Buffer.from('new-version')]))
  const spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const reply = await f.call({ source_version: before?.version })
  expect(reply).toMatchObject({ isError: true, error: { info: { code: 'VIDEO_AUDIO_CLIP_SOURCE_CHANGED' } } })
  expect(spawn).not.toHaveBeenCalled()
})

it('does not deliver a clip when the source changes during attachment commit', async () => {
  const f = await fixture(), save = f.ctx.attachments.saveFile.bind(f.ctx.attachments)
  vi.spyOn(f.ctx.attachments, 'saveFile').mockImplementation(async (input) => {
    const stored = await save(input)
    await writeFile(f.source, Buffer.concat([await readFile(f.source), Buffer.from('changed-during-commit')]))
    return stored
  })
  const reply = await f.call({})
  expect(reply).toMatchObject({ isError: true, error: { info: { code: 'VIDEO_AUDIO_CLIP_SOURCE_CHANGED' } } })
  expect(reply.content.some(block => block.type === 'file')).toBe(false)
})

it.each([1, 2])('keeps a filesystem permission refusal at read %i without returning audio', async (refusedAt) => {
  const f = await fixture(), read = f.ctx.fs.readByteRange.bind(f.ctx.fs)
  let count = 0
  vi.spyOn(f.ctx.fs, 'readByteRange').mockImplementation((...args) => {
    if (++count === refusedAt) throw new FsError('source read permission withdrawn', 'FS_PERMISSION_DENIED')
    return read(...args)
  })
  const reply = await f.call({})
  expect(reply).toMatchObject({ isError: true, error: { info: { code: 'FS_PERMISSION_DENIED' } } })
  expect(reply.content.some(block => block.type === 'file')).toBe(false)
})

it('rejects invalid intervals and complete-output overflow without publishing partial audio', async () => {
  const f = await fixture({ maxAudioClipSeconds: 1, maxAudioClipBytes: 44 })
  for (const args of [{ start_seconds: -1 }, { end_seconds: .3 }, { end_seconds: 2 }, { start_seconds: 1.8, end_seconds: 2.1 }]) {
    expect(await f.call(args)).toMatchObject({ isError: true, error: { info: { code: 'INVALID_ARGS' } } })
  }
  const reply = await f.call({})
  expect(reply).toMatchObject({ isError: true, error: { info: { code: 'VIDEO_AUDIO_CLIP_FAILED' } } })
  expect(reply.content.some(block => block.type === 'file')).toBe(false)
})

it('refuses a video without an audio track instead of reporting silence', async () => {
  const f = await fixture(), silent = join(f.root, 'no-audio.mkv'), ffmpeg = await f.ctx.subprocess.resolveExecutable('ffmpeg')
  await runMedia(f.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-i', f.source, '-map', '0:v:0', '-c', 'copy', '-an', silent],
    { mode: 'danger-full-access', workspaceRoot: f.root }, undefined, { timeoutMs: 20_000, maxBytes: 4096, graceMs: 1000 })
  expect(await f.call({ file_path: silent })).toMatchObject({ isError: true, error: { info: { code: 'VIDEO_AUDIO_CLIP_NO_AUDIO' } } })
})

it('reports a later first audio sample without inventing sound in the preceding video interval', async () => {
  const f = await fixture(), delayed = join(f.root, 'delayed-audio.mkv'), ffmpeg = await f.ctx.subprocess.resolveExecutable('ffmpeg')
  await runMedia(f.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-i', f.source,
    '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-af', 'asetpts=PTS+0.4/TB', '-c:a', 'pcm_s16le', delayed],
  { mode: 'danger-full-access', workspaceRoot: f.root }, undefined, { timeoutMs: 20_000, maxBytes: 4096, graceMs: 1000 })
  const reply = await f.call({ file_path: delayed, start_seconds: .1 })
  expect(reply.isError, JSON.stringify(reply.content)).toBe(false)
  expect(reply.value).toMatchObject({ requested_start_seconds: .1, audio_start_seconds: .4,
    audio_end_seconds: 1.1, duration_seconds: .7, listening_verified: false })
})

it('refuses extra channels instead of silently mixing them into a different playback source', async () => {
  const f = await fixture(), surround = join(f.root, 'three-channel.mkv'), ffmpeg = await f.ctx.subprocess.resolveExecutable('ffmpeg')
  await runMedia(f.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-i', f.source,
    '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-af', 'pan=3c|c0=c0|c1=c1|c2=c0', '-c:a', 'pcm_s16le', surround],
  { mode: 'danger-full-access', workspaceRoot: f.root }, undefined, { timeoutMs: 20_000, maxBytes: 4096, graceMs: 1000 })
  const reply = await f.call({ file_path: surround })
  expect(reply).toMatchObject({ isError: true, error: { info: { code: 'VIDEO_AUDIO_CLIP_FORMAT' } } })
  expect(reply.content.some(block => block.type === 'file')).toBe(false)
})

it('unloads the tool and waits for active media work to exit without publishing a clip', async () => {
  const f = await fixture(), spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const entered = Promise.withResolvers<boolean>()
  let exited = false
  vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation((spec) => {
    const isClip = spec.argv.includes('-filter_complex')
    const child = spawn(isClip ? { ...spec, argv: [spec.argv[0]!, '-re', ...spec.argv.slice(1)] } : spec)
    if (isClip) { void child.done.then(() => { exited = true }); entered.resolve(true) }
    return child
  })
  const pending = f.call({})
  expect(await entered.promise).toBe(true)
  await f.video.dispose()
  expect((await pending).isError).toBe(true)
  expect(exited).toBe(true)
  expect(f.ctx.tools.get('video_audio_clip')).toBeUndefined()
})
