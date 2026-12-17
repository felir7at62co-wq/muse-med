/** Exercise the desktop erasure entry point with a changing catalogue, source receipts and provider status. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MuseMediaPostprocessJobKey } from '@deepseek-ai/dsh-muse-account'
import { expect, it, onTestFinished, vi } from 'vitest'
import { storyboardMethod, type MethodArgs } from '../src/methods.ts'
import type { MediaPostprocessClient } from '../src/mediakit.ts'

const yudian = { id: 26, modelId: 'quzimuToB', platformId: 'YU_DIAN', unitPrice: 1, unit: '元/分钟', videoStandards: [] }
const volc = { id: 67, modelId: 'ark-erase-video-subtitle-pro', platformId: 'AI_MEDIA_KIT', unitPrice: 0, unit: '元/条', videoStandards: [] }
const alternate = { id: 68, modelId: 'erase-video-subtitle-pro', platformId: 'AI_MEDIA_KIT', unitPrice: 1, unit: '元/条', videoStandards: [] }
const missingPosition = { msg: '字幕位置信息不能为空', code: 500 }
const alternateInput = { model_id: alternate.modelId, platform_id: alternate.platformId, erase_mode: 'automatic' as const,
  estimated_cost_cny: '1.00', estimate_basis: 'Offline fixture for an explicitly quoted alternate route' }
const args = { method: 'erase_subtitle', task_id: 42, video_width: 720, video_height: 1280 }
const jobKey = brandString<MuseMediaPostprocessJobKey>('a'.repeat(64))
async function fixture(sourceTask = 42, firstErasureTask = 601, scriptId = 2708) {
  const root = await mkdtemp(join(tmpdir(), 'yudian-priority-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const ledger = new JubianLedger({ root, defaultLimitCents: () => 10000 })
  const remote = { rows: [volc, yudian], job: 'running', catalogueDenied: false,
    refusal: undefined as (() => Response) | undefined }
  const gateway: MediaPostprocessClient = {
    previewMediaPostprocess: vi.fn(async () => ({ state: 'ready', jobKey, amount: '1.00', unit: 'CNY' } as const)),
    submitMediaPostprocess: vi.fn(async () => ({ state: 'accepted' } as const)),
    statusMediaPostprocess: vi.fn(async () => ({ state: 'pending' } as const)),
    claimMediaPostprocessFallback: vi.fn(async () => true),
  }
  const writes: Record<string, unknown>[] = []
  const client = new JubianClient({ baseUrl: 'https://routes.invalid', credential: async () => 'offline',
    fetch: async (input, init) => {
      const { pathname } = new URL(input instanceof Request ? input.url : String(input))
      let data: unknown
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
      if (pathname.endsWith(`/task/${sourceTask}`)) data = { id: sourceTask, scriptId, episodeId: 46744 }
      else if (pathname.endsWith('/sub/list')) {
        const id = body.aigcVideoTaskId
        data = { total: 1, rows: [{ id, aigcVideoTaskId: id, taskStatus: 'succeeded', duration: 18, firstResultId: 123,
          resultList: [{ taskType: id === sourceTask ? 1 : 10, resultStatus: 'succeeded', tosVideoUrl: 'https://media.invalid/source.mp4' }] }] }
      } else if (pathname.endsWith('/getSelectList')) {
        if (remote.catalogueDenied) return Response.json({ code: 403, msg: 'offline denial' })
        data = remote.rows
      } else if (pathname.endsWith('/subtitleEraser')) {
        writes.push(body)
        if (body.modelId === alternate.modelId && remote.refusal !== undefined) return remote.refusal()
        data = { taskId: firstErasureTask + writes.length - 1 }
      } else if (pathname.includes('/task/')) data = { id: Number(pathname.split('/').at(-1)), taskType: 10, taskStatus: remote.job }
      else throw Error('Unexpected provider request ' + pathname)
      return Response.json({ code: 200, data })
    } })
  const run = (key: string, extra: Partial<MethodArgs> = {}, offline = false) => storyboardMethod(client, ledger,
    { ...args, task_id: sourceTask, ...extra, idempotency_key: key },
    { defaultErasureRouting: true, ...(offline ? {} : { postprocess: gateway }) })
  return { root, ledger, remote, writes, gateway, run }
}

it.each([false, true])('uses an unused route after the EP11 P4 rejection, including noncanonical JSON (%s)', async (formatted) => {
  const f = await fixture(1134938, 1134941, 7241)
  f.remote.rows.push(alternate)
  await expect(f.run('free-ark', { model_id: volc.modelId, only_if_verified_free: true })).resolves
    .toMatchObject({ accepted_task_id: '1134941', verified_free: true })
  expect(await f.ledger.find('free-ark')).toMatchObject({ quote_standard_id: 67, quoted_amount: '0.00', outcome: 'accepted' })
  f.remote.job = 'failed'
  f.remote.refusal = () => formatted
    ? new Response(JSON.stringify(missingPosition, null, 2), { status: 200 }) : Response.json(missingPosition)
  await expect(f.run('refused-position', alternateInput)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  const refusal = await f.ledger.find('refused-position')
  expect(refusal).toMatchObject({ outcome: 'unknown', http_status: 200, application_code: 500 })
  if (!formatted) expect(refusal?.response_sha256)
    .toBe('sha256:5cd4258e62775637c09b62795c4b19673378764163a2e763f9a69e716baad7d2')
  await expect(f.run('refused-position', alternateInput)).resolves
    .toMatchObject({ replayed: true, outcome: 'unknown', accepted_task_id: null })
  await expect(f.run('repeat-alternate', alternateInput)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(f.run('repeat-ark', { model_id: volc.modelId, only_if_verified_free: true }))
    .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.writes).toHaveLength(2)
  await expect(f.run('independent-route')).resolves.toMatchObject({ accepted_task_id: '1134943', erase_model_id: yudian.modelId })
  expect(f.writes.map(write => write.modelId)).toEqual([volc.modelId, alternate.modelId, yudian.modelId])
  const state: unknown = JSON.parse(await readFile(join(f.root, 'subtitle-erasure', '1134938.json'), 'utf8'))
  expect(state).toMatchObject({ tried: [volc.modelId, alternate.modelId, yudian.modelId], jubianJob: 1134943 })
  expect(f.gateway.submitMediaPostprocess).not.toHaveBeenCalled()
})

it.each([
  { title: 'generic application failure', payload: { code: 500, msg: 'operation interrupted' }, status: 200 },
  { title: 'response includes a task identity', payload: { ...missingPosition, data: { taskId: 999 } }, status: 200 },
  { title: 'response includes an extra field', payload: { ...missingPosition, data: null }, status: 200 },
  { title: 'response repeats the application code', payload: '{"code":200,"msg":"字幕位置信息不能为空","code":500}', status: 200 },
  { title: 'transport server failure', payload: missingPosition, status: 500 },
])('keeps $title unresolved instead of permitting another paid erasure', async ({ payload, status }) => {
  const f = await fixture()
  f.remote.rows.push(alternate)
  f.remote.refusal = () => typeof payload === 'string' ? new Response(payload, { status }) : Response.json(payload, { status })
  await expect(f.run('unresolved', alternateInput)).rejects.toMatchObject({ code: status === 200 ? 'CONTRACT_CHANGED' : 'NETWORK_ERROR' })
  await expect(f.run('next')).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.writes).toHaveLength(1)
  expect(f.gateway.submitMediaPostprocess).not.toHaveBeenCalled()
})

it('keeps a local ledger failure out of provider rejection and sends nothing before reservation', async () => {
  const f = await fixture()
  const failure = Object.assign(new Error('Cannot write the local reservation'), { code: 'EIO' })
  vi.spyOn(f.ledger, 'beginChecked').mockRejectedValueOnce(failure)

  await expect(f.run('local-error')).rejects.toBe(failure)
  expect(await f.ledger.find('local-error')).toBeUndefined()
  expect(f.writes).toHaveLength(0)
  expect(f.gateway.submitMediaPostprocess).not.toHaveBeenCalled()

  await expect(f.run('local-error')).resolves.toMatchObject({ accepted_task_id: '601', erase_model_id: yudian.modelId })
  expect(f.writes.map(write => write.modelId)).toEqual([yudian.modelId])
})

it('dispatches an 18-second source in Yudian, Jubian Volcengine, gateway order without resending a pending operation', async () => {
  const f = await fixture()
  const first = await f.run('one')
  expect(first).toMatchObject({ provider: 'jubian', erase_model_id: yudian.modelId, accepted_task_id: '601' })
  expect(f.writes[0]).toMatchObject({ modelId: yudian.modelId, platformId: yudian.platformId, zimuTop: 570, scriptId: 2708 })
  await expect(f.run('two')).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(await f.run('one')).toMatchObject({ replayed: true, accepted_task_id: '601' })
  expect(f.gateway.previewMediaPostprocess).not.toHaveBeenCalled()
  f.remote.job = 'failed'
  expect(await f.run('two')).toMatchObject({ provider: 'jubian', erase_model_id: volc.modelId, accepted_task_id: '602' })
  expect(f.writes[1]).toMatchObject({ modelId: volc.modelId, platformId: volc.platformId })
  expect(f.writes[1]).not.toHaveProperty('zimuTop')
  expect(await f.run('three')).toMatchObject({ provider: 'volcengine-mediakit', processing_job_key: jobKey })
  await expect(f.run('another')).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(await f.run('three')).toMatchObject({ status: 'pending', replayed: true })
  expect(f.writes).toHaveLength(2)
  expect(f.gateway.submitMediaPostprocess).toHaveBeenCalledTimes(1)
})

it('holds an already successful source until a different explicit route is requested after quality review', async () => {
  const f = await fixture()
  await f.run('original')
  f.remote.job = 'succeeded'
  await expect(f.run('another')).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  const sameRegion = { model_id: yudian.modelId, platform_id: yudian.platformId, erase_mode: 'region' as const }
  for (const subtitle_box of [undefined, { zimuLeft: 0, zimuTop: 570, zimuWidth: 719, zimuHeight: 720 }]) {
    await expect(f.run('same-region', { ...sameRegion, ...(subtitle_box ? { subtitle_box } : {}) }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  }
  await f.run('after-inspection', { model_id: volc.modelId, platform_id: volc.platformId })
  expect(f.writes.map(write => write.modelId)).toEqual([yudian.modelId, volc.modelId])
})

it('treats an explicitly selected provider and its default as the same custom Yudian region', async () => {
  const f = await fixture()
  const alternate = { model_id: yudian.modelId, subtitle_box: { zimuLeft: 2, zimuTop: 600, zimuWidth: 658, zimuHeight: 500 } }
  await f.run('clip-region', alternate)
  f.remote.job = 'failed'
  await expect(f.run('duplicate-region', { ...alternate, platform_id: yudian.platformId })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.writes).toHaveLength(1)
})

it('uses the next verified quote when Yudian lacks a unique price; never overrides a caller-selected model', async () => {
  const f = await fixture()
  f.remote.rows.push(yudian)
  expect(await f.run('automatic', {}, true)).toMatchObject({ erase_model_id: volc.modelId })
  f.remote.job = 'failed'
  await expect(f.run('explicit', { model_id: yudian.modelId })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.writes).toHaveLength(1)
})

it('preserves an older caller’s explicit automatic platform and cannot charge it again after gateway rejection', async () => {
  const f = await fixture()
  await f.run('explicit-platform', { platform_id: volc.platformId })
  expect(f.writes[0]).toMatchObject({ modelId: volc.modelId })
  f.remote.job = 'failed'
  vi.mocked(f.gateway.submitMediaPostprocess).mockResolvedValue({ state: 'rejected' })
  expect(await f.run('gateway', { erase_provider: 'muse_gateway' })).toMatchObject({ status: 'rejected', processing_job_key: jobKey })
  vi.mocked(f.gateway.statusMediaPostprocess).mockResolvedValue({ state: 'rejected' })
  await expect(f.run('gateway', { model_id: volc.modelId })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.writes).toHaveLength(1)
  expect(f.gateway.claimMediaPostprocessFallback).not.toHaveBeenCalled()
})

it('resumes legacy gateway and native reservations without querying a new catalogue or sending another paid job', async () => {
  const f = await fixture(), path = join(f.root, 'subtitle-erasure', '42.json')
  await f.run('historical-native')
  await rm(path)
  f.remote.catalogueDenied = true
  expect(await f.run('historical-native')).toMatchObject({ replayed: true })
  expect(f.writes).toHaveLength(1)
  await f.run('historical-gateway')
  await rm(path)
  expect(await f.run('historical-gateway')).toMatchObject({ provider: 'volcengine-mediakit', status: 'pending', replayed: true })
  expect(f.gateway.submitMediaPostprocess).toHaveBeenCalledTimes(1)
})

it('remembers a failed pre-upgrade gateway job when retrying the source on Jubian', async () => {
  const f = await fixture()
  await f.run('old-gateway', { erase_provider: 'muse_gateway' })
  // The old release persisted the gateway binding without a source-scoped attempt or migration index.
  await rm(join(f.root, 'subtitle-erasure'), { recursive: true })
  vi.mocked(f.gateway.statusMediaPostprocess).mockResolvedValue({ state: 'failed' })

  await expect(f.run('after-upgrade')).resolves.toMatchObject({ erase_model_id: yudian.modelId, accepted_task_id: '601' })
  expect(f.gateway.statusMediaPostprocess).toHaveBeenCalledWith(jobKey, undefined)
  f.remote.job = 'failed'
  await expect(f.run('next-route')).resolves.toMatchObject({ erase_model_id: volc.modelId, accepted_task_id: '602' })
  await expect(f.run('exhausted')).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.writes.map(write => write.modelId)).toEqual([yudian.modelId, volc.modelId])
  expect(f.gateway.submitMediaPostprocess).toHaveBeenCalledTimes(1)
})

it('reports exhausted routes and rejects conflicting explicit gateway constraints without submitting', async () => {
  const f = await fixture()
  f.remote.rows = []
  await expect(f.run('no-route', {}, true)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  f.remote.catalogueDenied = true
  await expect(f.run('denied', {}, true)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  await expect(f.run('invalid', { erase_provider: 'muse_gateway', only_if_verified_free: true }))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(f.writes).toHaveLength(0)
  expect(f.gateway.submitMediaPostprocess).not.toHaveBeenCalled()
})
