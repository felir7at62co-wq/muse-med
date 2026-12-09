/** Video batches: planning and the gateway estimate, the background runner, stopping, resuming, restarts and the read model. */
import { mkdtemp, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import * as Timers from 'node:timers/promises'
import * as Atomic from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseGenerationError } from '../src/generation.ts'
import type { MuseGenerationRef, MusePortraitId, MuseVideoBatchId, MuseVideoBatchParams } from '../src/generation-types.ts'
import {
  MuseVideoBatches, videoBatchId, type MuseVideoBatchOptions, type MuseVideoBatchRecord, type MuseVideoEpisodePlan,
} from '../src/video-batch.ts'
import { PARAMS, videoGateway as gateway } from './video-gateway-fixture.ts'

vi.mock('node:timers/promises', async importOriginal => ({ ...await importOriginal<typeof Timers>() }))
vi.mock('@deepseek-ai/dsh-atomic-write', async importOriginal => ({ ...await importOriginal<typeof Atomic>() }))

const folders: string[] = [], open: MuseVideoBatches[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map(async (batches) => { await batches.dispose() }))
  await Promise.all(folders.splice(0).map(async (folder) => { await rm(folder, { recursive: true, force: true }) }))
})

async function setup(client: MuseVideoBatchOptions['client'], options: Partial<MuseVideoBatchOptions> = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'muse-video-batches-')); folders.push(folder)
  const notify = vi.fn<MuseVideoBatchOptions['notify']>(async () => true)
  const upload = vi.fn<MuseVideoBatchOptions['upload']>(async (_cwd, path) => brandString<MuseGenerationRef>(`up-${basename(path)}`))
  const warn = vi.fn<MuseVideoBatchOptions['warn']>()
  const make = async () => {
    const batches = new MuseVideoBatches({ client, folder, maxEpisodes: 3, maxShots: 8, concurrency: 2, pollMs: 2,
      capFallbackPercent: 6, stoppedShownMs: 60_000, upload, notify, detach: async (operation) => { await operation() }, warn, ...options })
    open.push(batches)
    await batches.load()
    return batches
  }
  return { batches: await make(), make, folder, notify, upload, warn }
}

const episode = (label: string, seconds: readonly number[]): MuseVideoEpisodePlan =>
  ({ episode: label, shots: seconds.map((duration, index) => ({ shot: `${index + 1}`, prompt: `第${label}集第${index + 1}镜`, duration_sec: duration })) })

async function started(batches: MuseVideoBatches, episodes: readonly MuseVideoEpisodePlan[], sessionId = 'session-1') {
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', params: PARAMS, seconds: 'script', episodes })
  return await batches.start(draft, { sessionId, cwd: '/work' })
}

const settled = async (batches: MuseVideoBatches, id: MuseVideoBatchId) => {
  await vi.waitFor(() => { expect(['done', 'stopped']).toContain(batches.view(id).state) }, { timeout: 5000, interval: 2 })
  return batches.view(id)
}
const keys = (submitted: ReadonlyArray<{ key: string }>, id: string) => submitted.map(item => item.key.slice(id.length))
/** Each submitted shot's key suffix with its `confirm_portrait_fallback`. */
const confirmations = (submitted: ReadonlyArray<{ key: string; body: object }>, id: string) =>
  submitted.map(item => [item.key.slice(id.length), (item.body as { confirm_portrait_fallback?: true }).confirm_portrait_fallback])
type ShotsOnDisk = MuseVideoBatchRecord['episodes'][number]['shots']
/** Every shot of a batch as its file holds it now. */
const onDisk = async (folder: string, id: string): Promise<ShotsOnDisk> =>
  (JSON.parse(await readFile(join(folder, `${id}.json`), 'utf8')) as MuseVideoBatchRecord).episodes.flatMap(entry => entry.shots)
/** Each money card a batch's file keeps, as what was spent before it, its estimate and its cap. */
const cardsOnDisk = async (folder: string, id: string) =>
  (JSON.parse(await readFile(join(folder, `${id}.json`), 'utf8')) as MuseVideoBatchRecord).cards?.map(card =>
    [card.before_fen, card.estimate_fen, card.cap_fen])

it('prices shots per episode grouped by length, splits estimates of more than 200 entries, and keeps an unknown price unknown', async () => {
  const { client } = gateway()
  const { batches } = await setup(client, { maxEpisodes: 300, maxShots: 300 })
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', params: PARAMS, seconds: 'script',
    episodes: [episode('1', [5, 5, 8]), episode('2', [5])] })
  expect(client.videoEstimate.mock.calls[0]![0]).toEqual([
    { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', duration_sec: 5, shots: 2 },
    { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', duration_sec: 8, shots: 1 },
    { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', duration_sec: 5, shots: 1 }])
  expect(draft.view).toMatchObject({ state: 'awaiting', project: '雨夜', params: PARAMS,
    episodes: [{ episode: '1', shots: 3, seconds: 18, queued: 3, estimate_fen: 1800, spent_fen: 0 }, { episode: '2', shots: 1, estimate_fen: 500 }],
    totals: { episodes: 2, shots: 4, seconds: 23, queued: 4, done: 0 }, estimate: { fen: 2300, yuan: '23.00', state: 'estimated' },
    spent: { fen: 0, yuan: '0.00', state: 'final' }, finished_at: null })
  expect(draft.pending).toMatchObject({ shots: 4, seconds: 23, estimate_fen: 2300, retried: 0 })
  client.videoEstimate.mockClear()
  await batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: Array.from({ length: 201 }, (_, index) => episode(`${index + 1}`, [5])) })
  expect(client.videoEstimate.mock.calls.map(call => call[0].length)).toEqual([200, 1])
  client.videoEstimate.mockResolvedValueOnce({ fen: null, basis: '缺价', items: [{ fen: 500, basis: 'x' }, { fen: null, basis: '缺价' }] })
  const unknown = await batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [episode('1', [5]), episode('2', [5])] })
  expect(unknown.view.estimate).toEqual({ fen: null, yuan: null, state: 'unpriced', cap_fen: null, stop_at_fen: null, guard: 'off-unpriced' })
  expect(unknown.view.episodes.map(row => row.estimate_fen)).toEqual([500, null])
})

it('takes the spending cap from the gateway, or adds the fallback share to the estimate when the gateway gives none', async () => {
  const { client } = gateway()
  const { batches } = await setup(client)
  const pending = async () => (await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', params: PARAMS, seconds: 'script',
    episodes: [episode('1', [5, 4])] })).pending
  client.videoEstimate.mockResolvedValueOnce({ fen: 1100, basis: '按秒', items: [{ fen: 550, cap_fen: 605, basis: '按秒' }, { fen: 550, cap_fen: 605, basis: '按秒' }] })
  expect(await pending()).toMatchObject({ estimate_fen: 1100, cap_fen: 1210 })
  // One item for two shots of the same length is shared in whole fen, the odd fen going to the first shot.
  const pair = await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', params: PARAMS, seconds: 'script', episodes: [episode('1', [5, 5])] })
  client.videoEstimate.mockResolvedValueOnce({ fen: 1101, cap_fen: 1211, basis: '按秒', items: [{ fen: 1101, cap_fen: 1211, basis: '按秒' }] })
  const shared = await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', params: PARAMS, seconds: 'script', episodes: [episode('1', [5, 5])] })
  expect([pair.pending.cap_fen, shared.pending.estimate_fen, shared.pending.cap_fen]).toEqual([1060, 1101, 1211])
  expect(shared.record.episodes[0]?.shots.map(shot => [shot.estimate_fen, shot.cap_fen])).toEqual([[551, 606], [550, 605]])
  // A cap the gateway could not work out, or a gateway that sends none: the estimate plus 6%, rounded up to the fen.
  client.videoEstimate.mockResolvedValueOnce({ fen: 1103, basis: '按秒', items: [{ fen: 550, cap_fen: null, basis: '按秒' }, { fen: 553, cap_fen: 605, basis: '按秒' }] })
  expect(await pending()).toMatchObject({ estimate_fen: 1103, cap_fen: 1170 })
  client.videoEstimate.mockResolvedValueOnce({ fen: 1103, basis: '按秒', items: [{ fen: 550, basis: '按秒' }, { fen: 553, basis: '按秒' }] })
  expect(await pending()).toMatchObject({ estimate_fen: 1103, cap_fen: 1170 })
  client.videoEstimate.mockResolvedValueOnce({ fen: null, basis: '未定价', items: [{ fen: null, basis: '未定价' }, { fen: 553, cap_fen: 600, basis: '按秒' }] })
  expect(await pending()).toMatchObject({ estimate_fen: null, cap_fen: null })
})

it('refuses plans outside the limits, the model\'s choices or the shot script, before pricing', async () => {
  const { client } = gateway()
  const { batches } = await setup(client)
  const plan = (episodes: readonly MuseVideoEpisodePlan[], params: Partial<MuseVideoBatchParams> = {}, seconds: 'script' | number = 'script') =>
    batches.plan({ batchId: videoBatchId(undefined), project: null, params: { ...PARAMS, ...params }, seconds, episodes })
  for (const [episodes, params, text] of [
    [[episode('1', [5]), episode('2', [5]), episode('3', [5]), episode('4', [5])], PARAMS, /1–3 集/u],
    [[episode('1', [5, 5, 5, 5, 5]), episode('2', [5, 5, 5, 5])], PARAMS, /最多 8 个镜头/u],
    [[episode('1', [5]), episode('1', [5])], PARAMS, /出现了两次/u],
    [[episode('1', [5])], { model: 'kling-9' }, /没有视频模型 kling-9.*seedance-2\.0、seedance-2\.5/u],
    [[episode('1', [5])], { resolution: '4k' }, /没有 4k/u],
    [[episode('1', [20])], PARAMS, /每镜 4–15 秒.*20 秒/u],
    [[{ episode: '1', shots: [{ shot: '1', prompt: '雨夜' }] }], PARAMS, /「1」的「1」没有时长/u],
    [[{ episode: '1', shots: [{ shot: '1', prompt: '雨夜', duration_sec: 5, first_frame: 'f-1', first_frame_file: 'a.png' }] }], PARAMS, /首帧/u],
  ] as const) {
    await expect(plan(episodes, params)).rejects.toMatchObject({ code: 'invalid-input', reason: expect.stringMatching(text) as string })
  }
  expect(client.videoEstimate).not.toHaveBeenCalled()
  const fixed = await plan([{ episode: '1', shots: [{ shot: '1', prompt: '雨夜' }] }], {}, 6)
  expect(fixed.view.totals.seconds).toBe(6)
})

it('keeps the selected character reference and first frame when using provider defaults', async () => {
  const { client, submitted } = gateway()
  const { batches, upload } = await setup(client)
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: null,
    params: { model: 'seedance-2.5', resolution: null, ratio: null }, seconds: 'script',
    episodes: [{ episode: '序幕', shots: [{ shot: '1', prompt: '角色参考图和首帧', duration_sec: 5, refs: ['asset-1'], first_frame: 'frame-1' }] }],
  })
  expect(draft.needsFolder).toBe(false)
  const view = await batches.start(draft, { sessionId: 'session-1', cwd: undefined })
  expect(await settled(batches, view.batch_id)).toMatchObject({ state: 'done' })
  expect(submitted.map(entry => entry.body)).toEqual([{
    prompt: '角色参考图和首帧', refs: ['asset-1'], first_frame: 'frame-1', duration_sec: 5,
    model: 'seedance-2.5', purpose: 'shot', expected_quote_fen: 500,
  }])
  expect(upload).not.toHaveBeenCalled()
})

it('submits in plan order within the concurrency, follows every job to its end, saves the result and tells the conversation once', async () => {
  const { client, submitted } = gateway((_key, reads) => reads >= 2 ? { state: 'done' } : undefined)
  const { batches, make, folder, notify } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5, 5]), episode('2', [4, 4])])
  expect(start).toMatchObject({ state: 'running', totals: { shots: 5 } })
  const view = await settled(batches, start.batch_id)
  expect(keys(submitted, start.batch_id)).toEqual(['-1', '-2', '-3', '-4', '-5'])
  expect(Math.max(...submitted.map(item => item.inFlight))).toBe(2)
  expect(submitted[0]!.body).toEqual({ prompt: '第1集第1镜', duration_sec: 5, model: 'seedance-2.0', resolution: '720p', ratio: '9:16',
    project: '雨夜', purpose: 'shot', episode: 1, expected_quote_fen: 500 })
  expect(client.submit.mock.calls.every(call => call[0] === 'video' && call[3])).toBe(true)
  expect(view).toMatchObject({ state: 'done', totals: { done: 5, running: 0, queued: 0 }, spent: { fen: 2300, yuan: '23.00', state: 'final' },
    estimate: { fen: 2300, cap_fen: 2438, stop_at_fen: 2438, guard: 'on' } })
  expect(view.stop).toBeUndefined()
  const time = expect.any(String) as string
  const ended = { sent_at: time, accepted_at: time, ended_at: time }
  expect(batches.view(start.batch_id, '2').shots).toEqual([
    { shot: '1', seq: 4, state: 'done', job_id: `job-${start.batch_id}-4`, seconds: 4, outputs: [{ ref: `out-${start.batch_id}-4`, sec: 4 }], cost_fen: 400,
      timing: ended },
    { shot: '2', seq: 5, state: 'done', job_id: `job-${start.batch_id}-5`, seconds: 4, outputs: [{ ref: `out-${start.batch_id}-5`, sec: 4 }], cost_fen: 400,
      timing: ended }])
  await vi.waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })
  expect(notify.mock.calls[0]![0]).toBe('session-1')
  expect(notify.mock.calls[0]![1].split('\n')).toEqual([`视频批次 ${start.batch_id}（雨夜）出完了：5 镜全部完成。`, '已花 ¥23.00（报价 ¥23.00）。',
    '下一步：现在就把视频交给对方，不等对方来问：video_batch get 加 episode 拿每镜的 job_id，generation_job save 存到本机，回复里给出存好的视频；需要时用 video_upscale 提升画质、subtitle_erase 擦字幕。'])
  expect(notify.mock.calls[0]![2]).toBe(`视频批次 ${start.batch_id}（雨夜）出完了`)
  await batches.dispose()
  const saved = JSON.parse(await readFile(join(folder, `${start.batch_id}.json`), 'utf8')) as { state: string; notified: boolean }
  expect([saved.state, saved.notified]).toEqual(['done', true])
  // A later Host reads the finished batch as it was and tells nobody again.
  const again = await make()
  expect(again.view(start.batch_id).state).toBe('done')
  expect(notify).toHaveBeenCalledTimes(1)
})

it('keeps when each shot was sent, accepted and ended, the gateway\'s own times, and the supplier\'s progress while it runs', async () => {
  let release = false
  const { client } = gateway(() => release
    ? { state: 'done', started_at: '2026-12-04T01:36:47.000Z', finished_at: '2026-12-04T01:39:20.000Z' } : { progress: 0.4 })
  const { batches } = await setup(client)
  const start = await started(batches, [episode('1', [5])])
  await vi.waitFor(() => { expect(batches.view(start.batch_id, '1').shots?.[0]?.progress).toBe(0.4) })
  expect(Object.keys(batches.view(start.batch_id, '1').shots?.[0]?.timing ?? {}).sort()).toEqual(['accepted_at', 'sent_at'])
  release = true
  const view = await settled(batches, start.batch_id)
  expect(view.run_started_at).toBe(view.started_at)
  const shot = batches.view(start.batch_id, '1').shots?.[0]
  expect(shot).not.toHaveProperty('progress')
  expect(shot?.timing).toMatchObject({ job_started_at: '2026-12-04T01:36:47.000Z', job_finished_at: '2026-12-04T01:39:20.000Z' })
  const { sent_at: sent = '', accepted_at: accepted = '', ended_at: ended = '' } = shot?.timing ?? {}
  expect([view.run_started_at <= sent, sent <= accepted, accepted <= ended, ended !== '']).toEqual([true, true, true, true])
})

it('reads a batch saved with a sound choice, reads its uncertain shot back with the same request, and leaves sound to the model after', async () => {
  const { client } = gateway()
  client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const { batches, make, folder } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5])])
  await settled(batches, start.batch_id)
  await batches.dispose()
  // A file from before sound was left to the model: the batch kept a sound choice and sent it with the request.
  const file = join(folder, `${start.batch_id}.json`)
  const record = JSON.parse(await readFile(file, 'utf8')) as MuseVideoBatchRecord
  const sent = record.episodes[0]!.shots[0]!.sent
  if (sent === undefined) throw new Error('fixture has no sent request')
  const legacy: { params: object } = record
  legacy.params = { ...record.params, audio: false }
  sent.body = { ...sent.body, audio: false }
  await writeFile(file, JSON.stringify(record))
  const later = await make()
  expect(later.view(start.batch_id).params).toEqual(PARAMS)
  await later.start(await later.replan(start.batch_id, {}), { sessionId: 'session-1', cwd: undefined })
  await settled(later, start.batch_id)
  const [, again, next] = client.submit.mock.calls
  expect(again?.[2]).toMatchObject({ audio: false })
  expect(next?.[2]).not.toHaveProperty('audio')
})

it('stops the whole batch at a failed shot, follows the shots already submitted, and keeps the gateway\'s sentence and other models', async () => {
  const alternatives = [{ id: 'seedance-2.5', price: { unit: 'second' as const, yuan_per_unit: 1.2, basis: '按秒' }, status: 'available' as const }]
  const { client, submitted } = gateway((key, reads) => key.endsWith('-1')
    ? { state: 'failed', error: { kind: 'upstream', text: 'seedance-2.0 的供应商额度不足 https://supplier.example/billing', hint: 'seedance-2.5', alternatives } }
    : reads >= 3 ? { state: 'done' } : undefined)
  const { batches, notify } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5, 5, 5])])
  const view = await settled(batches, start.batch_id)
  expect(keys(submitted, start.batch_id)).toEqual(['-1', '-2'])
  expect(view).toMatchObject({ state: 'stopped', totals: { done: 1, failed: 1, queued: 2 },
    stop: { reason: 'failed', episode: '1', shot: '1', job_id: `job-${start.batch_id}-1`, text: 'seedance-2.0 的供应商额度不足 …', hint: 'seedance-2.5', alternatives } })
  expect(JSON.stringify(view)).not.toMatch(/https?:/u)
  await vi.waitFor(() => { expect(notify).toHaveBeenCalledTimes(2) })
  // The failure is told while shot 2 is still being made; the end notice follows once it has ended.
  expect(notify.mock.calls[0]![1].split('\n')).toEqual([
    `视频批次 ${start.batch_id}（雨夜）停止提交新镜头：出完 0/4 镜，还有 1 镜已提交、在出，出完会再发一条通知。原因：有镜头失败，第 1 集「1」：seedance-2.0 的供应商额度不足 …。这一镜扣没扣费还不知道。`,
    '下一步：现在就把原因和可换的模型告诉对方，不用等在出的镜头。下一条通知说这一批停了以后，接着出用 video_batch resume，会在卡片上再问一次；网关提到的其他模型有 seedance-2.5（¥1.2/秒）。'
      + '换不换由你按效果说明、实测数、价钱和状态判断，不会自动换：换就把选中的 model 给 video_batch resume，并在回复里一句话说清用了哪个、为什么；不出了就停在这里。'])
  expect(notify.mock.calls[0]![2]).toBe(`视频批次 ${start.batch_id}（雨夜）停止提交`)
  const told = notify.mock.calls[1]![1]
  expect(told).toContain(`视频批次 ${start.batch_id}（雨夜）停了：出完 1/4 镜。原因：有镜头失败，第 1 集「1」：seedance-2.0 的供应商额度不足 …。`)
  expect(told).toContain('这一镜扣没扣费还不知道。')
  expect(view.stop?.cost_fen).toBeNull()
  expect(told).toContain('已花 ¥')
  expect(told).toContain('接着出用 video_batch resume，会在卡片上再问一次；网关提到的其他模型有 seedance-2.5（¥1.2/秒）。换不换由你按效果说明、实测数、价钱和状态判断')
})

it('offers a rewritten prompt in a new batch or another model on resume, both on the card again, when content review refused a shot', async () => {
  const { client } = gateway((key, reads) => key.endsWith('-1')
    ? { state: 'failed', cost: { fen: 0, state: 'exact' }, error: { kind: 'content_rejected', text: '内容没有通过供应商审核，请修改提示词或参考图' } }
    : reads >= 3 ? { state: 'done' } : undefined)
  const { batches, notify } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5, 5])])
  expect((await settled(batches, start.batch_id)).stop).toMatchObject({ reason: 'failed', kind: 'content_rejected', cost_fen: 0 })
  await vi.waitFor(() => { expect(notify).toHaveBeenCalledTimes(2) })
  expect(notify.mock.calls[0]![1].split('\n')).toEqual([
    `视频批次 ${start.batch_id}（雨夜）停止提交新镜头：出完 0/3 镜，还有 1 镜已提交、在出，出完会再发一条通知。原因：有镜头失败，第 1 集「1」：内容没有通过供应商审核，请修改提示词或参考图。这一镜没有扣费。`,
    '下一步：现在就把原因告诉对方，不用等在出的镜头，并按审核结果定下一步：同一句话在不同模型上审核松紧不同，可以改提示词，也可以换模型，由你判断，在回复里一句话说清做了哪样、为什么。'
      + '改提示词：改好这一镜的提示词或参考图，下一条通知说这一批停了以后，用 video_generate 把它和还没出的镜头另出一批，原来这一批不再 resume。'
      + '换模型：用 video_settings get 看这一批以外能用的模型的效果说明、每秒价钱和说明，说明写着审核较严的放后面；'
      + '下一条通知说这一批停了以后，把选中的 model 给 video_batch resume。两样都会在卡片上再确认一次；不出了就停在这里。'])
  const told = notify.mock.calls[1]![1].split('\n')
  expect(told[0]).toBe(`视频批次 ${start.batch_id}（雨夜）停了：出完 1/3 镜。原因：有镜头失败，第 1 集「1」：内容没有通过供应商审核，请修改提示词或参考图。这一镜没有扣费。`)
  expect(told.at(-1)).toBe('下一步：先用 video_batch get 看清楚，再把原因告诉对方，并按审核结果定下一步：同一句话在不同模型上审核松紧不同，可以改提示词，也可以换模型，由你判断，在回复里一句话说清做了哪样、为什么。'
    + '改提示词：改好这一镜的提示词或参考图，用 video_generate 把它和还没出的镜头另出一批，原来这一批不再 resume。'
    + '换模型：用 video_settings get 看这一批以外能用的模型的效果说明、每秒价钱和说明，说明写着审核较严的放后面；'
    + '把选中的 model 给 video_batch resume。两样都会在卡片上再确认一次；不出了就停在这里。')
})

it('keeps no failure kind for a job that ended without the gateway\'s error, and says that it failed or was canceled', async () => {
  for (const [state, text] of [['failed', '任务失败了。'], ['canceled', '任务被取消了。']] as const) {
    const { client } = gateway(key => key.endsWith('-1') ? { state } : undefined)
    const { batches } = await setup(client)
    const start = await started(batches, [episode('1', [5])])
    const { stop } = await settled(batches, start.batch_id)
    expect(stop).toMatchObject({ reason: 'failed', text })
    expect(stop?.kind).toBeUndefined()
  }
})

it('tells a failure at once only to a confirming conversation that can still be reached, and keeps running when that fails', async () => {
  const decide: Parameters<typeof gateway>[0] = (key, reads) => key.endsWith('-1')
    ? { state: 'failed', error: { kind: 'upstream', text: '额度不足' } } : reads >= 3 ? { state: 'done' } : undefined
  const outside = await setup(gateway(decide).client)
  const draft = await outside.batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script', episodes: [episode('1', [5, 5])] })
  const lone = await outside.batches.start(draft, { sessionId: undefined, cwd: undefined })
  expect(await settled(outside.batches, lone.batch_id)).toMatchObject({ state: 'stopped', totals: { done: 1, failed: 1 } })
  expect(outside.notify).not.toHaveBeenCalled()
  const closed = await setup(gateway(decide).client)
  closed.notify.mockRejectedValueOnce(new Error('conversation closed'))
  const start = await started(closed.batches, [episode('1', [5, 5])])
  expect(await settled(closed.batches, start.batch_id)).toMatchObject({ state: 'stopped', totals: { done: 1, failed: 1 } })
  expect(closed.warn).toHaveBeenCalledWith(`muse-account: the stop of video batch ${start.batch_id} could not be told to its conversation`, expect.any(Error))
  await vi.waitFor(() => { expect(closed.notify).toHaveBeenCalledTimes(2) })
  expect(closed.notify.mock.calls[1]![1]).toContain('停了：出完 1/2 镜')
})

it('marks a submission without a clear answer uncertain and stops, and stops at a refused submission with its reason', async () => {
  const uncertain = gateway()
  uncertain.client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const first = await setup(uncertain.client)
  const a = await started(first.batches, [episode('1', [5, 5, 5])])
  expect(await settled(first.batches, a.batch_id)).toMatchObject({ state: 'stopped', totals: { uncertain: 1, queued: 2 },
    stop: { reason: 'uncertain', episode: '1', shot: '1', text: '提交后没有拿到明确回答，可能已经受理。' } })
  expect(uncertain.client.submit).toHaveBeenCalledTimes(1)
  const quota = gateway()
  quota.client.submit.mockRejectedValueOnce(new MuseGenerationError('quota-exhausted', '本月额度已用完'))
  const second = await setup(quota.client)
  const b = await started(second.batches, [episode('1', [5, 5])])
  expect(await settled(second.batches, b.batch_id)).toMatchObject({ state: 'stopped', totals: { failed: 1, queued: 1 },
    stop: { reason: 'failed', shot: '1', text: '本月额度已用完' } })
})

it.each([undefined, 1])('retries a rate limit with delay %s under the same request key', async (retryAfter) => {
  const { client, submitted } = gateway()
  client.submit.mockRejectedValueOnce(new MuseGenerationError('rate-limited', undefined, retryAfter))
  const { batches } = await setup(client)
  const start = await started(batches, [episode('1', [5])])
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'done' })
  expect(client.submit.mock.calls.map(call => call[1])).toEqual([`${start.batch_id}-1`, `${start.batch_id}-1`])
  expect(submitted).toHaveLength(1)
})

it('stops when spending passes the spending cap on the money card', async () => {
  const { client, submitted } = gateway(key => key.endsWith('-1') ? { state: 'done', cost: { fen: 1400, state: 'exact' } } : undefined)
  const { batches, notify } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5, 5])])
  // 1,400 spent and 500 in flight pass the card's cap: 1,500 and 6%.
  await vi.waitFor(() => { expect(batches.view(start.batch_id).stop?.reason).toBe('over-estimate') })
  // The stop is told while shot 2 is still in flight; no other model is offered, so only the reason is to be passed on.
  await vi.waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })
  expect(notify.mock.calls[0]![1]).toMatch(/^视频批次 \S+（雨夜）停止提交新镜头：出完 1\/3 镜，还有 1 镜已提交、在出.*原因：花费超过了卡上的花费上限：这次确认后已花 ¥14\.00/u)
  expect(notify.mock.calls[0]![1]).toContain('下一步：现在就把原因告诉对方，不用等在出的镜头。')
  expect(batches.view(start.batch_id).estimate).toMatchObject({ fen: 1500, cap_fen: 1590, stop_at_fen: 1590, guard: 'on' })
  // The done shot cost 1,400 against its 500 estimate, so the whole batch would come to about 1,500 × 1,400 / 500.
  expect(batches.view(start.batch_id).stop?.text)
    .toBe('这次确认后已花 ¥14.00，加上在出镜头冻结中的 ¥5.00，超过了 ¥15.90。按已出镜头的实际价推算，整批约 ¥42.00。还有 1 镜没提交。')
  expect(keys(submitted, start.batch_id)).toEqual(['-1', '-2'])
})

it('stops a new batch only past the spending cap its money card showed, from the gateway or the fallback share', async () => {
  // The first shot's cost with the second in flight; at 590 or 550 the whole batch ends exactly at the cap.
  for (const [capped, first, stops] of [[false, 590, false], [false, 1091, true], [true, 550, false], [true, 1051, true]] as const) {
    const { client, submitted } = gateway((key, reads) => key.endsWith('-1') ? { state: 'done', cost: { fen: first, state: 'exact' } }
      : reads >= 3 ? { state: 'done' } : undefined)
    if (capped) client.videoEstimate.mockResolvedValueOnce({ fen: 1500, cap_fen: 1550, basis: '按秒', items: [{ fen: 1500, cap_fen: 1550, basis: '按秒' }] })
    const { batches } = await setup(client)
    const draft = await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', params: PARAMS, seconds: 'script', episodes: [episode('1', [5, 5, 5])] })
    const cap = capped ? 1550 : 1590
    expect([draft.pending.cap_fen, draft.view.estimate.cap_fen]).toEqual([cap, cap])
    const start = await batches.start(draft, { sessionId: 'session-1', cwd: undefined })
    expect(start.estimate).toMatchObject({ fen: 1500, cap_fen: cap, stop_at_fen: cap, guard: 'on' })
    const view = await settled(batches, start.batch_id)
    expect([view.stop?.reason, view.spent.fen, keys(submitted, start.batch_id)])
      .toEqual(stops ? ['over-estimate', first + 500, ['-1', '-2']] : [undefined, cap, ['-1', '-2', '-3']])
  }
})

it('stops a resumed batch past the cap on its resume card, on top of what was spent before it', async () => {
  // The retried shot's cost; at 398 the resumed shots end exactly at the cap.
  for (const [retry, stops] of [[398, false], [736, true]] as const) {
    const { client, submitted } = gateway(key => key.endsWith('-2') ? { state: 'failed', cost: { fen: 200, state: 'exact' }, error: { kind: 'upstream', text: '额度不足' } }
      : key.endsWith('-2-r1') ? { state: 'done', cost: { fen: retry, state: 'exact' } }
        : key.endsWith('-3') || key.endsWith('-4') ? { state: 'done', cost: { fen: 337, state: 'exact' } } : { state: 'done' })
    const { batches, folder } = await setup(client, { concurrency: 1 })
    const start = await started(batches, [episode('1', [5, 5, 5, 5])])
    expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'stopped', spent: { fen: 700 }, totals: { done: 1, failed: 1, queued: 2 } })
    // The gateway gives no cap for what is left, so the resume card adds 6% to 1,011 and rounds up.
    client.videoEstimate.mockResolvedValueOnce({ fen: 1011, basis: '按秒', items: [{ fen: 1011, basis: '按秒' }] })
    const draft = await batches.replan(start.batch_id, {})
    expect(draft.pending).toMatchObject({ shots: 3, retried: 1, estimate_fen: 1011, cap_fen: 1072 })
    const resumed = await batches.start(draft, { sessionId: 'session-1', cwd: undefined })
    // 700 was spent before the resume, so the batch stops past 700 + 1,072.
    expect(resumed.estimate).toMatchObject({ cap_fen: 1072, stop_at_fen: 1772, guard: 'on' })
    expect(await cardsOnDisk(folder, start.batch_id)).toEqual([[0, start.estimate.fen, start.estimate.cap_fen], [700, 1011, 1072]])
    const view = await settled(batches, start.batch_id)
    if (!stops) {
      expect(view).toMatchObject({ state: 'done', spent: { fen: 1772 } })
      expect(view.stop).toBeUndefined()
    } else {
      expect(view).toMatchObject({ state: 'stopped', spent: { fen: 1773 }, totals: { queued: 1 }, stop: { reason: 'over-estimate' } })
      expect(view.stop?.text).toBe('这次确认后已花 ¥10.73，超过了 ¥10.72。按已出镜头的实际价推算，整批约 ¥20.25。还有 1 镜没提交。')
      expect(keys(submitted, start.batch_id)).toEqual(['-1', '-2', '-2-r1', '-3'])
    }
  }
})

it('applies the resume cap while earlier in-flight shots still have no quote', async () => {
  let endFirst = false, endSecond = false
  const { client, submitted } = gateway((key) => {
    if (key.endsWith('-1') && endFirst) return { state: 'done', cost: { fen: 750, state: 'exact' } }
    if (key.endsWith('-2') && endSecond) return { state: 'done' }
    return undefined
  })
  client.videoEstimate.mockResolvedValueOnce({ fen: null, basis: '未定价', items: [{ fen: null, basis: '未定价' }] })
  const { batches, make } = await setup(client)
  const initial = await started(batches, [episode('1', [5, 5, 5])])
  await vi.waitFor(() => { expect(batches.view(initial.batch_id).totals.running).toBe(2) })
  await batches.dispose()

  const restored = await make()
  const resume = await restored.replan(initial.batch_id, {})
  expect(resume.pending).toMatchObject({ shots: 1, estimate_fen: 500, cap_fen: 530 })
  await restored.start(resume, { sessionId: 'fixture-session', cwd: '/work' })
  endFirst = true
  await vi.waitFor(() => { expect(restored.view(initial.batch_id)).toMatchObject({ state: 'running', totals: { running: 1 },
    stop: { reason: 'over-estimate', text: '这次确认后已花 ¥7.50，超过了 ¥5.30。还有 1 镜没提交。' } }) })
  endSecond = true
  expect(await settled(restored, initial.batch_id)).toMatchObject({ state: 'stopped', totals: { queued: 1, done: 2 } })
  expect(submitted).toHaveLength(2)
})

it('guards a priced resume of a batch whose first run was unpriced, without carrying prices to the whole batch', async () => {
  const { client } = gateway(key => key.endsWith('-2') ? { state: 'failed', error: { kind: 'upstream', text: '额度不足' } }
    : key.endsWith('-2-r1') ? { state: 'done', cost: { fen: 531, state: 'exact' } } : { state: 'done', cost: { fen: null, state: 'unpriced' } })
  const { batches, folder } = await setup(client, { concurrency: 1 })
  client.videoEstimate.mockResolvedValueOnce({ fen: null, basis: '未定价', items: [{ fen: null, basis: '未定价' }] })
  const start = await started(batches, [episode('1', [5, 5])])
  expect(start.estimate).toMatchObject({ fen: null, cap_fen: null, stop_at_fen: null, guard: 'off-unpriced' })
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'stopped', spent: { fen: 0 }, totals: { done: 1, failed: 1 } })
  // The done shot has neither a price nor an estimate, so the line starts at 0.
  const resumed = await batches.start(await batches.replan(start.batch_id, {}), { sessionId: 'session-1', cwd: undefined })
  expect(resumed.estimate).toMatchObject({ fen: null, cap_fen: 530, stop_at_fen: 530, guard: 'on' })
  expect(await cardsOnDisk(folder, start.batch_id)).toEqual([[0, null, null], [0, 500, 530]])
  // The retried shot was the last one, so the batch is done with the stop it passed recorded.
  const view = await settled(batches, start.batch_id)
  expect(view).toMatchObject({ state: 'done', spent: { fen: 531 }, stop: { reason: 'over-estimate', text: '这次确认后已花 ¥5.31，超过了 ¥5.30。' } })
})

it('stops submitting when the person stops, follows what is in flight, and drops an awaiting batch with its file', async () => {
  let release = false, stopped = false, readsAfterStop = 0
  const { client, submitted } = gateway(() => {
    if (stopped) readsAfterStop += 1
    return release ? { state: 'done' } : undefined
  })
  const { batches, folder, notify } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5, 5, 5])])
  await vi.waitFor(() => { expect(submitted).toHaveLength(2) })
  const stopping = await batches.stop(start.batch_id)
  stopped = true
  expect(stopping).toMatchObject({ state: 'running', stop: { reason: 'stopped-by-person' }, totals: { running: 2, queued: 2 } })
  // A stop the conversation asked for is not told while its shots are in flight, only at the end: two polls passed it by.
  await vi.waitFor(() => { expect(readsAfterStop).toBeGreaterThanOrEqual(4) })
  expect(notify).not.toHaveBeenCalled()
  release = true
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'stopped', totals: { done: 2, queued: 2 },
    stop: { reason: 'stopped-by-person' } })
  await vi.waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })
  expect(submitted).toHaveLength(2)
  const awaiting = await batches.quote(await batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 5,
    episodes: [episode('1', [5])] }))
  expect(await readdir(folder)).toContain(`${awaiting.batch_id}.json`)
  expect(batches.list().map(row => [row.batch_id, row.state])).toEqual(expect.arrayContaining([[awaiting.batch_id, 'awaiting']]))
  expect(await batches.stop(awaiting.batch_id)).toBe('dropped')
  expect(await readdir(folder)).not.toContain(`${awaiting.batch_id}.json`)
  expect(() => batches.view(awaiting.batch_id)).toThrow(MuseGenerationError)
})

it('resumes with new keys for failed shots only and prices what is left with the new model', async () => {
  let failOnce = true
  const { client, submitted } = gateway((key) => {
    if (key.endsWith('-2') && failOnce) { failOnce = false; return { state: 'failed', error: { kind: 'upstream', text: '额度不足' } } }
    return { state: 'done' }
  })
  const { batches, notify } = await setup(client, { concurrency: 1 })
  const start = await started(batches, [episode('1', [5, 5, 5, 5])])
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'stopped', totals: { done: 1, failed: 1, queued: 2 } })
  await expect(batches.replan(start.batch_id, { from_episode: '1' })).rejects.toMatchObject({ code: 'invalid-input' })
  const draft = await batches.replan(start.batch_id, { model: 'seedance-2.5' })
  expect(draft.changes).toEqual(['模型 seedance-2.0 → seedance-2.5'])
  expect(draft.pending).toMatchObject({ shots: 3, seconds: 15, retried: 1, estimate_fen: 1500 })
  await batches.start(draft, { sessionId: 'session-2', cwd: undefined })
  const view = await settled(batches, start.batch_id)
  expect(keys(submitted, start.batch_id)).toEqual(['-1', '-2', '-2-r1', '-3', '-4'])
  expect(client.submit.mock.calls.map(call => call[1].slice(start.batch_id.length))).toEqual(['-1', '-2', '-2-r1', '-3', '-4'])
  expect(view).toMatchObject({ state: 'done', params: { model: 'seedance-2.5' }, totals: { done: 4 } })
  // The resume is the latest run, and the failed shot's times are those of its new request.
  expect(view.run_started_at >= view.started_at).toBe(true)
  expect((batches.view(start.batch_id, '1').shots?.[1]?.timing?.sent_at ?? '') >= view.run_started_at).toBe(true)
  await vi.waitFor(() => { expect(notify.mock.calls.map(call => call[0])).toEqual(['session-1', 'session-2']) })
})

it('writes each request before sending it, and each receipt or uncertain answer as soon as it arrives, without the write delay', async () => {
  const { client } = gateway(() => undefined)
  const accept = client.submit.getMockImplementation(), read = client.job.getMockImplementation()
  if (accept === undefined || read === undefined) throw new Error('the gateway fixture answers submissions and job reads')
  const { batches, folder } = await setup(client)
  const batchId = videoBatchId(undefined)
  const atSubmit: ShotsOnDisk[] = []
  let atFirstRead: ShotsOnDisk | undefined
  client.submit.mockImplementation(async (...args) => {
    atSubmit.push(await onDisk(folder, batchId))
    if (atSubmit.length === 2) throw new MuseGenerationError('uncertain')
    return await accept(...args)
  })
  client.job.mockImplementation(async (...args) => {
    atFirstRead ??= await onDisk(folder, batchId)
    return await read(...args)
  })
  await batches.start(await batches.plan({ batchId, project: '雨夜', params: PARAMS, seconds: 'script', episodes: [episode('1', [5, 5])] }),
    { sessionId: 'session-1', cwd: undefined })
  await vi.waitFor(() => { expect(atFirstRead).toBeDefined() })
  const progress = (shots: ShotsOnDisk | undefined) => shots?.map(shot => [shot.state, shot.job_id, shot.sent?.key])
  expect(atSubmit.map(progress)).toEqual([
    [['queued', undefined, `${batchId}-1`], ['queued', undefined, undefined]],
    [['running', `job-${batchId}-1`, `${batchId}-1`], ['queued', undefined, `${batchId}-2`]]])
  expect(JSON.stringify(atSubmit[0]?.[0]?.sent)).toBe(JSON.stringify({ key: `${batchId}-1`, body: client.submit.mock.calls[0]?.[2], carded: true }))
  // The first poll comes long before the write delay ends, so only an immediate write can show both answers.
  expect(progress(atFirstRead)).toEqual([['running', `job-${batchId}-1`, `${batchId}-1`], ['uncertain', undefined, `${batchId}-2`]])
})

it('reads back an uncertain submission on resume with its exact request and key from the file, then follows its job', async () => {
  const { client } = gateway()
  client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const { batches, make } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5])])
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'stopped', stop: { reason: 'uncertain', shot: '1' },
    totals: { uncertain: 1, queued: 1, possibly_charged: 1 } })
  // An uncertain submission has only the time it was sent.
  expect(batches.view(start.batch_id, '1').shots).toEqual([{ shot: '1', seq: 1, state: 'uncertain', seconds: 5, possibly_charged: true,
    timing: { sent_at: expect.any(String) as string } }, { shot: '2', seq: 2, state: 'queued', seconds: 5 }])
  // A later Host takes the request from the file; the person changed the model, which applies to the remaining shots only.
  await batches.dispose()
  const later = await make()
  const draft = await later.replan(start.batch_id, { model: 'seedance-2.5' })
  expect(draft.pending).toMatchObject({ shots: 1, retried: 0, read_back: 1 })
  expect(draft.pending.read_back_fen).not.toBeUndefined()
  // The card's cap covers the shot read back as well as the shot submitted.
  expect(draft.pending.cap_fen).toBe(Math.ceil(((draft.pending.estimate_fen ?? 0) + (draft.pending.read_back_fen ?? 0)) * 106 / 100))
  await later.start(draft, { sessionId: 'session-1', cwd: undefined })
  expect(await settled(later, start.batch_id)).toMatchObject({ state: 'done', totals: { done: 2, uncertain: 0, possibly_charged: 0 } })
  const [first, again, next] = client.submit.mock.calls.map(call => call.slice(0, 4))
  expect(JSON.stringify(again)).toBe(JSON.stringify(first))
  expect(first).toMatchObject(['video', `${start.batch_id}-1`, { model: 'seedance-2.0' }, true])
  expect(next).toMatchObject(['video', `${start.batch_id}-2`, { model: 'seedance-2.5' }, true])
  expect(later.view(start.batch_id, '1').shots?.[0]).toMatchObject({ state: 'done', job_id: `job-${start.batch_id}-1` })
})

it.each([500, null])('keeps the confirmed video quote %s in the persisted request and its restart read-back', async (confirmedFen) => {
  const { client } = gateway()
  client.videoEstimate.mockResolvedValue({ fen: confirmedFen, basis: 'fixture price', items: [{ fen: confirmedFen, basis: 'fixture price' }] })
  client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const { batches, make, folder } = await setup(client)
  const start = await started(batches, [episode('1', [5])])
  await settled(batches, start.batch_id)
  expect((await onDisk(folder, start.batch_id))[0]!.sent?.body).toHaveProperty('expected_quote_fen', confirmedFen)
  await batches.dispose()
  client.videoEstimate.mockResolvedValue({ fen: 700, basis: 'changed', items: [{ fen: 700, basis: 'changed' }] })
  const later = await make()
  await later.start(await later.replan(start.batch_id, {}), { sessionId: 'session-1', cwd: undefined })
  await settled(later, start.batch_id)
  const [first, repeated] = client.submit.mock.calls
  expect(repeated?.slice(0, 4)).toEqual(first?.slice(0, 4))
  expect(repeated?.[2]).toHaveProperty('expected_quote_fen', confirmedFen)
  expect(client.videoEstimate).toHaveBeenCalledTimes(1)
})

it('adds the original quote to an older uncertain request while retaining its key and generation inputs', async () => {
  const { client } = gateway()
  client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const { batches, make, folder } = await setup(client)
  const start = await started(batches, [episode('1', [5])])
  await settled(batches, start.batch_id)
  await batches.dispose()
  const file = join(folder, `${start.batch_id}.json`)
  const record = JSON.parse(await readFile(file, 'utf8')) as MuseVideoBatchRecord
  const sent = record.episodes[0]!.shots[0]!.sent
  if (sent === undefined) throw new Error('fixture has no sent request')
  delete sent.body.expected_quote_fen
  // A file written before run and shot times were kept.
  delete record.run_started_at
  delete record.episodes[0]!.shots[0]!.timing
  const original = structuredClone(sent)
  await writeFile(file, JSON.stringify(record))
  const later = await make()
  expect(later.view(start.batch_id).run_started_at).toBe(record.started_at)
  await later.start(await later.replan(start.batch_id, {}), { sessionId: 'session-1', cwd: undefined })
  await settled(later, start.batch_id)
  expect(Object.keys(later.view(start.batch_id, '1').shots?.[0]?.timing ?? {}).sort()).toEqual(['accepted_at', 'ended_at'])
  const repeated = client.submit.mock.calls[1]
  expect(repeated?.slice(0, 4)).toEqual(['video', original.key, { ...original.body, expected_quote_fen: 500 }, original.carded])
})

it.each([500, 0, null].flatMap(confirmedFen => [false, true].map(accepted => ({ confirmedFen, accepted }))))(
  'protects a legacy request with quote $confirmedFen after approval when already accepted is $accepted', async ({ confirmedFen, accepted }) => {
    const { client, submitted } = gateway(() => ({ state: 'done', cost: { fen: confirmedFen, state: confirmedFen === null ? 'unpriced' : 'exact' } }))
    const { batches, make, folder } = await setup(client)
    const accept = client.submit.getMockImplementation()
    if (accept === undefined) throw new Error('fixture has no submit implementation')
    let originalReceipt: Awaited<ReturnType<typeof accept>> | undefined
    const savedAtReadBack: Array<ShotsOnDisk[number]['sent']> = []
    let first = true, currentFen: number | null = confirmedFen
    client.videoEstimate.mockResolvedValue({ fen: confirmedFen, basis: 'original', items: [{ fen: confirmedFen, basis: 'original' }] })
    client.submit.mockImplementation(async (...args) => {
      if (first) {
        first = false
        if (accepted) originalReceipt = await accept(...args)
        throw new MuseGenerationError('uncertain')
      }
      savedAtReadBack.push((await onDisk(folder, batchId))[0]!.sent)
      if (originalReceipt !== undefined) return originalReceipt
      const body = args[2]
      const expected = 'expected_quote_fen' in body ? body.expected_quote_fen : undefined
      if (expected !== undefined && expected !== currentFen) throw new MuseGenerationError('request-conflict', '价格变了，请重新确认')
      return await accept(...args)
    })
    const startedBatch = await started(batches, [episode('1', [5])]), batchId = startedBatch.batch_id
    await settled(batches, batchId)
    await batches.dispose()
    const file = join(folder, `${batchId}.json`), record = JSON.parse(await readFile(file, 'utf8')) as MuseVideoBatchRecord
    const sent = record.episodes[0]!.shots[0]!.sent
    if (sent === undefined) throw new Error('fixture has no sent request')
    delete sent.body.expected_quote_fen
    const legacy = structuredClone(sent)
    await writeFile(file, JSON.stringify(record))
    const later = await make(), draft = await later.replan(batchId, {})
    currentFen = 700
    await later.start(draft, { sessionId: 'session-1', cwd: undefined })
    const view = await settled(later, batchId)
    expect(submitted).toHaveLength(accepted ? 1 : 0)
    expect(view).toMatchObject(accepted ? { state: 'done', totals: { done: 1 } } : { state: 'stopped', totals: { uncertain: 1 } })
    expect(client.submit.mock.calls[1]?.slice(0, 4)).toEqual(['video', legacy.key,
      { ...legacy.body, expected_quote_fen: confirmedFen }, legacy.carded])
    expect(savedAtReadBack[0]?.body).toHaveProperty('expected_quote_fen', confirmedFen)
    if (accepted) expect(later.view(batchId, '1').shots?.[0]?.job_id).toBe(originalReceipt?.job_id)
    expect(client.videoEstimate).toHaveBeenCalledTimes(1)
  },
)

it('leaves a legacy request with no reliable original quote for inspection without submitting', async () => {
  const { client } = gateway()
  client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const { batches, make, folder, warn } = await setup(client)
  const start = await started(batches, [episode('1', [5])])
  await settled(batches, start.batch_id)
  await batches.dispose()
  const file = join(folder, `${start.batch_id}.json`), record = JSON.parse(await readFile(file, 'utf8')) as MuseVideoBatchRecord
  const shot = record.episodes[0]!.shots[0]!
  if (shot.sent === undefined) throw new Error('fixture has no sent request')
  delete shot.sent.body.expected_quote_fen
  const { estimate_fen: _unavailable, ...withoutQuote } = shot
  const missing = JSON.stringify({ ...record, episodes: [{ ...record.episodes[0], shots: [withoutQuote] }] })
  await writeFile(file, missing)
  const later = await make()
  expect(() => later.view(start.batch_id)).toThrow(MuseGenerationError)
  expect(warn).toHaveBeenCalled()
  expect(await readFile(file, 'utf8')).toBe(missing)
  expect(client.submit).toHaveBeenCalledTimes(1)
})

it('rejects a negative confirmed quote in a saved request while retaining the file for inspection', async () => {
  const { client } = gateway()
  client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const { batches, make, folder, warn } = await setup(client)
  const start = await started(batches, [episode('1', [5])])
  await settled(batches, start.batch_id)
  await batches.dispose()
  const file = join(folder, `${start.batch_id}.json`)
  const record = JSON.parse(await readFile(file, 'utf8')) as MuseVideoBatchRecord
  const sent = record.episodes[0]!.shots[0]!.sent
  if (sent === undefined) throw new Error('fixture has no sent request')
  sent.body.expected_quote_fen = -1
  const invalid = JSON.stringify(record)
  await writeFile(file, invalid)
  const later = await make()
  expect(() => later.view(start.batch_id)).toThrow(MuseGenerationError)
  expect(warn).toHaveBeenCalled()
  expect(await readFile(file, 'utf8')).toBe(invalid)
  expect(client.submit).toHaveBeenCalledTimes(1)
})

it('keeps a shot uncertain when its read-back is refused, never sends it under another key, and retries only failed shots', async () => {
  const { client } = gateway(key => key.endsWith('-3') ? { state: 'failed', error: { kind: 'upstream', text: '额度不足' } } : { state: 'done' })
  client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
    .mockRejectedValueOnce(new MuseGenerationError('request-conflict', '这个编号已用于别的内容'))
  const { batches } = await setup(client, { concurrency: 1 })
  const start = await started(batches, [episode('1', [5, 5, 5])])
  await settled(batches, start.batch_id)
  const first = await batches.replan(start.batch_id, {})
  expect(first.pending).toMatchObject({ shots: 2, retried: 0 })
  await batches.start(first, { sessionId: 'session-1', cwd: undefined })
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'stopped', stop: { reason: 'failed', shot: '3' },
    totals: { uncertain: 1, done: 1, failed: 1, possibly_charged: 1 } })
  client.submit.mockRejectedValueOnce(new MuseGenerationError('quota-exhausted', '本月额度已用完'))
  const second = await batches.replan(start.batch_id, {})
  expect(second.pending).toMatchObject({ shots: 1, retried: 1 })
  await batches.start(second, { sessionId: 'session-1', cwd: undefined })
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'stopped', stop: { reason: 'uncertain', shot: '1' },
    totals: { uncertain: 1, done: 2, possibly_charged: 1 } })
  const calls = client.submit.mock.calls
  expect(calls.map(call => call[1].slice(start.batch_id.length))).toEqual(['-1', '-1', '-2', '-3', '-1', '-3-r1'])
  expect(new Set(calls.filter(call => call[1] === `${start.batch_id}-1`).map(call => JSON.stringify(call.slice(0, 4)))).size).toBe(1)
})

it('makes a request sent without an answer before the Host stopped uncertain, and sends nothing when the person stops the batch', async () => {
  let release = false
  const { client } = gateway(() => release ? { state: 'done' } : undefined)
  const accept = client.submit.getMockImplementation()
  if (accept === undefined) throw new Error('the gateway fixture answers submissions')
  client.submit.mockImplementationOnce(accept).mockImplementationOnce(async (_kind, _key, _body, _carded, signal) => {
    await new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true }) })
    throw new Error('an aborted submission has no answer')
  })
  const { batches, make } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5])])
  await vi.waitFor(() => { expect(client.submit).toHaveBeenCalledTimes(2) })
  await batches.dispose()
  const later = await make()
  expect(later.view(start.batch_id)).toMatchObject({ state: 'interrupted', totals: { running: 1, uncertain: 1, possibly_charged: 1 } })
  expect(later.view(start.batch_id, '1').shots?.[1]).toMatchObject({ shot: '2', state: 'uncertain', possibly_charged: true })
  release = true
  await later.stop(start.batch_id)
  expect(await settled(later, start.batch_id)).toMatchObject({ state: 'stopped', stop: { reason: 'stopped-by-person' },
    totals: { done: 1, uncertain: 1, possibly_charged: 1 } })
  expect(client.submit).toHaveBeenCalledTimes(2)
  const draft = await later.replan(start.batch_id, {})
  expect(draft.pending).toMatchObject({ shots: 0, read_back: 1 })
})

it('leaves a running batch interrupted at unload and at a restart, and follows its in-flight shots after the person stops it', async () => {
  let release = false
  const { client, submitted } = gateway(() => release ? { state: 'done' } : undefined)
  const { batches, make, folder } = await setup(client)
  const start = await started(batches, [episode('1', [5, 5, 5])])
  await vi.waitFor(() => { expect(submitted).toHaveLength(2) })
  await batches.dispose()
  const reads = client.job.mock.calls.length
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(client.job.mock.calls.length).toBe(reads)
  const file = join(folder, `${start.batch_id}.json`)
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ state: 'interrupted', stop: { reason: 'interrupted' } })
  // A record still marked running, as after a crash, is interrupted when read.
  const crashed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  await writeFile(file, JSON.stringify({ ...crashed, state: 'running', stop: undefined }))
  const later = await make()
  expect(later.view(start.batch_id)).toMatchObject({ state: 'interrupted', stop: { reason: 'interrupted' }, totals: { running: 2, queued: 1 } })
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ state: 'interrupted' })
  // The confirming conversation is told once, when it is open; another conversation hears nothing.
  const deliver = vi.fn((sessionId: string, _text: string, _summary: string) => sessionId === 'session-1')
  await later.noticeInterrupted(deliver)
  await later.noticeInterrupted(deliver)
  expect(deliver).toHaveBeenCalledTimes(1)
  expect(deliver.mock.calls[0]![1]).toContain(`视频批次 ${start.batch_id}（雨夜）中断了：出完 0/3 镜。原因：本机 Muse 重启时这一批还在出。`)
  expect(deliver.mock.calls[0]![1]).toContain('中断时有 2 镜已提交、还没拿到结果，没人在跟')
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ state: 'interrupted', notified: true })
  release = true
  expect(await later.stop(start.batch_id)).toMatchObject({ state: 'running', stop: { reason: 'stopped-by-person' } })
  expect(await settled(later, start.batch_id)).toMatchObject({ state: 'stopped', totals: { done: 2, queued: 1 } })
  expect(submitted).toHaveLength(2)
})

it('lists the batches a page\'s conversations confirmed for its background bubble, newest first, and an early stop only for a while', async () => {
  const { client, submitted } = gateway(() => undefined)
  const { batches, make, folder } = await setup(client, { botOf: id => id === 'session-1' ? { id: 'bot-1', name: '编剧' } : undefined })
  const live = await started(batches, [episode('1', [5]), episode('2', [5, 5])])
  await vi.waitFor(() => { expect(batches.view(live.batch_id).totals.running).toBe(2) })
  expect(submitted).toHaveLength(2)
  expect(batches.activity(new Set(['session-1']))).toEqual({ more: 0, batches: [{ batch_id: live.batch_id, state: 'running', project: '雨夜',
    episodes: { count: 2, first: '1', last: '2' }, totals: { shots: 3, seconds: 15, done: 0, running: 2, queued: 1, failed: 0, uncertain: 0 },
    bot_id: 'bot-1' }] })
  await batches.dispose()
  const record = JSON.parse(await readFile(join(folder, `${live.batch_id}.json`), 'utf8')) as MuseVideoBatchRecord
  const now = Date.now(), at = (ago: number) => new Date(now - ago).toISOString()
  const copy = async (id: string, change: Partial<MuseVideoBatchRecord>) => {
    await writeFile(join(folder, `${id}.json`), JSON.stringify({ ...record, batch_id: id, ...change }))
  }
  await copy('vb00000000a1', { state: 'stopped', stop: { reason: 'failed', text: '额度不足' }, finished_at: at(1000), created_at: at(5000) })
  await copy('vb00000000a2', { state: 'stopped', stop: { reason: 'over-estimate' }, finished_at: at(120_000), created_at: at(6000) })
  await copy('vb00000000a3', { state: 'stopped', stop: { reason: 'stopped-by-person' }, finished_at: at(1000) })
  await copy('vb00000000a4', { state: 'done', finished_at: at(1000) })
  await copy('vb00000000a5', { state: 'awaiting' })
  await copy('vb00000000a6', { session_id: 'session-2', created_at: at(3000) })
  await copy('vb00000000a7', { session_id: 'session-3' })
  await copy('vb00000000a8', { session_id: null })
  for (let index = 0; index < 21; index += 1) await copy(`vb00000001${index.toString(16).padStart(2, '0')}`, { session_id: 'session-4' })
  const later = await make()
  const waiting = { state: 'interrupted', project: '雨夜', episodes: { count: 2, first: '1', last: '2' },
    totals: { shots: 3, seconds: 15, done: 0, running: 2, queued: 1, failed: 0, uncertain: 0 }, stop: { reason: 'interrupted' } }
  expect(later.activity(new Set(['session-1', 'session-2']))).toEqual({ more: 0, batches: [
    { ...waiting, batch_id: live.batch_id, bot_id: 'bot-1' },
    { ...waiting, batch_id: 'vb00000000a6' },
    { ...waiting, batch_id: 'vb00000000a1', state: 'stopped', stop: { reason: 'failed', text: '额度不足' }, bot_id: 'bot-1' },
  ] })
  const many = later.activity(new Set(['session-4']))
  expect([many.batches.length, many.more, many.batches[0]?.batch_id]).toEqual([20, 1, 'vb0000000114'])
  // The early stop leaves the bubble once it ended longer ago than the configured time.
  vi.useFakeTimers({ toFake: ['Date'], now: now + 60_000 })
  try {
    expect(later.activity(new Set(['session-1'])).batches.map(entry => entry.batch_id)).toEqual([live.batch_id])
  } finally { vi.useRealTimers() }
})

it('uploads working-folder files once when the batch starts, and stops before submitting when an upload fails', async () => {
  const { client, submitted } = gateway()
  const { batches, upload } = await setup(client)
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script', episodes: [{ episode: '1',
    shots: [{ shot: '1', prompt: 'a', duration_sec: 5, refs: ['r-1'], files: ['face.png'], first_frame_file: 'frame.png' }] }] })
  expect(draft.needsFolder).toBe(true)
  await expect(batches.start(draft, { sessionId: 's', cwd: undefined })).rejects.toMatchObject({ code: 'invalid-input' })
  const view = await batches.start(draft, { sessionId: 's', cwd: '/work' })
  await settled(batches, view.batch_id)
  expect(upload.mock.calls.map(call => [call[0], call[1]])).toEqual([['/work', 'face.png'], ['/work', 'frame.png']])
  expect(submitted[0]!.body).toMatchObject({ refs: ['r-1', 'up-face.png'], first_frame: 'up-frame.png' })
  upload.mockRejectedValueOnce(new MuseGenerationError('upload-failed'))
  const broken = await batches.start(await batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [{ episode: '1', shots: [{ shot: '1', prompt: 'a', duration_sec: 5, files: ['gone.png'] }, { shot: '2', prompt: 'b', duration_sec: 5 }] }] }),
  { sessionId: 's', cwd: '/work' })
  expect(await settled(batches, broken.batch_id)).toMatchObject({ state: 'stopped', totals: { failed: 1, queued: 1 },
    stop: { reason: 'failed', shot: '1', text: '本机文件上传失败。' } })
  expect(submitted).toHaveLength(1)
})

it('starts an awaiting batch once with scalar edits, recomputes it without saving, and refuses a second start', async () => {
  const { client } = gateway()
  const { batches } = await setup(client)
  const quoted = await batches.quote(await batches.plan({ batchId: videoBatchId('session-1', 'ep1-3'), project: '雨夜', params: PARAMS,
    seconds: 'script', episodes: [episode('1', [5]), episode('2', [5, 5]), episode('3', [5])] }))
  expect(videoBatchId('session-1', 'ep1-3')).toBe(quoted.batch_id)
  const estimate = await batches.estimate(quoted.batch_id, { from_episode: '2', to_episode: '3', resolution: '480p' })
  expect(estimate).toMatchObject({ state: 'awaiting', params: { resolution: '480p' }, totals: { episodes: 2, shots: 3 } })
  expect((await batches.estimate(quoted.batch_id, { from_episode: '2' })).episodes.map(entry => entry.episode)).toEqual(['2', '3'])
  expect(batches.view(quoted.batch_id)).toMatchObject({ params: { resolution: '720p' }, totals: { episodes: 3 } })
  await expect(batches.edit(quoted.batch_id, { from_episode: '3', to_episode: '1' })).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(batches.edit(quoted.batch_id, { to_episode: '9' })).rejects.toMatchObject({ code: 'invalid-input' })
  const draft = await batches.edit(quoted.batch_id, { to_episode: '2' })
  await batches.start(draft, { sessionId: 'session-1', cwd: undefined })
  await expect(batches.edit(quoted.batch_id, {})).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(batches.start(draft, { sessionId: 'session-1', cwd: undefined })).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(batches.plan({ batchId: quoted.batch_id, project: null, params: PARAMS, seconds: 'script', episodes: [episode('1', [5])] }))
    .rejects.toMatchObject({ code: 'invalid-input', reason: expect.stringContaining(quoted.batch_id) as string })
  expect((await settled(batches, quoted.batch_id)).totals).toMatchObject({ episodes: 2, shots: 3, done: 3 })
})

it('keeps the view without episode detail under 16 KB for 100 episodes and lists the newest batches first', async () => {
  const { client } = gateway(() => undefined)
  const { batches } = await setup(client, { maxEpisodes: 100, maxShots: 500 })
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: '一部很长的剧名用来量出最大的读模型', params: PARAMS, seconds: 'script',
    episodes: Array.from({ length: 100 }, (_, index) => episode(`第${index + 1}集`, [5, 5, 5, 5, 5])) })
  const view = await batches.quote(draft)
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThan(16 * 1024)
  expect(batches.list()[0]).toMatchObject({ batch_id: view.batch_id, totals: { episodes: 100, shots: 500 } })
  expect(batches.list()[0]).not.toHaveProperty('episodes')
})

it('ignores an unreadable batch file with a warning and keeps the readable ones', async () => {
  const { client } = gateway()
  const { batches, make, folder, warn } = await setup(client)
  const quoted = await batches.quote(await batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [episode('1', [5])] }))
  await writeFile(join(folder, 'vb0000000000.json'), '{"version":1')
  const later = await make()
  expect(later.list().map(row => row.batch_id)).toEqual([quoted.batch_id])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('vb0000000000.json'), expect.anything())
})

it('retains the episode in a restored notice that recorded no specific shot', async () => {
  const { client } = gateway()
  const { batches, make, folder } = await setup(client)
  const id = videoBatchId(undefined)
  const draft = await batches.plan({ batchId: id, project: null, params: PARAMS, seconds: 'script', episodes: [episode('1', [5])] })
  await writeFile(join(folder, `${id}.json`), JSON.stringify({ ...draft.record, state: 'interrupted', session_id: 'fixture-session',
    stop: { reason: 'interrupted', episode: '1' } }))
  const restored = await make()
  const notice = vi.fn<(sessionId: string, text: string, summary: string) => boolean>(() => true)
  await restored.noticeInterrupted(notice)
  expect(notice.mock.calls[0]?.[1]).toContain('原因：本机 Muse 重启时这一批还在出，第 1 集。')
})

it('reports done shots without an exact price as partly unpriced', async () => {
  const { client } = gateway(() => ({ state: 'done', cost: { fen: null, state: 'unpriced' } }))
  const { batches } = await setup(client)
  const start = await started(batches, [episode('1', [5])])
  expect((await settled(batches, start.batch_id)).spent).toEqual({ fen: 0, yuan: '0.00', state: 'partly-unpriced' })
  expect(batches.view(start.batch_id, '1').shots?.[0]).not.toHaveProperty('cost_fen')
})

it('says what a failed shot cost, and what a resume pays again for it', async () => {
  let failOnce = true
  const { client } = gateway((key) => {
    if (!key.endsWith('-1') || !failOnce) return { state: 'done' }
    failOnce = false
    return { state: 'failed', cost: { fen: 200, state: 'exact' }, error: { kind: 'upstream', text: '供应商出错。' } }
  })
  const { batches, notify } = await setup(client, { concurrency: 1 })
  const start = await started(batches, [episode('1', [5, 5])])
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'stopped', stop: { reason: 'failed', cost_fen: 200 } })
  await vi.waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })
  expect(notify.mock.calls[0]![1]).toContain('原因：有镜头失败，第 1 集「1」：供应商出错。这一镜扣了 ¥2.00。')
  const draft = await batches.replan(start.batch_id, {})
  expect(draft.pending).toMatchObject({ shots: 2, retried: 1, retried_earlier_fen: 200, retried_fen: 500 })
  await batches.start(draft, { sessionId: 'session-1', cwd: '/work' })
  expect(await settled(batches, start.batch_id)).toMatchObject({ state: 'done', spent: { fen: 1200 } })
  expect(batches.view(start.batch_id, '1').shots?.[0]).toMatchObject({ state: 'done', cost_fen: 500, earlier_fen: 200 })
})

it('names each shot\'s portraits in the estimate, shows a failed one on the card and confirms it on the shots that name it', async () => {
  const { client, submitted } = gateway()
  const priced = client.videoEstimate.getMockImplementation()
  const fallback = { char_id: brandString<MusePortraitId>('c_1'), fail_reason: '不是人脸', text: '这个人像入库没通过（原因：不是人脸），会改用原图生成，可能被审核拦下；被拦下不扣钱' }
  // c_9 was not asked for, so no shot of this start names it and the card does not show it.
  client.videoEstimate.mockImplementationOnce(async (items, signal) => ({ ...await priced!(items, signal),
    portrait_fallback: [fallback, { char_id: brandString<MusePortraitId>('c_9'), text: '另一个' }] }))
  const { batches } = await setup(client, { concurrency: 1 })
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', params: PARAMS, seconds: 'script', episodes: [{ episode: '1', shots: [
    { shot: '1', prompt: '陈山回头', refs: ['portrait:c_1', 'ref-x'], duration_sec: 5 },
    { shot: '2', prompt: '林月看陈山', refs: ['portrait:c_2'], first_frame: 'portrait:c_1', duration_sec: 5 },
    { shot: '3', prompt: '空镜', duration_sec: 5 },
    { shot: '4', prompt: '陈山走远', refs: ['portrait:c_1', 'portrait:c_1'], duration_sec: 5 },
  ] }] })
  expect(client.videoEstimate.mock.calls[0]![0]).toEqual([
    { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', duration_sec: 5, shots: 2, portraits: ['c_1'] },
    { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', duration_sec: 5, shots: 1, portraits: ['c_1', 'c_2'] },
    { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', duration_sec: 5, shots: 1 }])
  expect(draft.pending.portrait_fallback).toEqual([{ ...fallback, episode: '1', shot: '1', shots: 3 }])
  const view = await batches.start(draft, { sessionId: 'session-1', cwd: undefined })
  await settled(batches, view.batch_id)
  expect(confirmations(submitted, view.batch_id)).toEqual([['-1', true], ['-2', true], ['-3', undefined], ['-4', true]])
  expect((submitted[1]!.body as { refs: string[]; first_frame: string })).toMatchObject({ refs: ['portrait:c_2'], first_frame: 'portrait:c_1' })

  await expect(batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [{ episode: '1', shots: [{ shot: '1', prompt: 'p', refs: ['portrait:陈山'], duration_sec: 5 }] }] }))
    .rejects.toMatchObject({ code: 'invalid-input' })
  await expect(batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [{ episode: '1', shots: [{ shot: '1', prompt: 'p', first_frame: 'portrait:x_1', duration_sec: 5 }] }] }))
    .rejects.toMatchObject({ code: 'invalid-input', reason: '「1」的「1」的人像要写成 portrait:c_…，编号来自 muse_asset_card。' })
})

it('stops on a shot refused for a failed portrait nobody confirmed, then names it on the resume card and confirms it', async () => {
  const { client, submitted } = gateway()
  client.submit.mockRejectedValueOnce(new MuseGenerationError('portrait-fallback-unconfirmed', '有人像入库没通过，确认后带上 confirm_portrait_fallback 再提交'))
  const { batches } = await setup(client, { concurrency: 1 })
  const params = { ...PARAMS, ratio: null }
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', params, seconds: 'script', episodes: [{ episode: '1', shots: [
    { shot: '1', prompt: '陈山回头', refs: ['portrait:c_1'], duration_sec: 5 }, { shot: '2', prompt: '陈山走远', refs: ['portrait:c_1'], duration_sec: 5 },
  ] }] })
  expect(draft.pending.portrait_fallback).toEqual([])
  const view = await batches.start(draft, { sessionId: 'session-1', cwd: undefined })
  expect(await settled(batches, view.batch_id)).toMatchObject({ state: 'stopped', totals: { failed: 1, queued: 1 }, stop: { reason: 'failed', episode: '1', shot: '1',
    text: '这个镜头用到的人像入库没通过，网关没有收下这个镜头，也没扣钱；接着出时付款卡会写明这个人像改用原图生成，请对方确认。' } })
  const fallback = { char_id: brandString<MusePortraitId>('c_1'), text: '这个人像入库没通过，会改用原图生成，可能被审核拦下；被拦下不扣钱' }
  client.videoEstimate.mockResolvedValueOnce({ fen: 1000, basis: '按秒', items: [{ fen: 1000, basis: '按秒' }], portrait_fallback: [fallback] })
  const again = await batches.replan(view.batch_id, {})
  expect(again.pending.portrait_fallback).toEqual([{ ...fallback, episode: '1', shot: '1', shots: 2 }])
  expect(client.videoEstimate.mock.calls.at(-1)![0]).toEqual([{ model: 'seedance-2.0', resolution: '720p', duration_sec: 5, shots: 2, portraits: ['c_1'] }])
  await batches.start(again, { sessionId: 'session-1', cwd: undefined })
  expect(await settled(batches, view.batch_id)).toMatchObject({ state: 'done' })
  expect(confirmations(submitted, view.batch_id)).toEqual([['-1-r1', true], ['-2', true]])
})

it('rejects empty or oversized episode labels, missing shots and invalid shot text before estimating', async () => {
  const { client } = gateway()
  const { batches } = await setup(client)
  const inputs = [
    episode(' ', [5]),
    episode('x'.repeat(21), [5]),
    episode('第1集', []),
    { episode: '第1集', shots: [{ shot: '', prompt: '海边邮局', duration_sec: 5 }] },
    { episode: '第1集', shots: [{ shot: 'x'.repeat(41), prompt: '海边邮局', duration_sec: 5 }] },
    { episode: '第1集', shots: [{ shot: '片头', prompt: ' ', duration_sec: 5 }] },
    episode('第1集', [0]),
  ]
  for (const input of inputs) {
    await expect(batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script', episodes: [input] }))
      .rejects.toMatchObject({ code: 'invalid-input' })
  }
  expect(client.videoEstimate).not.toHaveBeenCalled()
})

it('rejects an estimate that does not have one result per request item', async () => {
  const { client } = gateway()
  const { batches } = await setup(client)
  client.videoEstimate.mockResolvedValueOnce({ fen: 500, basis: '按秒', items: [] })
  await expect(batches.plan({ batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [episode('1', [5])] })).rejects.toMatchObject({ code: 'invalid-response' })
  expect(client.submit).not.toHaveBeenCalled()
})

it('refuses to restart a batch that is still awaiting confirmation or running', async () => {
  const { client } = gateway(() => undefined)
  const { batches } = await setup(client)
  const id = videoBatchId(undefined)
  const draft = await batches.plan({ batchId: id, project: '海边邮局', params: PARAMS, seconds: 'script', episodes: [episode('1', [5])] })
  await batches.quote(draft)
  await expect(batches.replan(id, {})).rejects.toMatchObject({ code: 'invalid-input' })
  const next = await batches.plan({ batchId: videoBatchId(undefined), project: '海边邮局', params: PARAMS, seconds: 'script', episodes: [episode('1', [5])] })
  const running = await batches.start(next, { sessionId: 'fixture-session', cwd: '/work' })
  await expect(batches.replan(running.batch_id, {})).rejects.toMatchObject({ code: 'invalid-input' })
  await batches.dispose()
})

it('uploads a first frame from the workspace and preserves an output with unknown duration', async () => {
  const output = { ref: brandString<MuseGenerationRef>('out-unknown-duration'), type: 'video' as const }
  const { client, submitted } = gateway(() => ({ state: 'done', outputs: [output] }))
  const { batches, upload, folder } = await setup(client)
  const draft = await batches.plan({
    batchId: videoBatchId(undefined), project: '雨夜', params: { model: 'seedance-2.5', resolution: null, ratio: null }, seconds: 'script',
    episodes: [{ episode: '序章', shots: [{ shot: '邮局外', prompt: '夜雨中的邮局', duration_sec: 5, first_frame_file: 'frame.png' }] }],
  })
  const initial = await batches.start(draft, { sessionId: 'fixture-session', cwd: '/work' })
  expect(await settled(batches, initial.batch_id)).toMatchObject({ state: 'done' })
  expect(upload.mock.calls[0]?.slice(0, 2)).toEqual(['/work', 'frame.png'])
  expect(submitted[0]?.body).toMatchObject({ first_frame: 'up-frame.png', model: 'seedance-2.5' })
  expect(submitted[0]?.body).not.toHaveProperty('ratio')
  expect(submitted[0]?.body).not.toHaveProperty('resolution')
  expect(batches.view(initial.batch_id, '序章').shots?.[0]?.outputs).toEqual([{ ref: output.ref }])
  await vi.waitFor(async () => {
    expect((await onDisk(folder, initial.batch_id))[0]?.outputs).toEqual([{ ref: output.ref }])
  })
})

it('uploads a reference without supplying a first frame to the gateway', async () => {
  const { client, submitted } = gateway()
  const { batches, upload } = await setup(client)
  const draft = await batches.plan({
    batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [{ episode: '1', shots: [{ shot: '1', prompt: '邮局内景', duration_sec: 5, files: ['reference.png'] }] }],
  })
  const initial = await batches.start(draft, { sessionId: 'fixture-session', cwd: '/work' })
  expect(await settled(batches, initial.batch_id)).toMatchObject({ state: 'done' })
  expect(upload.mock.calls.map(([cwd, path]) => [cwd, path])).toEqual([['/work', 'reference.png']])
  expect(submitted[0]?.body).toMatchObject({ refs: ['up-reference.png'] })
  expect(submitted[0]?.body).not.toHaveProperty('first_frame')
})

it('halts before any upload or charge when a file draft reaches the worker without a directory', async () => {
  const { client } = gateway()
  const { batches, upload } = await setup(client)
  const draft = await batches.plan({
    batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [{ episode: '1', shots: [{ shot: '1', prompt: '邮局内景', duration_sec: 5, files: ['reference.png'] }] }],
  })
  const displayedWithoutWarning = { ...draft, needsFolder: false }
  const start = await batches.start(displayedWithoutWarning, { sessionId: 'fixture-session', cwd: undefined })
  expect(await settled(batches, start.batch_id)).toMatchObject({
    state: 'stopped', totals: { failed: 1 }, stop: { reason: 'failed', text: '需要在一个有工作目录的对话里使用本机文件。' },
  })
  expect(upload).not.toHaveBeenCalled()
  expect(client.submit).not.toHaveBeenCalled()
})

it('reports an unexpected polling failure and retains the accepted job for inspection', async () => {
  const { client, submitted } = gateway()
  const { batches, warn } = await setup(client)
  const failure = new Error('fixture polling clock failed')
  const delay = vi.spyOn(Timers, 'setTimeout').mockRejectedValueOnce(failure)
  try {
    const start = await started(batches, [episode('1', [5])])
    expect(await settled(batches, start.batch_id)).toMatchObject({
      state: 'stopped', totals: { running: 1 }, stop: { reason: 'failed', text: '出片后台出错。' },
    })
    expect(batches.view(start.batch_id, '1').shots?.[0]?.job_id).toBe(`job-${start.batch_id}-1`)
    expect(submitted).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(`muse-account: video batch ${start.batch_id} stopped after an unexpected failure`, failure)
  } finally { delay.mockRestore() }
})

it('points to the uncertain shot after earlier shots completed and a read-back still cannot confirm it', async () => {
  const { client, submitted } = gateway()
  const submit = client.submit.getMockImplementation()
  if (!submit) throw new Error('Fixture gateway submission implementation missing')
  client.submit.mockImplementation(async (...args) => {
    if (args[1].endsWith('-2')) throw new MuseGenerationError('uncertain')
    return await submit(...args)
  })
  const { batches } = await setup(client)
  const initial = await started(batches, [episode('1', [5, 5])])
  expect(await settled(batches, initial.batch_id)).toMatchObject({ totals: { done: 1, uncertain: 1 } })

  const draft = await batches.replan(initial.batch_id, {})
  await batches.start(draft, { sessionId: 'session-1', cwd: '/work' })
  expect(await settled(batches, initial.batch_id)).toMatchObject({
    state: 'stopped', stop: { reason: 'uncertain', episode: '1', shot: '2' }, totals: { done: 1, uncertain: 1 },
  })
  expect(keys(submitted, initial.batch_id)).toEqual(['-1'])
})

it('stops the workspace upload queue when its first reference fails', async () => {
  const { client } = gateway()
  const { batches, upload } = await setup(client, { concurrency: 1 })
  upload.mockRejectedValueOnce(new Error('fixture upload transport detail'))
  const draft = await batches.plan({
    batchId: videoBatchId(undefined), project: null, params: PARAMS, seconds: 'script',
    episodes: [{ episode: '1', shots: [
      { shot: '1', prompt: '邮局内景', duration_sec: 5, files: ['reference.png'] },
      { shot: '2', prompt: '邮局外景', duration_sec: 5, files: ['outside.png'] },
    ] }],
  })
  const initial = await batches.start(draft, { sessionId: 'fixture-session', cwd: '/work' })
  expect(await settled(batches, initial.batch_id)).toMatchObject({ state: 'stopped', totals: { failed: 1, queued: 1 },
    stop: { reason: 'failed', shot: '1', text: '出片后台出错。' } })
  expect(upload.mock.calls.map(([, path]) => path)).toEqual(['reference.png'])
  expect(client.submit).not.toHaveBeenCalled()
})

it('drops a restored quote and preserves a completed batch when stopped again', async () => {
  const { client } = gateway()
  const { batches, make, folder } = await setup(client)
  const quoted = await batches.quote(await batches.plan({ batchId: videoBatchId(undefined), project: null,
    params: PARAMS, seconds: 5, episodes: [episode('1', [5])] }))
  const startedBatch = await started(batches, [episode('1', [5])])
  const completed = await settled(batches, startedBatch.batch_id)
  await batches.dispose()
  const restored = await make()
  expect(await restored.stop(quoted.batch_id)).toBe('dropped')
  expect(await readdir(folder)).not.toContain(`${quoted.batch_id}.json`)
  expect(await restored.stop(startedBatch.batch_id)).toEqual(completed)
})

it('drops an awaiting batch while its edited quote is queued behind a write', async () => {
  const { client } = gateway()
  const { batches, folder } = await setup(client)
  const id = videoBatchId(undefined)
  const draft = await batches.plan({ batchId: id, project: '雨夜', params: PARAMS, seconds: 5, episodes: [episode('1', [5])] })
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const original = Atomic.writeFileAtomic
  const write = vi.spyOn(Atomic, 'writeFileAtomic').mockImplementationOnce(async (...args) => {
    entered.resolve(undefined)
    await release.promise
    await original(...args)
  })
  const first = batches.quote(draft), pending: Promise<unknown>[] = [first]
  try {
    await Promise.race([entered.promise, first.then(() => { throw new Error('The initial quote did not enter its write') })])
    const edited = await batches.edit(id, { resolution: '480p' })
    const saving = batches.quote(edited), dropping = batches.stop(id)
    pending.push(saving, dropping)
    release.resolve(undefined)
    await expect(dropping).resolves.toBe('dropped')
    await saving
    expect(write).toHaveBeenCalledTimes(1)
    expect(await readdir(folder)).not.toContain(`${id}.json`)
    expect(client.submit).not.toHaveBeenCalled()
  } finally {
    release.resolve(undefined)
    await Promise.allSettled(pending)
    write.mockRestore()
  }
})

it('persists an interrupted batch if the host unloads before its stopped runner starts', async () => {
  const { client } = gateway()
  const ready = Promise.withResolvers<undefined>()
  const { batches, make, notify } = await setup(client, { detach: async (operation) => {
    await ready.promise
    await operation()
  } })
  let closing: Promise<void> | undefined
  try {
    const initial = await started(batches, [episode('1', [5])])
    await batches.stop(initial.batch_id)
    closing = batches.dispose()
    ready.resolve(undefined)
    await closing
    const restored = await make()
    expect(restored.view(initial.batch_id)).toMatchObject({ state: 'interrupted', stop: { reason: 'stopped-by-person' } })
    expect(client.submit).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  } finally {
    ready.resolve(undefined)
    await closing
  }
})

it('follows a job again when a poll fails without interrupting its submission', async () => {
  const { client } = gateway()
  client.job.mockRejectedValueOnce(new Error('fixture poll unavailable'))
  const { batches } = await setup(client)
  const initial = await started(batches, [episode('1', [5])])
  expect(await settled(batches, initial.batch_id)).toMatchObject({ state: 'done', totals: { done: 1 } })
  expect(client.submit).toHaveBeenCalledTimes(1)
  expect(client.job).toHaveBeenCalledTimes(2)
})

it('retains a refused submission’s recommended model and its measured failure rate', async () => {
  const { client } = gateway()
  const alternatives = [{ id: 'seedance-2.5', stats: { window_days: 7, jobs: 42, done: 37, failed: 5, enough: true, fail_rate: 0.12 } }]
  client.submit.mockRejectedValueOnce(new MuseGenerationError('upstream-unavailable', '供应商维护中', undefined, 'seedance-2.5', alternatives))
  const { batches, notify } = await setup(client)
  const initial = await started(batches, [episode('1', [5])])
  expect(await settled(batches, initial.batch_id)).toMatchObject({ state: 'stopped',
    stop: { reason: 'failed', text: '供应商维护中', hint: 'seedance-2.5', alternatives } })
  await vi.waitFor(() => { expect(notify.mock.calls[0]?.[1]).toContain('近 7 天 42 单，失败 12%') })
  expect(client.job).not.toHaveBeenCalled()
})

it('reports a gateway refusal with no dedicated message or reason', async () => {
  const { client } = gateway()
  client.submit.mockRejectedValueOnce(new MuseGenerationError('not-ready'))
  const { batches } = await setup(client)
  const initial = await started(batches, [episode('1', [5])])
  expect(await settled(batches, initial.batch_id)).toMatchObject({ state: 'stopped', stop: { text: '没有完成（not-ready）。' } })
  expect(client.job).not.toHaveBeenCalled()
})

it('lists the change from the model’s default resolution when resuming a failed batch', async () => {
  const { client } = gateway()
  client.submit.mockRejectedValueOnce(new Error('fixture submit transport detail'))
  const { batches } = await setup(client)
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: '雨夜', seconds: 'script',
    params: { model: 'seedance-2.5', resolution: null, ratio: null }, episodes: [episode('1', [5])] })
  const initial = await batches.start(draft, { sessionId: 'fixture-session', cwd: '/work' })
  expect(await settled(batches, initial.batch_id)).toMatchObject({ state: 'stopped', stop: { text: '出片后台出错。' } })
  const resumed = await batches.replan(initial.batch_id, { resolution: '480p' })
  expect(resumed.changes).toEqual(['清晰度 默认 → 480p'])
})

it('rejects a file-backed draft if the confirming turn has no workspace', async () => {
  const { client } = gateway()
  const { batches, upload } = await setup(client)
  const draft = await batches.plan({
    batchId: videoBatchId(undefined), project: '海边邮局', params: PARAMS, seconds: 'script',
    episodes: [{ episode: '序章', shots: [{ shot: '邮局外', prompt: '夜雨中的邮局', duration_sec: 5, first_frame_file: 'frame.png' }] }],
  })
  const failure = await batches.start(draft, { sessionId: 'fixture-session', cwd: undefined }).catch((error: unknown) => error)
  expect(failure).toMatchObject({ code: 'invalid-input' })
  expect(JSON.stringify(failure)).toContain('工作目录')
  expect(upload).not.toHaveBeenCalled()
  expect(client.submit).not.toHaveBeenCalled()
})

it('keeps a shot uncertain when the gateway cannot confirm an accepted job', async () => {
  const { client } = gateway(() => ({ state: 'uncertain' }))
  const { batches } = await setup(client)
  const view = await started(batches, [episode('序章', [5])])
  expect(await settled(batches, view.batch_id)).toMatchObject({
    state: 'stopped', totals: { uncertain: 1 },
    stop: { reason: 'uncertain', episode: '序章', text: '网关不确定供应商是否受理了这个镜头。' },
  })
})

it('keeps a named batch stable without a conversation', () => {
  expect(videoBatchId(undefined, 'workspace-preview')).toBe(videoBatchId(undefined, 'workspace-preview'))
  expect(videoBatchId(undefined, 'workspace-preview')).not.toBe(videoBatchId('another-session', 'workspace-preview'))
})

it('does not submit an unconfirmed draft after its service has closed', async () => {
  const { client } = gateway()
  const { batches } = await setup(client)
  const draft = await batches.plan({ batchId: videoBatchId(undefined), project: '海边邮局', params: PARAMS, seconds: 'script',
    episodes: [episode('1', [5])] })
  await batches.dispose()
  await expect(batches.quote(draft)).rejects.toMatchObject({ code: 'unavailable' })
  expect(client.submit).not.toHaveBeenCalled()
})

it('keeps the completed batch when its end notification fails', async () => {
  const { client } = gateway()
  const { batches, notify, warn, folder } = await setup(client)
  const failure = new Error('fixture conversation no longer reachable')
  notify.mockRejectedValueOnce(failure)
  const view = await started(batches, [episode('1', [5])])
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledWith('muse-account: the end of video batch ' + view.batch_id + ' could not be told to its conversation', failure)
  })
  expect(batches.view(view.batch_id).state).toBe('done')
  expect((await onDisk(folder, view.batch_id))[0]?.state).toBe('done')
})

it('warns when the host cannot start a batch runner', async () => {
  const { client } = gateway()
  const failure = new Error('fixture worker unavailable')
  const { batches, warn } = await setup(client, { detach: async () => { throw failure } })
  const view = await started(batches, [episode('1', [5])])
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledWith('muse-account: the runner of video batch ' + view.batch_id + ' failed', failure)
  })
  expect(client.submit).not.toHaveBeenCalled()
})

it('warns if a batch cannot be saved after the storage folder changes', async () => {
  const { client } = gateway()
  const { batches, folder, warn } = await setup(client)
  const id = videoBatchId(undefined)
  const draft = await batches.plan({ batchId: id, project: null, params: PARAMS, seconds: 'script', episodes: [episode('1', [5])] })
  await rmdir(folder)
  await writeFile(folder, 'fixture file in place of directory')
  await batches.quote(draft)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls[0]?.[0]).toContain('was not written')
  expect(await readFile(folder, 'utf8')).toBe('fixture file in place of directory')
})

it('persists progress while the gateway job is still running', async () => {
  const { client } = gateway(() => ({ state: 'running', progress: 0.45 }))
  const { batches, folder } = await setup(client)
  const initial = await started(batches, [episode('1', [5])])
  await vi.waitFor(async () => {
    expect((await onDisk(folder, initial.batch_id))[0]).toMatchObject({ state: 'running', progress: 0.45 })
  }, { timeout: 5000 })
  await batches.dispose()
})
