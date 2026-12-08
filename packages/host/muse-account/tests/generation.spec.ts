/** Generation transport: login cookie, fixed refusals, uncertain submissions, direct uploads and signed links. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseGenerationClient } from '../src/generation.ts'
import type { MuseGenerationJobId, MuseGenerationRef, MuseGenerationRequestId, MusePortraitId } from '../src/generation-types.ts'
import { writeMuseSession } from '../src/session.ts'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

interface Seen { readonly url: string; readonly init: RequestInit }

async function fixture(reply: (url: string, init: RequestInit) => Response | Promise<Response>, signedIn = true,
  deadlines: { readonly requestTimeoutMs?: number; readonly portraitSubmitTimeoutMs?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'muse-generation-'))
  dirs.push(dir)
  const baseUrl = 'https://muse.test', sessionFile = join(dir, 'session.json')
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl, cookie: '__Host-muse=secret-session', username: 'alice' })
  const seen: Seen[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url
    seen.push({ url, init: init ?? {} })
    return await reply(url, init ?? {})
  }
  const options = { baseUrl, sessionFile, requestTimeoutMs: 2000, uploadTimeoutMs: 2000,
    portraitSubmitTimeoutMs: 2000, maxReplyBytes: 65_536, maxImageBytes: 16, maxVideoBytes: 1024, ...deadlines }
  const client = new MuseGenerationClient({ ...options, fetcher })
  return { client, seen, options, fetcher }
}

const key = brandString<MuseGenerationRequestId>('batch-1')
const ref = (value: string) => brandString<MuseGenerationRef>(value)

it.each([500, null])('omits the confirmed video quote %s from quote requests and preserves it on submit', async (fen) => {
  const { client, seen } = await fixture(url => url.endsWith('/quote') ? Response.json({ fen: 700, basis: 'changed' })
    : Response.json({ job_id: 'job-1', request_id: 'batch-1', state: 'queued' }))
  const body = { prompt: '视频镜头', model: 'seedance-2.0', expected_quote_fen: fen }
  await client.quote('video', body)
  await client.submit('video', key, body, true)
  expect(JSON.parse(seen[0]!.init.body as string)).not.toHaveProperty('expected_quote_fen')
  expect(JSON.parse(seen[1]!.init.body as string)).toHaveProperty('expected_quote_fen', fen)
})

it('submits with the login cookie, the request key and the card flag, and returns the receipt only', async () => {
  const { client, seen } = await fixture(() => Response.json({ job_id: 'job-1', request_id: 'batch-1', state: 'queued', supplier_task: 'x' }))
  const receipt = await client.submit('image', key, { prompt: '白底道具图', ratio: '3:4' }, true)
  expect(receipt).toEqual({ job_id: 'job-1', request_id: 'batch-1', state: 'queued' })
  expect(seen[0]!.url).toBe('https://muse.test/api/muse/gen/image')
  const headers = new Headers(seen[0]!.init.headers)
  expect(headers.get('cookie')).toBe('__Host-muse=secret-session')
  expect(headers.get('origin')).toBe('https://muse.test')
  expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ request_id: 'batch-1', prompt: '白底道具图', ratio: '3:4', carded: true })
  expect(JSON.stringify(receipt)).not.toContain('secret-session')
  expect(headers.has('x-muse-session')).toBe(false)
  // The money ledger's report labels ride on the same request and never replace the login.
  await client.submit('video', key, { prompt: 'p' }, true, undefined,
    { sessionId: 's-1', bot: { id: 'bot-1', name: '剪辑' }, batch: 'vb0123456789' })
  const labelled = new Headers(seen[1]!.init.headers)
  expect([labelled.get('x-muse-session'), labelled.get('x-muse-bot-id'), labelled.get('x-muse-bot-name'), labelled.get('x-muse-batch'),
    labelled.get('cookie')]).toEqual([createHash('sha256').update('s-1').digest('hex'), 'bot-1', encodeURIComponent('剪辑'),
    'vb0123456789', '__Host-muse=secret-session'])
})

it('maps named refusals and keeps the gateway sentence only for codes it owns', async () => {
  const quota = await fixture(() => Response.json({ code: 'quota_exhausted', reason: '本月额度已用完' }, { status: 402 }))
  await expect(quota.client.submit('video', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'quota-exhausted', reason: '本月额度已用完' })
  const upstream = await fixture(() => Response.json({ code: 'upstream_unavailable', reason: '供应商暂时不可用' }, { status: 503 }))
  await expect(upstream.client.submit('video', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'upstream-unavailable' })
  const conflict = await fixture(() => Response.json({ code: 'request_conflict' }, { status: 409 }))
  // On a paid submission a conflict over the key means an earlier submission may stand, so acceptance is unknown.
  await expect(conflict.client.submit('image', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'uncertain' })
  const unknown = await fixture(() => Response.json({ code: 'internal', reason: 'stack trace secret' }, { status: 400 }))
  await expect(unknown.client.quote('image', { prompt: 'p' })).rejects.toMatchObject({ code: 'invalid-input', reason: undefined })
  const limited = await fixture(() => new Response('{}', { status: 429, headers: { 'retry-after': '7' } }))
  await expect(limited.client.job(brandString<MuseGenerationJobId>('job-1'))).rejects.toMatchObject({ code: 'rate-limited', retryAfter: 7 })
  const proxy = await fixture(() => new Response('<html>Not Found</html>', { status: 404 }))
  await expect(proxy.client.job(brandString<MuseGenerationJobId>('job-1'))).rejects.toMatchObject({ code: 'server-not-configured' })
})

it('keeps the default model hint after a named model failed, and reads quotes, costs and models with their basis', async () => {
  const named = await fixture(() => Response.json({ code: 'upstream_unavailable', reason: '这个模型的供应商暂时不可用', hint: 'muse-image' }, { status: 503 }))
  await expect(named.client.submit('image', key, { prompt: 'p', model: 'gemini-3.1-flash-image' }, false))
    .rejects.toMatchObject({ code: 'upstream-unavailable', hint: 'muse-image' })
  const priced = await fixture(url => url.endsWith('/quote')
    ? Response.json({ fen: 45, yuan: '0.45', basis: '按张', model: 'gpt-image-2.6' })
    : url.endsWith('/models')
      ? Response.json({ image: { logical: { id: 'muse-image', chain: ['gpt-image-2.6', 'gpt-image-2.5'], current: 'gpt-image-2.6' },
        models: [{ id: 'gpt-image-2.6', price: { unit: 'image', yuan_per_unit: 0.45, basis: '按张' }, status: 'available' }] },
      video: { models: [{ id: 'seedance-2.0', price: { unit: 'second', yuan_per_unit: 1, basis: '按秒' }, status: 'available' }] }, upscale: {}, erase: {} })
      : Response.json({ job_id: 'job-3', kind: 'image', state: 'done', model: 'gpt-image-2.5',
        outputs: [{ ref: 'out-3', kind: 'image' }], cost: { fen: 40, yuan: '0.40', state: 'exact', basis: '按张' },
        attempts: [{ model: 'gpt-image-2.6', error_kind: 'upstream' }] }))
  const video = await fixture(() => Response.json({ code: 'upstream_unavailable', reason: 'seedance-2.0 的供应商额度不足',
    alternatives: [{ id: 'seedance-2.5', price: { unit: 'second', yuan_per_unit: 1.2, basis: '按秒' }, status: 'available' }] }, { status: 503 }))
  await expect(video.client.submit('video', key, { prompt: 'p', model: 'seedance-2.0' }, true))
    .rejects.toMatchObject({ code: 'upstream-unavailable', alternatives: [{ id: 'seedance-2.5' }] })
  expect(await priced.client.quote('image', { prompt: 'p' })).toEqual({ fen: 45, yuan: '0.45', basis: '按张', model: 'gpt-image-2.6' })
  expect((await priced.client.models()).image.logical?.current).toBe('gpt-image-2.6')
  expect(await priced.client.job(brandString<MuseGenerationJobId>('job-3'))).toMatchObject({ model: 'gpt-image-2.5',
    outputs: [{ ref: 'out-3', type: 'image' }], cost: { yuan: '0.40', basis: '按张' }, attempts: [{ model: 'gpt-image-2.6' }] })
})

it('reports a paid submission whose acceptance cannot be confirmed as uncertain, but a failed read as unavailable', async () => {
  const broken = await fixture(() => new Response('oops', { status: 502 }))
  await expect(broken.client.submit('image', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'uncertain' })
  await expect(broken.client.job(brandString<MuseGenerationJobId>('job-1'))).rejects.toMatchObject({ code: 'unavailable' })
  const offline = await fixture(() => { throw new TypeError('network down') })
  await expect(offline.client.submit('erase', key, { source: ref('in-1') }, false)).rejects.toMatchObject({ code: 'uncertain' })
  await expect(offline.client.list({})).rejects.toMatchObject({ code: 'unavailable' })
  const garbled = await fixture(() => Response.json({ accepted: true }))
  await expect(garbled.client.submit('image', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'uncertain' })
})

it('requires a current login before any request', async () => {
  const { client, seen } = await fixture(() => Response.json({}), false)
  await expect(client.quote('image', { prompt: 'p' })).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(seen).toEqual([])
  const expired = await fixture(() => new Response(null, { status: 401 }))
  await expect(expired.client.job(brandString<MuseGenerationJobId>('job-1'))).rejects.toMatchObject({ code: 'sign-in-required' })
})

it('uploads straight to storage without the login cookie and returns only the reference', async () => {
  const { client, seen } = await fixture(url => url.endsWith('/api/muse/gen/upload')
    ? Response.json({ ref: 'in-7', put_url: 'https://muse.tos.test/muse-gen/in/x.png?sig=abc', headers: { 'content-type': 'image/png' }, expires_at: 1 })
    : new Response(null, { status: 200 }))
  const result = await client.upload({ kind: 'image', mime: 'image/png', sha256: 'a'.repeat(64), body: new Blob(['pixels']) })
  expect(result).toBe('in-7')
  expect(seen.map(item => item.url)).toEqual(['https://muse.test/api/muse/gen/upload', 'https://muse.tos.test/muse-gen/in/x.png?sig=abc'])
  expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ kind: 'image', mime: 'image/png', bytes: 6, sha256: 'a'.repeat(64) })
  expect(new Headers(seen[1]!.init.headers).get('cookie')).toBeNull()
  expect(seen[1]!.init.method).toBe('PUT')
})

it('refuses oversized files before asking for a signature and hides a failed storage write', async () => {
  const big = await fixture(() => Response.json({}))
  await expect(big.client.upload({ kind: 'image', mime: 'image/png', sha256: 'a'.repeat(64), body: new Blob(['x'.repeat(17)]) }))
    .rejects.toMatchObject({ code: 'file-too-large' })
  expect(big.seen).toEqual([])
  const denied = await fixture(url => url.endsWith('/upload')
    ? Response.json({ ref: 'in-8', put_url: 'https://muse.tos.test/in/y.png?sig=secret-signature', expires_at: 1 })
    : new Response('AccessDenied secret-signature', { status: 403 }))
  const error = await denied.client.upload({ kind: 'image', mime: 'image/png', sha256: 'a'.repeat(64), body: new Blob(['ok']) }).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code: 'upload-failed' })
  expect(JSON.stringify(error)).not.toContain('secret-signature')
  const http = await fixture(() => Response.json({ ref: 'in-9', put_url: 'http://plain.test/in.png', expires_at: 1 }))
  await expect(http.client.upload({ kind: 'image', mime: 'image/png', sha256: 'a'.repeat(64), body: new Blob(['ok']) }))
    .rejects.toMatchObject({ code: 'invalid-response' })
})

it('pages jobs with scalar filters and shows the stored prompt preview as the prompt', async () => {
  const { client, seen } = await fixture(() => Response.json({
    items: [{ job_id: 'job-2', kind: 'image', state: 'done', outputs: [{ ref: 'out-1', kind: 'image', w: 1024, h: 1536 }],
      prompt_preview: '白底', cost: { fen: null, state: 'unpriced' } }], next: 'c2', window: { from: '2026-11-20T00:00:00+08:00', to: '2026-11-27T00:00:00+08:00' } }))
  const page = await client.list({ state: 'done', kind: 'image', q: '白底', limit: 20 })
  expect(new URL(seen[0]!.url).search).toBe('?state=done&kind=image&q=%E7%99%BD%E5%BA%95&limit=20')
  expect(page).toEqual({ next: 'c2', window: { from: '2026-11-20T00:00:00+08:00', to: '2026-11-27T00:00:00+08:00' }, items: [{ job_id: 'job-2', kind: 'image', state: 'done',
    outputs: [{ ref: 'out-1', type: 'image', w: 1024, h: 1536 }], prompt: '白底', cost: { fen: null, state: 'unpriced' } }] })
})

it('asks for small images where a card wants them, and keeps the output\'s size and the gateway\'s sentence', async () => {
  const { client, seen } = await fixture(() => Response.json({ items: [
    { ref: 'out-1', ok: true, url: 'https://muse.tos.test/out/1.mp4?sig=1', expires_at: 9, kind: 'video',
      width: 720, height: 1280, duration_sec: 5 },
    { ref: 'out-2', ok: false, code: 'forbidden', reason: '你没有权限看这条生成记录' },
  ] }))
  expect(await client.media([ref('out-1'), ref('out-2')], undefined, 'thumb')).toEqual([
    { ref: 'out-1', url: 'https://muse.tos.test/out/1.mp4?sig=1', expires_at: 9, kind: 'video',
      width: 720, height: 1280, duration_sec: 5 },
    { ref: 'out-2', code: 'forbidden', reason: '你没有权限看这条生成记录' }])
  expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ refs: ['out-1', 'out-2'], size: 'thumb' })
})

it('signs links in the order asked and refuses a reply that does not match the references', async () => {
  const ok = await fixture(() => Response.json({ items: [
    { ref: 'out-1', ok: true, url: 'https://muse.tos.test/out/1.png?sig=1', expires_at: 9, kind: 'image' },
    { ref: 'out-2', ok: false, code: 'gone' },
  ] }))
  expect(await ok.client.media([ref('out-1'), ref('out-2')])).toEqual([
    { ref: 'out-1', url: 'https://muse.tos.test/out/1.png?sig=1', expires_at: 9, kind: 'image' }, { ref: 'out-2', code: 'gone' }])
  const swapped = await fixture(() => Response.json({ items: [{ ref: 'out-2', ok: false, code: 'gone' }, { ref: 'out-1', ok: false, code: 'gone' }] }))
  await expect(swapped.client.media([ref('out-1'), ref('out-2')])).rejects.toMatchObject({ code: 'invalid-response' })
})

it('reads running and project-less jobs with nulls, keeps error alternatives, and treats a restarting gateway as unavailable', async () => {
  const failedJob = await fixture(() => Response.json({ job_id: 'gj_1', request_id: 'r1', kind: 'video', state: 'failed', outputs: [], prompt: '',
    model: 'seedance-2.0', project: null, started_at: '2026-11-27T01:00:00.000Z', finished_at: null,
    error: { kind: 'upstream_unavailable', text: '额度不足', alternatives: [{ id: 'seedance-2.5', status: 'available' }] },
    attempts: [{ model: 'seedance-2.0', error_kind: 'timeout', possible_double_charge: true }] }))
  expect(await failedJob.client.job(brandString<MuseGenerationJobId>('gj_1'))).toMatchObject({ project: null, finished_at: null,
    error: { alternatives: [{ id: 'seedance-2.5' }] }, attempts: [{ possible_double_charge: true }] })
  const restarting = await fixture(() => Response.json({ code: 'gateway_restarting', reason: '网关正在重启，请稍后再试' }, { status: 503 }))
  await expect(restarting.client.submit('image', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'unavailable' })
  const bare = await fixture(() => Response.json({ image: { models: [] }, video: { models: [] }, upscale: null, erase: null }))
  expect(await bare.client.models()).toMatchObject({ upscale: null, erase: null })
})

it('reads this month\'s quota, reads a gateway without the quota route as not knowing, and keeps the quota a refusal names', async () => {
  const read = await fixture(() => Response.json({ period: 'month', month: '2026-11', limit_fen: 50_000, used_fen: 38_000, left_fen: 12_000,
    unpriced: null, enforced: true, blocked: false, as_of: '2026-11-27T12:00:00.000Z', stale: false }))
  expect(await read.client.quota()).toEqual({ month: '2026-11', limit_fen: 50_000, used_fen: 38_000, left_fen: 12_000, unpriced: null,
    enforced: true, blocked: false, as_of: '2026-11-27T12:00:00.000Z', stale: false })
  const unset = await fixture(() => Response.json({ period: 'month', month: null, limit_fen: null, used_fen: null, left_fen: null, blocked: false,
    as_of: null, stale: true }))
  expect(await unset.client.quota()).toMatchObject({ limit_fen: null, enforced: null, unpriced: null, stale: true })
  const older = await fixture(() => Response.json({ code: 'not_found' }, { status: 404 }))
  expect(await older.client.quota()).toBeUndefined()
  const spent = await fixture(() => Response.json({ code: 'quota_exhausted', reason: '本月额度已用完', limit_fen: 50_000, left_fen: 0 }, { status: 402 }))
  await expect(spent.client.submit('image', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'quota-exhausted',
    quota: { limit_fen: 50_000, left_fen: 0 } })
})

it('keeps the gateway\'s sentence for a model it does not run, and the reason on the model list', async () => {
  const refused = await fixture(() => Response.json({ code: 'model_unavailable', reason: '视频模型 seedance-2.0 暂不可用：视频生成暂不提供，请用剧变连接器' }, { status: 400 }))
  await expect(refused.client.submit('video', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'invalid-input',
    reason: '视频模型 seedance-2.0 暂不可用：视频生成暂不提供，请用剧变连接器' })
  // A closed model as the gateway lists it: `status: "unavailable"` with its `reason` beside the model's other fields.
  const price = { unit: 'second', yuan_per_unit: 0.46, basis: '按剧变价目估算：720p 每秒约 ¥0.46' }
  const listed = await fixture(() => Response.json({ image: { models: [] }, upscale: null, erase: null,
    video: { models: [{ id: 'seedance-2.0', price, status: 'unavailable', reason: '视频生成暂不提供，请用剧变连接器', ratios: ['9:16'],
      durations: [4, 15], resolutions: ['720p'], audio: true }] } }))
  // Sound is the model's own: the gateway's flag for it is not passed on.
  expect((await listed.client.models()).video.models[0]).toEqual({ id: 'seedance-2.0', price, ratios: ['9:16'], durations: [4, 15],
    resolutions: ['720p'], unavailable: { reason: '视频生成暂不提供，请用剧变连接器' } })
  // The gateway's quality note is kept, trimmed and cut at 400 characters, and a blank one is dropped.
  const noted = await fixture(() => Response.json({ image: { models: [{ id: 'gpt-image-2', quality: '   ' }] }, upscale: null, erase: null,
    video: { models: [{ id: 'a', quality: '  现在效果最好  ' }, { id: 'b', quality: '好'.repeat(500) }] } }))
  const models = await noted.client.models()
  expect(models.video.models.map(model => model.quality?.length ?? model.quality)).toEqual([6, 400])
  expect(models.video.models[0]?.quality).toBe('现在效果最好')
  expect(models.image.models[0]).not.toHaveProperty('quality')
  // A failed job's other models keep their quality notes.
  const job = await fixture(() => Response.json({ job_id: 'j1', kind: 'video', state: 'failed', outputs: [],
    error: { kind: 'upstream_unavailable', text: '供应商拒绝', alternatives: [{ id: 'a', quality: ' 稳 ' }, { id: 'b', quality: '' }] } }))
  expect((await job.client.job(brandString<MuseGenerationJobId>('j1'))).error?.alternatives).toEqual([{ id: 'a', quality: '稳' }, { id: 'b' }])
})

it('passes on what the gateway measured for each model and its remark on video resolutions, and drops a summary it cannot read', async () => {
  const measured = { window_days: 30, jobs: 24, done: 21, failed: 3, enough: true, fail_rate: 0.125, content_rejected: 2,
    avg_cost_yuan: 3.6 }
  const few = { window_days: 30, jobs: 2, done: 2, failed: 0, enough: false }
  const listed = await fixture(() => Response.json({ upscale: null, erase: null,
    image: { models: [{ id: 'gpt-image-2', quality: '首选', stats: few }] },
    video: { resolution_note: '  480p 便宜，是常用的 ', models: [{ id: 'a', stats: measured }, { id: 'b', stats: { jobs: 'many' } },
      { id: 'c', stats: { ...few, fail_rate: 2 } }] } }))
  const models = await listed.client.models()
  expect(models.image.models[0]).toEqual({ id: 'gpt-image-2', quality: '首选', stats: few })
  expect(models.video.resolution_note).toBe('480p 便宜，是常用的')
  expect(models.video.models).toEqual([{ id: 'a', stats: measured }, { id: 'b' }, { id: 'c' }])
  expect(models.image).not.toHaveProperty('resolution_note')
  // A failed video's other models carry the same measurements.
  const job = await fixture(() => Response.json({ job_id: 'j1', kind: 'video', state: 'failed', outputs: [],
    error: { kind: 'upstream_unavailable', text: '供应商拒绝', alternatives: [{ id: 'a', quality: '稳', stats: measured }, { id: 'b', stats: null }] } }))
  expect((await job.client.job(brandString<MuseGenerationJobId>('j1'))).error?.alternatives)
    .toEqual([{ id: 'a', quality: '稳', stats: measured }, { id: 'b' }])
})

it('keeps the gateway\'s sentence when neither side could read a source video\'s length, on the quote and the submission', async () => {
  const unknown = await fixture(() => Response.json({ code: 'source_length_unknown', reason: '量不出这段视频的时长，换个文件试试' }, { status: 422 }))
  const body = { source: ref('gu_1') }
  await expect(unknown.client.quote('upscale', body)).rejects.toMatchObject({ code: 'source-length-unknown',
    reason: '量不出这段视频的时长，换个文件试试' })
  await expect(unknown.client.submit('erase', key, body, false)).rejects.toMatchObject({ code: 'source-length-unknown' })
})

it('keeps health readings, closes a model with any other status in a sentence, and reads the rest of the list', async () => {
  const listed = await fixture(() => Response.json({ upscale: null, erase: null, video: { models: [] }, image: { models: [
    { id: 'a', status: 'available' }, { id: 'f', status: 'failing', last_error_kind: 'timeout' }, { id: 'u', status: 'unknown' },
    { id: 'blank', status: 'unavailable', reason: '  ' }, { id: 'paused', status: 'paused' },
    { id: 'said', status: 'paused', reason: '供应商维护到 18 点' }, { id: 'odd', status: 'Paused <b>' },
    { id: 'own', status: 'paused', unavailable: { reason: '网关自己写的原因' } }, { id: 'object', unavailable: { reason: '对象写法' } },
  ] } }))
  const unknown = '是 Muse 不认识的，先不用它；Muse 可能需要更新。'
  expect((await listed.client.models()).image.models).toEqual([
    { id: 'a', status: 'available' }, { id: 'f', status: 'failing', last_error_kind: 'timeout' }, { id: 'u', status: 'unknown' },
    { id: 'blank', unavailable: { reason: '网关把这个模型标为暂不可用，没有说原因。' } },
    { id: 'paused', unavailable: { reason: `网关给这个模型的状态「paused」${unknown}` } },
    { id: 'said', unavailable: { reason: `网关给这个模型的状态「paused」${unknown}网关说：供应商维护到 18 点` } },
    { id: 'odd', unavailable: { reason: `网关给这个模型的状态${unknown}` } },
    { id: 'own', unavailable: { reason: '网关自己写的原因' } }, { id: 'object', unavailable: { reason: '对象写法' } },
  ])
})

it('keeps the gateway\'s note on an open or a closed model, cut to 200 characters and dropped when blank', async () => {
  const long = '镜'.repeat(250)
  const listed = await fixture(() => Response.json({ upscale: null, erase: null, image: { models: [] }, video: { models: [
    { id: 'strict', status: 'available', note: '  审核较严，涉及真人形象容易被拒 ' }, { id: 'closed', status: 'unavailable', reason: '维护中', note: '恢复后价格不变' },
    { id: 'long', note: long }, { id: 'blank', note: '   ' }, { id: 'plain' },
  ] } }))
  expect((await listed.client.models()).video.models).toEqual([
    { id: 'strict', status: 'available', note: '审核较严，涉及真人形象容易被拒' },
    { id: 'closed', note: '恢复后价格不变', unavailable: { reason: '维护中' } },
    { id: 'long', note: '镜'.repeat(200) }, { id: 'blank' }, { id: 'plain' },
  ])
})

it('keeps a refusal\'s other models when one of them carries a status Muse does not know', async () => {
  const refused = await fixture(() => Response.json({ code: 'upstream_unavailable', reason: 'seedance-2.0 的供应商额度不足',
    alternatives: [{ id: 'seedance-2.5', status: 'available' }, { id: 'seedance-3', status: 'warming' }, { id: 'seedance-4' }] }, { status: 503 }))
  await expect(refused.client.submit('video', key, { prompt: 'p', model: 'seedance-2.0' }, true)).rejects.toMatchObject({
    code: 'upstream-unavailable', reason: 'seedance-2.0 的供应商额度不足',
    alternatives: [{ id: 'seedance-2.5', status: 'available' }, { id: 'seedance-3', status: 'unknown' }, { id: 'seedance-4' }] })
})

it('reports a paid submission whose key conflicts or whose 2xx receipt cannot be read as possibly accepted', async () => {
  const conflict = await fixture(() => Response.json({ code: 'request_conflict', reason: '这个 request_id 已经用过，参数不一样' }, { status: 409 }))
  await expect(conflict.client.submit('image', key, { prompt: 'p' }, true)).rejects.toMatchObject({ code: 'uncertain',
    reason: '这个 request_id 已经用过，参数不一样' })
  const unreadable = await fixture(() => new Response('{"job_id":', { status: 202, headers: { 'content-type': 'application/json' } }))
  await expect(unreadable.client.submit('image', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'uncertain' })
  const broken = await fixture(() => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('connection reset')) } }),
    { status: 202, headers: { 'content-type': 'application/json' } }))
  await expect(broken.client.submit('image', key, { prompt: 'p' }, false)).rejects.toMatchObject({ code: 'uncertain' })
  const read = await fixture(() => new Response('{"job_id":', { status: 200, headers: { 'content-type': 'application/json' } }))
  await expect(read.client.job(brandString<MuseGenerationJobId>('job-1'))).rejects.toMatchObject({ code: 'invalid-response' })
})

const portraitId = (value: string) => brandString<MusePortraitId>(value)
const FALLBACK = [{ char_id: 'c_1', fail_reason: '不是人脸', text: '这个人像入库没通过（原因：不是人脸），会改用原图生成，可能被审核拦下；被拦下不扣钱' }]

it('registers and reads portraits, names them in estimates, and refuses a clip whose failed portrait was not confirmed', async () => {
  const { client, seen } = await fixture((url) => {
    if (url.endsWith('/api/muse/gen/portraits')) {
      return Response.json({ char_id: 'c_1', status: 'pending', reused: true, checked_at: null, created_at: '2026-12-05T00:00:00.000Z' })
    }
    if (url.endsWith('/api/muse/gen/portraits/c_1')) {
      return Response.json({ char_id: 'c_1', status: 'failed', fail_reason: '不是人脸', fallback_text: FALLBACK[0]!.text,
        checked_at: '2026-12-05T00:01:00.000Z', created_at: '2026-12-05T00:00:00.000Z' })
    }
    if (url.endsWith('/video/estimate')) {
      return Response.json({ fen: 500, cap_fen: 530, basis: '共 1 项', items: [{ fen: 500, cap_fen: 530, basis: '5 秒 × 1 条' }], portrait_fallback: FALLBACK })
    }
    return Response.json({ code: 'portrait_fallback_unconfirmed', reason: '有人像入库没通过，确认后带上 confirm_portrait_fallback 再提交', portrait_fallback: FALLBACK },
      { status: 409 })
  })
  expect(await client.enrolPortrait(ref('ref-1'))).toEqual({ char_id: 'c_1', status: 'pending', checked_at: null })
  expect([seen[0]!.url, seen[0]!.init.method, JSON.parse(seen[0]!.init.body as string)]).toEqual(['https://muse.test/api/muse/gen/portraits', 'POST', { ref: 'ref-1' }])
  expect(await client.portrait(portraitId('c_1'))).toEqual({ char_id: 'c_1', status: 'failed', fail_reason: '不是人脸', checked_at: '2026-12-05T00:01:00.000Z' })
  expect(seen[1]!.init.method).toBe('GET')
  const estimate = await client.videoEstimate([{ model: 'seedance-2.0', duration_sec: 5, shots: 1, portraits: [portraitId('c_1')] }])
  expect(estimate.portrait_fallback).toEqual(FALLBACK)
  expect(JSON.parse(seen[2]!.init.body as string)).toEqual({ items: [{ model: 'seedance-2.0', duration_sec: 5, shots: 1, portraits: ['c_1'] }] })
  // The gateway refused the clip before any charge, so the refusal is certain, not an unknown acceptance.
  await expect(client.submit('video', key, { prompt: 'p', refs: [ref('portrait:c_1')] }, true))
    .rejects.toMatchObject({ code: 'portrait-fallback-unconfirmed' })
  await client.submit('video', key, { prompt: 'p', refs: [ref('portrait:c_1')], confirm_portrait_fallback: true }, true).catch(() => undefined)
  expect(JSON.parse(seen[4]!.init.body as string)).toMatchObject({ refs: ['portrait:c_1'], confirm_portrait_fallback: true })
  const odd = await fixture(() => Response.json({ char_id: 'portrait-1', status: 'pending', checked_at: null }))
  await expect(odd.client.enrolPortrait(ref('ref-1'))).rejects.toMatchObject({ code: 'invalid-response' })
})

it('waits longer for a video that names a portrait, which 剧变 may enrol while the gateway answers', async () => {
  // The gateway answers after 300 ms unless the request's deadline aborts it first.
  const { client } = await fixture(async (_url, init) => await new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => { resolve(Response.json({ job_id: 'job-1', request_id: 'batch-1', state: 'queued' })) }, 300)
    init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) })
  }), true, { requestTimeoutMs: 100, portraitSubmitTimeoutMs: 5000 })
  await expect(client.submit('video', key, { prompt: 'p', refs: [ref('portrait:c_1')] }, true)).resolves.toMatchObject({ job_id: 'job-1' })
  await expect(client.submit('video', key, { prompt: 'p', first_frame: ref('portrait:c_1') }, true)).resolves.toMatchObject({ job_id: 'job-1' })
  await expect(client.submit('video', key, { prompt: 'p', refs: [ref('ref-1')] }, true)).rejects.toMatchObject({ code: 'uncertain' })
  await expect(client.submit('image', key, { prompt: 'p', refs: [ref('portrait:c_1')] }, true)).rejects.toMatchObject({ code: 'uncertain' })
})

it('preserves the HTTP status and gateway state when reading and updating a video project', async () => {
  const project = 'projects/pj_0123456789abcdef'
  const f = await fixture((_url, init) => init.method === 'PATCH'
    ? Response.json({ code: 'stale', current: { rev: 4 } }, { status: 409 })
    : Response.json({ id: 'pj_0123456789abcdef' }))
  expect(await f.client.videoProject('GET', project, undefined)).toEqual({ status: 200, body: { id: 'pj_0123456789abcdef' } })
  const details = { rev: 3, name: '新剧' }
  const signal = new AbortController().signal
  expect(await f.client.videoProject('PATCH', project, details, signal)).toEqual({
    status: 409, body: { code: 'stale', current: { rev: 4 } },
  })
  expect(f.seen.map(entry => entry.url)).toEqual(Array.from({ length: 2 }, () => 'https://muse.test/api/muse/video-projects/' + project))
  expect(new Headers(f.seen[1]?.init.headers).get('cookie')).toBe('__Host-muse=secret-session')
  expect(f.seen[1]?.init.body).toBe(JSON.stringify(details))
})

it.each([[303, 'sign-in-required'], [401, 'sign-in-required'], [200, 'invalid-response'], [502, 'unavailable']])
('maps a %s project reply without JSON to %s', async (status, code) => {
  const { client } = await fixture(() => new Response('temporary response', { status }))
  await expect(client.videoProject('GET', 'projects', undefined)).rejects.toMatchObject({ code })
})

it('refuses an invalid route or a lost login and reports transport failure and cancellation', async () => {
  const f = await fixture(() => { throw new Error('Fixture gateway offline') }, false)
  await expect(f.client.videoProject('GET', 'projects/unknown path', undefined)).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(f.client.videoProject('GET', 'projects', undefined)).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(f.seen).toEqual([])
  const stop = new AbortController()
  const reason = new Error('User cancelled the project read')
  const offline = await fixture(() => { throw new Error('Fixture connection ended') })
  await expect(offline.client.videoProject('GET', 'projects', undefined, stop.signal)).rejects.toMatchObject({ code: 'unavailable' })
  stop.abort(reason)
  await expect(offline.client.videoProject('GET', 'projects', undefined, stop.signal)).rejects.toBe(reason)
  const during = new AbortController()
  const interrupted = await fixture(() => {
    during.abort(reason)
    throw new Error('Fixture connection ended')
  })
  await expect(interrupted.client.videoProject('GET', 'projects', undefined, during.signal)).rejects.toBe(reason)
})

it('applies status defaults, sanitizes retry seconds and keeps complete quota details', async () => {
  for (const [status, code] of [[402, 'quota-exhausted'], [403, 'forbidden']] as const) {
    const f = await fixture(() => new Response('{}', { status }))
    await expect(f.client.quote('image', { prompt: 'brief' })).rejects.toMatchObject({ code })
  }
  const limited = await fixture(() => new Response('{}', { status: 429, headers: { 'retry-after': '86401' } }))
  await expect(limited.client.models()).rejects.toMatchObject({ code: 'rate-limited', retryAfter: undefined })
  const quota = await fixture(() => Response.json({ code: 'quota_exhausted', left_fen: 1, need_fen: 20 }, { status: 402 }))
  await expect(quota.client.quote('image', { prompt: 'brief' })).rejects.toMatchObject({
    code: 'quota-exhausted', quota: { left_fen: 1, need_fen: 20 },
  })
  const older = await fixture(() => new Response('older gateway', { status: 405 }))
  expect(await older.client.quota()).toBeUndefined()
  const offline = await fixture(() => { throw new Error('Fixture gateway offline') })
  await expect(offline.client.quota()).rejects.toMatchObject({ code: 'unavailable' })
})

it.each([true, false])('rejects a reply larger than the byte limit (declared length: %s)', async (declared) => {
  const f = await fixture(() => declared
    ? new Response('{}', { headers: { 'content-length': '65537' } })
    : new Response(' '.repeat(65_537)))
  await expect(f.client.models()).rejects.toMatchObject({ code: 'invalid-response' })
})

it.each([true, false])('preserves the right outcome when a gateway request hits its deadline (paid: %s)', async (paid) => {
  const { client } = await fixture((_url, init) => {
    init.signal?.throwIfAborted()
    throw new Error('The fixture requires the deadline')
  })
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort(new DOMException('Deadline', 'TimeoutError')))
  try {
    const result = paid ? client.submit('image', key, { prompt: 'brief' }, false) : client.quota()
    await expect(result).rejects.toMatchObject({ code: paid ? 'uncertain' : 'unavailable' })
  } finally { timeout.mockRestore() }
})

it('bounds estimate and signed-media requests and keeps original-image metadata', async () => {
  const original = ref('original')
  const f = await fixture(() => Response.json({ items: [
    { ref: original, ok: true, url: 'https://muse.tos.test/out/original.webp?sig=1', expires_at: 9, kind: 'image',
      mime: 'image/webp', bytes: 234, thumb: false },
  ] }))
  expect(await f.client.media([])).toEqual([])
  await expect(f.client.media(Array.from({ length: 121 }, () => original))).rejects.toMatchObject({ code: 'invalid-input' })
  const entry = { model: 'seedance-2.0', duration_sec: 5, shots: 1 }
  await expect(f.client.videoEstimate([])).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(f.client.videoEstimate(Array.from({ length: 201 }, () => entry))).rejects.toMatchObject({ code: 'invalid-input' })
  expect(f.seen).toEqual([])
  expect(await f.client.media([original], undefined, 'thumb')).toEqual([
    { ref: original, url: 'https://muse.tos.test/out/original.webp?sig=1', expires_at: 9, kind: 'image',
      mime: 'image/webp', bytes: 234, thumb: false },
  ])
})

it('uses the video size limit and maps a storage transport failure without echoing the signature', async () => {
  const f = await fixture((url) => {
    if (!url.startsWith('https://muse.test/')) throw new Error('Fixture storage offline')
    return Response.json({ ref: 'in-7', put_url: 'https://muse.tos.test/muse-gen/in/clip.mp4', headers: {}, expires_at: 1 })
  })
  const file = { kind: 'video' as const, mime: 'video/mp4', sha256: 'a'.repeat(64), body: new Blob(['x'.repeat(17)]) }
  const stop = new AbortController()
  await expect(f.client.upload(file, stop.signal)).rejects.toMatchObject({ code: 'upload-failed' })
  expect(f.seen.map(entry => entry.init.method)).toEqual(['POST', 'PUT'])
  await expect(f.client.upload({ ...file, body: new Blob(['x'.repeat(1025)]) })).rejects.toMatchObject({ code: 'file-too-large' })
  expect(f.seen).toHaveLength(2)
})

it('uses the default fetch for the gateway and storage and omits an unset job filter', async () => {
  const f = await fixture((url) => {
    if (url.endsWith('/upload')) {
      return Response.json({ ref: 'input-a', put_url: 'https://storage.test/input.webp', headers: {}, expires_at: 10 })
    }
    if (url === 'https://storage.test/input.webp') return new Response(null, { status: 200 })
    return Response.json({ items: [], next: null, window: { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' } })
  })
  const defaultFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(f.fetcher)
  try {
    const client = new MuseGenerationClient(f.options)
    const searchFilters: Record<string, string | undefined> = { q: undefined }
    expect((await client.list({ ...searchFilters, limit: 1 })).items).toEqual([])
    expect(await client.upload({ kind: 'image', mime: 'image/webp', sha256: 'b'.repeat(64), body: new Blob(['fixture']) })).toBe('input-a')
    expect(f.seen.map(entry => entry.url)).toEqual([
      'https://muse.test/api/muse/gen/jobs?limit=1', 'https://muse.test/api/muse/gen/upload', 'https://storage.test/input.webp',
    ])
  } finally { defaultFetch.mockRestore() }
})
