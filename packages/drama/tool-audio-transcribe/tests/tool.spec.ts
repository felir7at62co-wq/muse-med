/** Registered transcription calls keep account operations private and route receipt-bound requests. */
import { resolve } from 'node:path'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { Context } from '@deepseek-ai/cordis'
import { MuseAccountService, MuseAsrError, type MuseAccountStatus } from '@deepseek-ai/dsh-muse-account'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { createUserMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { apply, Config, type TranscribeReleaseGate } from '../src/index.ts'
import { finishAudioTranscription, pendingTranscriptionSources, probeMediaDuration, quoteAudioTranscriptions, refreshAudioTranscriptions, startAudioTranscription, startAudioTranscriptionBatch, type AudioBatchResult, type AudioRunResult, type AudioRefreshResult } from '../src/runner.ts'

vi.mock('../src/runner.ts', () => ({
  startAudioTranscription: vi.fn(async () => ({ status: 'processing', receipt: 'project/transcript/jobs/source-v1.json', job_id: 'job' })),
  startAudioTranscriptionBatch: vi.fn(async () => ({ items: [{ input: 'ep1.mp4', status: 'processing', receipt: 'project/transcript/jobs/ep1-v1.json', job_id: 'job' }] })),
  pendingTranscriptionSources: vi.fn(async () => []),
  probeMediaDuration: vi.fn(async () => 30),
  finishAudioTranscription: vi.fn(async () => ({ status: 'complete', receipt: 'project/transcript/jobs/source-v1.json', job_id: 'job' })),
  refreshAudioTranscriptions: vi.fn(async () => ({ items: [] })),
  quoteAudioTranscriptions: vi.fn(async () => ({ services: [], default: 'flash', routes: { subtitles: 'flash', screenplay: 'standard-v2' } })),
}))

type Agent = NonNullable<Parameters<typeof executeModelToolFixture>[1]['agent']>
const contexts: Context[] = []
const workspace = resolve('/workspace')
afterEach(async () => {
  vi.clearAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function fixture(gate?: TranscribeReleaseGate, nextStep: readonly UserMessage[] = []) {
  const ctx = new Context()
  contexts.push(ctx)
  if (gate !== undefined) ctx.provide('museTranscribeRelease', gate)
  const status = async (): Promise<MuseAccountStatus> => ({ state: 'signed-out' })
  await ctx.plugin(MuseAccountService, { controller: {
    details: async () => { throw new Error('Unused fixture details') }, usage: async () => { throw new Error('Unused fixture usage') },
    status, logout: status, login: async () => { throw new Error('login is not part of a model tool call') },
  } })
  await ctx.plugin(SystemPrompt).await()
  await ctx.plugin(ToolRuntime, {}).await()
  await ctx.plugin(NativeToolExecutor)
  const register = vi.spyOn(ctx.tools, 'register')
  const config = Config({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', commandTimeoutMs: 600_000,
    maxDurationSeconds: 18_000, chunkSeconds: 600, pollIntervalMs: 2000, maxAudioBytes: 100_000_000,
    uploadRetryBudgetMs: 120_000, maxBatchInputs: 10 })
  apply(ctx, config)
  const tool = register.mock.calls[0]?.[0]
  if (tool === undefined) throw new Error('audio_transcribe was not registered')
  const account: unknown = ctx.get('museAccount')
  if (!(account instanceof MuseAccountService)) throw new Error('Muse account service was not mounted')
  let count = 0
  const agent = { session: { header: { cwd: workspace } }, inbox: { nextStep } } as Agent
  return { tool, config, account, call: (args: Record<string, unknown>) => executeModelToolFixture(ctx, {
    callId: ToolCallId(`audio-${++count}`), name: 'audio_transcribe', arguments: args, signal: new AbortController().signal, agent,
  }) }
}

it('uses the Host account for start and preserves explicit language and purpose', async () => {
  const { call, tool, config, account } = await fixture()
  for (const fields of [{}, { language: 'auto', purpose: 'screenplay' }]) {
    const result = await call({ method: 'start', project: 'project', input: 'source.mp4', ...fields })
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ status: 'processing', job_id: 'job' })
    const args = vi.mocked(startAudioTranscription).mock.calls.at(-1)
    if (!args) throw new Error('Expected a transcription start call')
    const [project, input, language, receiver, options, unused, purpose, signal, pacing] = args
    expect([project, input, language, unused, purpose]).toEqual([resolve(workspace, 'project'), 'source.mp4',
      'language' in fields ? 'auto' : 'zh', undefined, 'purpose' in fields ? 'screenplay' : undefined])
    await expect(receiver.status({})).resolves.toEqual(await account.readLocalStatus())
    expect(options).toBe(config)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(pacing).toEqual({ retryBudgetMs: 120_000 })
  }
  expect(tool.parameters).not.toHaveProperty('properties.cookie')
  expect(tool.parameters).not.toHaveProperty('properties.token')
  // oxlint-disable-next-line typescript/unbound-method -- asserting the tool exposes no concurrency-safe method
  expect(tool.isConcurrencySafe).toBeUndefined()
})

it('routes inputs to one batch start with the configured upload pacing', async () => {
  const { call, config, account } = await fixture()
  const result = await call({ method: 'start', project: 'project', inputs: ['ep1.mp4', 'ep2.mp4'], purpose: 'screenplay' })
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({ items: [{ input: 'ep1.mp4', status: 'processing' }] })
  const args = vi.mocked(startAudioTranscriptionBatch).mock.calls[0]
  if (!args) throw new Error('Expected a batch transcription start call')
  const [project, inputs, language, receiver, options, unused, purpose, signal, pacing] = args
  expect([project, inputs, language, unused, purpose]).toEqual([resolve(workspace, 'project'), ['ep1.mp4', 'ep2.mp4'], 'zh', undefined, 'screenplay'])
  await expect(receiver.status({})).resolves.toEqual(await account.readLocalStatus())
  expect(options).toBe(config)
  expect(signal).toBeInstanceOf(AbortSignal)
  expect(pacing).toEqual({ retryBudgetMs: 120_000 })
  expect(startAudioTranscription).not.toHaveBeenCalled()
})

it.each([
  [{ input: 'ep1.mp4', inputs: ['ep2.mp4'] }, 'start accepts input or inputs, not both'],
  [{ inputs: [] }, 'inputs must list 1 to 10 files'],
  [{ inputs: Array.from({ length: 11 }, (_, index) => `ep${index + 1}.mp4`) }, 'inputs must list 1 to 10 files'],
  [{}, 'start requires input or inputs'],
] as const)('rejects start arguments %j before any runner call', async (fields, message) => {
  const { call } = await fixture()
  const result = await call({ method: 'start', project: 'project', ...fields })
  expect(result.isError).toBe(true)
  expect(result.error).toMatchObject({ message: `invalid arguments: ${message}`, info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } })
  expect(startAudioTranscription).not.toHaveBeenCalled()
  expect(startAudioTranscriptionBatch).not.toHaveBeenCalled()
})

it('validates a batch result that stops at a local error and explains a queue refusal once', async () => {
  const { call } = await fixture()
  const refusal = { status: 'processing', receipt: 'project/transcript/jobs/ep2-v1.json', job_id: 'job-2', error_code: 'queue_full',
    retry_after_seconds: 2, resume_status: { method: 'status', project: 'project', receipt: 'project/transcript/jobs/ep2-v1.json' } } as const
  const responses: AudioBatchResult[] = [
    { items: [{ input: 'ep1.mp4', status: 'processing', receipt: 'project/transcript/jobs/ep1-v1.json', job_id: 'job-1' },
      { input: 'ep2.mp4', error: 'Media duration exceeds the cloud transcription limit' }], not_started: ['ep3.mp4'], polling_note: 'note' },
    { items: [{ input: 'ep1.mp4', ...refusal }, { input: 'ep2.mp4', ...refusal }], not_started: ['ep3.mp4'], polling_note: 'note' },
  ]
  for (const [index, response] of responses.entries()) {
    vi.mocked(startAudioTranscriptionBatch).mockResolvedValueOnce(response)
    const result = await call({ method: 'start', project: 'project', inputs: ['ep1.mp4', 'ep2.mp4', 'ep3.mp4'] })
    expect(result.isError).toBe(false)
    expect(result.value).toEqual(response)
    expect(result.content).toEqual([
      ...(index === 1 ? [{ type: 'text', text: 'Muse 转写队列已满，请稍后重试' }] : []),
      { type: 'text', text: index === 1 ? '转写进度：第1项暂未推进、第2项暂未推进、另有 1 项本次未开始。'
        : '转写进度：第1项处理中、第2项出错、另有 1 项本次未开始。' },
      { type: 'text', text: JSON.stringify(response) },
    ])
  }
})

it('queries the original receipt and renders the canonical response', async () => {
  const { call, account, config } = await fixture()
  const result = await call({ method: 'status', project: 'project', receipt: 'original.json' })
  expect(finishAudioTranscription).toHaveBeenCalledOnce()
  const args = vi.mocked(finishAudioTranscription).mock.calls[0]
  if (!args) throw new Error('Expected a transcription status call')
  const [project, receipt, receiver, signal, allowResumeUpload] = args
  expect([project, receipt]).toEqual([resolve(workspace, 'project'), 'original.json'])
  await expect(receiver.status({})).resolves.toEqual(await account.readLocalStatus())
  expect(signal).toBeInstanceOf(AbortSignal)
  expect(allowResumeUpload).toBe(true)
  expect(args[6]).toEqual({ retryBudgetMs: 120_000 })
  const probe = args[5]?.probe
  if (probe === undefined) throw new Error('Expected the original staged-audio recovery probe')
  expect(await probe('original-staged.wav', signal)).toBe(30)
  expect(probeMediaDuration).toHaveBeenCalledWith('original-staged.wav', config, signal)
  expect(startAudioTranscription).not.toHaveBeenCalled()
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.value) }])
})

it('reports the batch stages in input order and points a timed-out item back to its original receipt', async () => {
  const { call } = await fixture()
  const stages = [{ status: 'complete' }, { status: 'silent' }, { status: 'failed' }, { status: 'processing', queued: true },
    { status: 'preparing' }, { status: 'submitting' }, { status: 'uncertain', error_code: 'upload-timeout', resume_status: {
      method: 'inspect', project: 'project', receipt: 'project/transcript/jobs/clip-7-v1.json',
    } }] as const
  const response: AudioBatchResult = { items: stages.map((stage, index) => ({
    ...stage, input: `clip-${index + 1}.mp4`, receipt: `project/transcript/jobs/clip-${index + 1}-v1.json`, job_id: `job-${index + 1}`,
  })), not_started: ['clip-8.mp4'] }
  vi.mocked(startAudioTranscriptionBatch).mockResolvedValueOnce(response)
  const result = await call({ method: 'start', project: 'project', inputs: [...response.items.map(item => item.input), 'clip-8.mp4'] })
  expect(result.value).toEqual(response)
  expect(result.content).toEqual([
    { type: 'text', text: '转写进度：第1项已完成、第2项无语音、第3项失败、第4项已排队、第5项提交中、第6项提交中、第7项待确认、另有 1 项本次未开始。' },
    { type: 'text', text: '本次未能确认转写状态。请用原收据查询，已受理的任务仍可继续处理。' },
    { type: 'text', text: JSON.stringify(response) },
  ])
})

it('routes inspect to the original receipt without permitting a recovery upload', async () => {
  const { call } = await fixture()
  const result = await call({ method: 'inspect', project: 'project', receipt: 'original.json', wait_seconds: 20 })
  expect(result.isError).toBe(false)
  expect(finishAudioTranscription).toHaveBeenCalledOnce()
  expect(vi.mocked(finishAudioTranscription).mock.calls[0]?.[4]).toBe(false)
  expect(vi.mocked(finishAudioTranscription).mock.calls[0]?.[5]).toMatchObject({ waitMs: 20_000, pollIntervalMs: 2000 })
  expect(vi.mocked(finishAudioTranscription).mock.calls[0]?.[6]).toEqual({ retryBudgetMs: 120_000 })
  expect(startAudioTranscription).not.toHaveBeenCalled()
})

it('returns observed speaker coverage as advisory result metadata', async () => {
  const { call } = await fixture()
  const response: AudioRunResult = { status: 'complete', receipt: 'project/transcript/jobs/source-v1.json', job_id: 'job',
    output_json: 'project/transcript/raw/source-v1.json', speaker_summary: {
      status: 'not_provided', total_segments: 2, labelled_segments: 0, unlabelled_segments: 2, observed_groups: 0,
      note: '本结果未提供说话人分组；结合画面核对角色。',
    } }
  vi.mocked(finishAudioTranscription).mockResolvedValueOnce(response)
  const result = await call({ method: 'inspect', project: 'project', receipt: response.receipt })
  expect(result.isError).toBe(false)
  expect(result.value).toEqual(response)
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(response) }])
})

it.each(['start', 'status'] as const)('explains a %s queue refusal without changing its recovery response', async (method) => {
  const { call } = await fixture()
  const response: AudioRunResult = { status: 'processing', receipt: 'project/transcript/jobs/source-v1.json',
    job_id: 'job', error_code: 'queue_full', retry_after_seconds: 2,
    resume_status: { method: 'status', project: 'project', receipt: 'project/transcript/jobs/source-v1.json' } }
  if (method === 'start') vi.mocked(startAudioTranscription).mockResolvedValueOnce(response)
  else vi.mocked(finishAudioTranscription).mockResolvedValueOnce(response)
  const result = await call({ method, project: 'project', input: 'source.mp4', receipt: response.receipt })
  expect(result.isError).toBe(false)
  expect(result.value).toEqual(response)
  expect(result.content).toEqual([
    { type: 'text', text: 'Muse 转写队列已满，请稍后重试' },
    { type: 'text', text: JSON.stringify(response) },
  ])
})

it.each(['upload_busy', 'request_rate', 'provider_rate', 'daily_quota', 'server-unavailable', 'response-invalid',
  'request-rejected', 'idempotency_conflict'] as const)('keeps %s distinct from a queue refusal', async (code) => {
  const { call } = await fixture()
  const response: AudioRunResult = { status: 'processing', receipt: 'project/transcript/jobs/source-v1.json',
    job_id: 'job', error_code: code }
  vi.mocked(finishAudioTranscription).mockResolvedValueOnce(response)
  const result = await call({ method: 'status', project: 'project', receipt: response.receipt })
  expect(result.value).toEqual(response)
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(response) }])
})

it('rejects incomplete and unsupported tool JSON before starting or querying a job', async () => {
  const { call } = await fixture()
  for (const args of [{ method: 'start', project: 'project' }, { method: 'status', project: 'project' },
    { method: 'inspect', project: 'project' },
    { method: 'unknown', project: 'project', input: 'source.mp4' }]) expect((await call(args)).isError).toBe(true)
  expect(startAudioTranscription).not.toHaveBeenCalled()
  expect(finishAudioTranscription).not.toHaveBeenCalled()
})

it('refreshes a list of receipts in one read-only call and summarizes it', async () => {
  const { call } = await fixture()
  const refreshed: AudioRefreshResult = { items: [
    { receipt: 'project/transcript/jobs/ep1-v1.json', job_id: 'a', status: 'complete',
      output_txt: 'project/transcript/raw/ep1-v1.txt' },
    { receipt: 'project/transcript/jobs/ep2-v1.json', job_id: 'b', status: 'processing' },
    { receipt: 'project/transcript/jobs/ap-v1.json', error: 'no such file' },
  ] }
  vi.mocked(refreshAudioTranscriptions).mockResolvedValueOnce(refreshed)
  const result = await call({ method: 'refresh', project: 'project', receipts: refreshed.items.map(item => item.receipt) })
  expect(result.isError).toBe(false)
  expect(refreshAudioTranscriptions).toHaveBeenCalledWith(resolve('/workspace', 'project'),
    refreshed.items.map(item => item.receipt), expect.anything(), expect.anything(), expect.anything())
  expect(result.value).toEqual({ refreshed: 3, items: refreshed.items })
  expect(result.content).toEqual([
    { type: 'text', text: '刷新 3 张收据：完成 1、无语音 0、失败或出错 1，其余仍在处理。' },
    { type: 'text', text: JSON.stringify({ refreshed: 3, items: refreshed.items }) },
  ])
})

it('refuses a refresh without receipts before querying anything', async () => {
  const { call } = await fixture()
  for (const args of [{ method: 'refresh', project: 'project' }, { method: 'refresh', project: 'project', receipts: [] }]) {
    expect((await call(args)).isError).toBe(true)
  }
  expect(refreshAudioTranscriptions).not.toHaveBeenCalled()
})

it('asks the transcription releases before start, refuses without starting, and passes each input\'s release on', async () => {
  const check = vi.fn<TranscribeReleaseGate['check']>(async ({ inputs }) => (inputs.length > 1
    ? { go: false, reason: '《project》第 2 集没有转写放行；请找 主编1 或主理人，用 transcribe_release 放行。' }
    : { go: true, releases: { [inputs[0]!]: 'r-1a2b3c4d' } }))
  const { call } = await fixture({ check })
  const refused = await call({ method: 'start', project: 'project', inputs: ['原片/0001.mp4', '原片/0002.mp4'] })
  expect(refused.isError).toBe(true)
  expect(JSON.stringify(refused)).toContain('第 2 集没有转写放行')
  expect(startAudioTranscriptionBatch).not.toHaveBeenCalled()
  expect(check.mock.calls[0]?.[0]).toMatchObject({ project: resolve(workspace, 'project'),
    inputs: [resolve(workspace, 'project', '原片/0001.mp4'), resolve(workspace, 'project', '原片/0002.mp4')], pendingSources: pendingTranscriptionSources })
  expect((await call({ method: 'start', project: 'project', input: '原片/0001.mp4' })).isError).toBe(false)
  const release = vi.mocked(startAudioTranscription).mock.calls.at(-1)?.[9]
  expect(release?.(resolve(workspace, 'project', '原片/0001.mp4'))).toBe('r-1a2b3c4d')
  await call({ method: 'inspect', project: 'project', receipt: 'transcript/jobs/source-v1.json' })
  expect(check).toHaveBeenCalledTimes(2)
})

it('releases the reserved backlog slot after a refused batch or a successful single start', async () => {
  const releaseReservation = vi.fn()
  const { call } = await fixture({ check: async () => ({ go: true, releases: {}, releaseReservation }) })
  vi.mocked(startAudioTranscriptionBatch).mockRejectedValueOnce(new Error('fixture upload failed'))
  expect((await call({ method: 'start', project: 'project', inputs: ['ep1.mp4'] })).isError).toBe(true)
  expect(releaseReservation).toHaveBeenCalledTimes(1)
  expect((await call({ method: 'start', project: 'project', input: 'ep1.mp4' })).isError).toBe(false)
  expect(releaseReservation).toHaveBeenCalledTimes(2)
})

it('starts without a release check where the Host has none', async () => {
  const { call } = await fixture()
  expect((await call({ method: 'start', project: 'project', input: 'source.mp4' })).isError).toBe(false)
  expect(vi.mocked(startAudioTranscription).mock.calls.at(-1)?.[9]).toBeUndefined()
})

it.each([
  { source: 'user', released: true },
  { source: 'tool-registry', released: false },
] as const)('releases an inspect wait only for a pending $source message', async ({ source, released }) => {
  const message = createUserMessage({ content: [{ type: 'text', text: 'pending input' }],
    source: source === 'user' ? { kind: 'user' } : { kind: 'tool-registry' } })
  const { call } = await fixture(undefined, [message])
  expect((await call({ method: 'inspect', project: 'project', receipt: 'original.json', wait_seconds: 20 })).isError).toBe(false)
  const options = vi.mocked(finishAudioTranscription).mock.calls[0]?.[5]
  expect(options?.release).toBeInstanceOf(AbortSignal)
  expect(options?.release?.aborted).toBe(released)
})

it('passes a release notice on in the start result and shows it first', async () => {
  const notice = '《project》第 1 集没有转写放行；请找 主编1 或主理人，用 transcribe_release 放行。现在是提醒档：这次照常提交了，已记为未放行；改成拦截档后，这样的提交会被拒绝。'
  const { call } = await fixture({ check: async ({ inputs }) => ({ go: true, releases: {}, notice: inputs.length > 0 ? notice : '' }) })
  const single = await call({ method: 'start', project: 'project', input: '原片/0001.mp4' })
  expect(single.isError).toBe(false)
  expect(single.value).toMatchObject({ status: 'processing', release_notice: notice })
  expect(JSON.stringify(single.content?.[0] ?? '')).toContain('现在是提醒档')
  const batch = await call({ method: 'start', project: 'project', inputs: ['原片/0001.mp4'] })
  expect(batch.value).toMatchObject({ release_notice: notice })
})

const OFFERED = { services: [{ service_version: 'flash', yuan_per_hour: 4.5 }, { service_version: 'standard-v2', yuan_per_hour: 0.8 }], default: 'flash',
  routes: { subtitles: 'flash', screenplay: 'standard-v2' } } as const

it('names the chosen service to the runner once the gateway offers it, and refuses one it does not offer', async () => {
  const { call, account } = await fixture()
  const offered = vi.spyOn(account, 'audioServices').mockResolvedValue(OFFERED)
  expect((await call({ method: 'start', project: 'project', input: 'source.mp4', service: 'standard-v2' })).isError).toBe(false)
  expect(vi.mocked(startAudioTranscription).mock.calls.at(-1)?.[10]).toBe('standard-v2')
  expect((await call({ method: 'start', project: 'project', inputs: ['ep1.mp4'], service: 'flash' })).isError).toBe(false)
  expect(vi.mocked(startAudioTranscriptionBatch).mock.calls.at(-1)?.[10]).toBe('flash')
  const refused = await call({ method: 'start', project: 'project', input: 'source.mp4', service: 'standard-v1' })
  expect(refused).toMatchObject({ isError: true, error: { message: '这台服务器没开 standard-v1；能用的档位：flash、standard-v2。' } })
  expect(startAudioTranscription).toHaveBeenCalledOnce()
  offered.mockRejectedValue(new MuseAsrError('server-not-configured'))
  const old = await call({ method: 'start', project: 'project', input: 'source.mp4', service: 'flash' })
  expect(old.isError).toBe(true)
  expect(old.error?.message).toMatch(/还不能指定转写档位/u)
  offered.mockClear()
  expect((await call({ method: 'start', project: 'project', input: 'source.mp4' })).isError).toBe(false)
  expect(offered).not.toHaveBeenCalled()
  expect(vi.mocked(startAudioTranscription).mock.calls.at(-1)?.[10]).toBeUndefined()
})

it('lists the services and prices without a project, estimates the inputs with one, and says when the gateway cannot list', async () => {
  const { call, config } = await fixture()
  vi.mocked(quoteAudioTranscriptions).mockResolvedValueOnce({ ...OFFERED, services: [...OFFERED.services, { service_version: 'standard-v1', yuan_per_hour: null }] })
  const listed = await call({ method: 'services' })
  expect(listed.isError).toBe(false)
  expect(listed.value).toEqual({ services: [{ service_version: 'flash', name: '极速版', yuan_per_hour: 4.5 }, { service_version: 'standard-v2', name: '标准 2.0', yuan_per_hour: 0.8 },
    { service_version: 'standard-v1', name: '标准 1.0' }], default: 'flash', routes: { subtitles: 'flash', screenplay: 'standard-v2' } })
  expect(listed.content).toEqual([{ type: 'text', text: '转写档位和标价：极速版 ¥4.5/小时、标准 2.0 ¥0.8/小时、标准 1.0。不指定 service 时，字幕用极速版、剧本用标准 2.0。' },
    { type: 'text', text: JSON.stringify(listed.value) }])
  expect(vi.mocked(quoteAudioTranscriptions).mock.calls[0]?.[0]).toBe('')
  expect(vi.mocked(quoteAudioTranscriptions).mock.calls[0]?.[1]).toEqual([])
  expect(vi.mocked(quoteAudioTranscriptions).mock.calls[0]?.[3]).toBe(config)
  expect(await call({ method: 'services', inputs: ['ep1.mp4'] })).toMatchObject({ isError: true, error: { message: 'invalid arguments: services with inputs requires project' } })
  vi.mocked(quoteAudioTranscriptions).mockResolvedValueOnce({ ...OFFERED, items: [{ input: 'ep1.mp4', audio_seconds: 750, segment_count: 2,
    by_service: [{ service_version: 'flash', fen: 94, yuan: '0.94' }, { service_version: 'standard-v2', fen: 17, yuan: '0.17' }] }] })
  const estimated = await call({ method: 'services', project: 'project', inputs: ['ep1.mp4'] })
  expect(estimated.isError).toBe(false)
  expect(vi.mocked(quoteAudioTranscriptions).mock.calls[1]?.[0]).toBe(resolve(workspace, 'project'))
  expect(estimated.content?.[0]).toEqual({ type: 'text', text: '转写档位和标价：极速版 ¥4.5/小时、标准 2.0 ¥0.8/小时。不指定 service 时，字幕用极速版、剧本用标准 2.0。'
    + '第1项 12 分 30 秒，分 2 段，估价：极速版 ¥0.94、标准 2.0 ¥0.17。' })
  vi.mocked(quoteAudioTranscriptions).mockRejectedValueOnce(new MuseAsrError('server-not-configured'))
  const noRoute = await call({ method: 'services' })
  expect(noRoute.isError).toBe(true)
  expect(noRoute.error?.message).toMatch(/还不能指定转写档位/u)
  vi.mocked(quoteAudioTranscriptions).mockRejectedValueOnce(new MuseAsrError('sign-in-required'))
  const signedOut = await call({ method: 'services' })
  expect(signedOut.isError).toBe(true)
  expect(signedOut.error?.message).toMatch(/sign-in-required/u)
  expect(await call({ method: 'inspect', receipt: 'original.json' })).toMatchObject({ isError: true, error: { message: 'invalid arguments: inspect requires project' } })
  expect(finishAudioTranscription).not.toHaveBeenCalled()
})

it('tells the person what a transcription cost, for one receipt and for each file of a batch', async () => {
  const { call } = await fixture()
  const cost = { fen: 12, yuan: '0.12', state: 'charged', yuan_per_hour: 0.8 } as const
  vi.mocked(finishAudioTranscription).mockResolvedValueOnce({ status: 'complete', receipt: 'project/transcript/jobs/source-v1.json', job_id: 'job', cost })
  const single = await call({ method: 'inspect', project: 'project', receipt: 'source-v1.json' })
  expect(single.content).toEqual([{ type: 'text', text: '转写花费 ¥0.12（已计费；标价每小时 ¥0.8）。' }, { type: 'text', text: JSON.stringify(single.value) }])
  vi.mocked(finishAudioTranscription).mockResolvedValueOnce({ status: 'processing', receipt: 'project/transcript/jobs/source-v1.json', job_id: 'job',
    cost: { fen: 3, yuan: '0.03', state: 'partly_charged' } })
  expect((await call({ method: 'inspect', project: 'project', receipt: 'source-v1.json' })).content?.[0]).toEqual({ type: 'text', text: '转写花费 ¥0.03（部分已计费）。' })
  vi.mocked(startAudioTranscriptionBatch).mockResolvedValueOnce({ items: [
    { input: 'ep1.mp4', status: 'complete', receipt: 'project/transcript/jobs/ep1-v1.json', job_id: 'job-1', cost },
    { input: 'ep2.mp4', status: 'processing', receipt: 'project/transcript/jobs/ep2-v1.json', job_id: 'job-2', cost: { fen: 1, yuan: '0.01', state: 'quoted' } },
    { input: 'ep3.mp4', status: 'processing', receipt: 'project/transcript/jobs/ep3-v1.json', job_id: 'job-3' }] })
  const batch = await call({ method: 'start', project: 'project', inputs: ['ep1.mp4', 'ep2.mp4', 'ep3.mp4'] })
  expect(batch.content?.[0]).toEqual({ type: 'text', text: '转写进度：第1项已完成 ¥0.12、第2项处理中 ¥0.01、第3项处理中。' })
  vi.mocked(refreshAudioTranscriptions).mockResolvedValueOnce({ items: [{ receipt: 'project/transcript/jobs/ep1-v1.json', status: 'complete', cost }] })
  const refreshed = await call({ method: 'refresh', project: 'project', receipts: ['ep1-v1.json'] })
  expect(refreshed.isError).toBe(false)
  expect(refreshed.value).toMatchObject({ items: [{ cost }] })
})
