/** The service a receipt asks for, what a transcription costs, and the estimate before anything is uploaded. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { MuseAsrError, type MuseAsrCost, type MuseAsrJob, type MuseAsrServiceListing, type MuseAsrServiceVersion } from '@deepseek-ai/dsh-muse-account'
import {
  estimateTranscriptionFen, finishAudioTranscription, quoteAudioTranscriptions, refreshAudioTranscriptions, startAudioTranscription,
  startAudioTranscriptionBatch, type AudioAccount, type AudioMediaOperations,
} from '../src/runner.ts'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
const config = { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', commandTimeoutMs: 1000, maxDurationSeconds: 18_000, maxAudioBytes: 1024 }
const listing: MuseAsrServiceListing = { services: [{ service_version: 'flash', yuan_per_hour: 4.5 }, { service_version: 'standard-v1', yuan_per_hour: null },
  { service_version: 'standard-v2', yuan_per_hour: 0.8 }], default: 'flash', routes: { subtitles: 'flash', screenplay: 'standard-v2' } }
const RATES: Readonly<Record<MuseAsrServiceVersion, number>> = { flash: 4.5, 'standard-v1': 2.3, 'standard-v2': 0.8 }
const cost = (state: MuseAsrCost['state'], fen = 1, rate = 0.8): MuseAsrCost => ({ yuan_per_hour: rate, fen, yuan: (fen / 100).toFixed(2), state })

/** A gateway that answers each upload with the service it was asked for and the cost a test sets. */
async function setup(duration = 5) {
  const project = await mkdtemp(join(tmpdir(), 'muse-audio-billing-'))
  directories.push(project)
  const input = join(project, 'clip.mp4')
  await writeFile(input, 'video fixture')
  const uploads: { id: string; purpose?: string | undefined; service?: MuseAsrServiceVersion | undefined }[] = []
  const jobs = new Map<string, MuseAsrJob>()
  const refuse: { upload?: MuseAsrError; status?: MuseAsrError } = {}
  const answers: { cost: (id: string, service: MuseAsrServiceVersion) => MuseAsrCost | undefined } = { cost: (_id, service) => cost('quoted', 1, RATES[service]) }
  const account: AudioAccount = {
    status: async () => ({ state: 'signed-in', username: 'alice', verified: false }),
    submitAudio: async (_file, id, _sha, _language, purpose, _signal, service) => {
      if (refuse.upload !== undefined) throw refuse.upload
      uploads.push({ id, purpose, service })
      const used = service ?? (purpose === 'screenplay' ? 'standard-v2' : 'flash')
      const price = answers.cost(id, used)
      const job: MuseAsrJob = { id, status: 'processing', service_version: used, ...price === undefined ? {} : { cost: price } }
      jobs.set(id, job)
      return job
    },
    audioStatus: async (id) => {
      if (refuse.status !== undefined) throw refuse.status
      const job = jobs.get(id)
      if (job === undefined) throw new MuseAsrError('job-not-found')
      return job
    },
    audioServices: async () => listing,
  }
  const media: AudioMediaOperations = { probe: async () => duration, encode: async (_source, target) => { await writeFile(target, 'audio') } }
  const settle = (id: string, next: Partial<MuseAsrJob>) => { jobs.set(id, { ...jobs.get(id)!, ...next }) }
  return { project, input, account, media, uploads, jobs, refuse, answers, settle }
}

/** The receipt fields these tests read back. */
interface StoredReceipt { service?: string; cost?: MuseAsrCost; parts?: { cost?: MuseAsrCost }[] }
const receiptOf = async (file: string): Promise<StoredReceipt> => JSON.parse(await readFile(file, 'utf8')) as StoredReceipt

it('asks for the chosen service on every upload of a receipt, a split one and a resumed one too, and keeps it in the receipt', async () => {
  const f = await setup()
  const single = await startAudioTranscription(f.project, f.input, 'zh', f.account, config, f.media, 'screenplay', undefined, undefined, undefined, 'standard-v1')
  expect(f.uploads).toEqual([{ id: single.job_id, purpose: 'screenplay', service: 'standard-v1' }])
  expect(single).toMatchObject({ status: 'processing', service_version: 'standard-v1' })
  expect((await receiptOf(single.receipt)).service).toBe('standard-v1')
  const split = await setup(25)
  const parts = await startAudioTranscription(split.project, split.input, 'zh', split.account, { ...config, chunkSeconds: 10 }, split.media, undefined, undefined, undefined, undefined, 'flash')
  expect(split.uploads.map(upload => upload.service)).toEqual(['flash', 'flash', 'flash'])
  expect((await receiptOf(parts.receipt)).service).toBe('flash')
  // An upload that never got an answer is sent again by `status` with the service the receipt kept.
  const lost = await setup()
  lost.refuse.upload = new MuseAsrError('server-unavailable')
  const unsure = await startAudioTranscription(lost.project, lost.input, 'zh', lost.account, config, lost.media, 'subtitles', undefined, undefined, undefined, 'standard-v2')
  expect(unsure).toMatchObject({ status: 'uncertain', error_code: 'server-unavailable' })
  delete lost.refuse.upload
  expect(lost.uploads).toEqual([])
  const resumed = await finishAudioTranscription(lost.project, unsure.receipt, lost.account)
  expect(lost.uploads).toEqual([{ id: unsure.job_id, purpose: 'subtitles', service: 'standard-v2' }])
  expect(resumed.service_version).toBe('standard-v2')
  // A start that names no service leaves the choice to the purpose and records none.
  const plain = await setup()
  const unnamed = await startAudioTranscription(plain.project, plain.input, 'zh', plain.account, config, plain.media, 'screenplay')
  expect(plain.uploads[0]?.service).toBeUndefined()
  expect(await receiptOf(unnamed.receipt)).not.toHaveProperty('service')
})

it('does not reuse a receipt that ran on another service, and does reuse one on the same service or on none named', async () => {
  const f = await setup()
  const first = await startAudioTranscriptionBatch(f.project, [f.input], 'zh', f.account, config, f.media, undefined, undefined, undefined, undefined, 'flash')
  const second = await startAudioTranscriptionBatch(f.project, [f.input], 'zh', f.account, config, f.media, undefined, undefined, undefined, undefined, 'flash')
  expect(f.uploads).toHaveLength(1)
  expect(second.items[0]).toMatchObject({ job_id: (first.items[0] as { job_id: string }).job_id, remote_status_unknown: true })
  const other = await startAudioTranscriptionBatch(f.project, [f.input], 'zh', f.account, config, f.media, undefined, undefined, undefined, undefined, 'standard-v2')
  expect(f.uploads.map(upload => upload.service)).toEqual(['flash', 'standard-v2'])
  expect(other.items[0]).toMatchObject({ service_version: 'standard-v2' })
  expect((other.items[0] as { receipt: string }).receipt).toMatch(/clip-v2\.json$/)
  // A finished receipt of another service is not a transcription of the service asked for either.
  for (const upload of f.uploads) f.settle(upload.id, { status: 'silent' })
  await finishAudioTranscription(f.project, (first.items[0] as { receipt: string }).receipt, f.account)
  await finishAudioTranscription(f.project, (other.items[0] as { receipt: string }).receipt, f.account)
  const again = await startAudioTranscriptionBatch(f.project, [f.input], 'zh', f.account, config, f.media, undefined, undefined, undefined, undefined, 'flash')
  expect(f.uploads).toHaveLength(2)
  expect(again.items[0]).toMatchObject({ remote_status_unknown: true, service_version: 'flash' })
  const none = await startAudioTranscriptionBatch(f.project, [f.input], 'zh', f.account, config, f.media)
  expect(f.uploads).toHaveLength(2)
  expect(none.items[0]).toMatchObject({ remote_status_unknown: true })
  const v1 = await startAudioTranscriptionBatch(f.project, [f.input], 'zh', f.account, config, f.media, undefined, undefined, undefined, undefined, 'standard-v1')
  expect(f.uploads.map(upload => upload.service)).toEqual(['flash', 'standard-v2', 'standard-v1'])
  expect(v1.items[0]).toMatchObject({ service_version: 'standard-v1' })
})

it('reports what a receipt costs: the quote at start, the charge when it ends, from the receipt when nothing is queried', async () => {
  const f = await setup()
  const started = await startAudioTranscription(f.project, f.input, 'zh', f.account, config, f.media, 'screenplay')
  expect(started.cost).toEqual({ fen: 1, yuan: '0.01', state: 'quoted', yuan_per_hour: 0.8 })
  expect((await receiptOf(started.receipt)).cost).toEqual(cost('quoted'))
  const stored = await startAudioTranscription(f.project, f.input, 'zh', f.account, config, f.media, 'screenplay')
  expect(stored).toMatchObject({ remote_status_unknown: true, cost: { state: 'quoted' } })
  f.settle(started.job_id, { status: 'complete', segments: [{ start: 0, end: 1, text: 'hi' }], cost: cost('charged', 2) })
  const done = await finishAudioTranscription(f.project, started.receipt, f.account)
  expect(done).toMatchObject({ status: 'complete', cost: { fen: 2, yuan: '0.02', state: 'charged', yuan_per_hour: 0.8 } })
  f.refuse.status = new MuseAsrError('server-unavailable')
  const kept = await finishAudioTranscription(f.project, started.receipt, f.account)
  expect(kept).toMatchObject({ status: 'complete', cost: { fen: 2, state: 'charged' } })
  delete f.refuse.status
  const refreshed = await refreshAudioTranscriptions(f.project, [started.receipt], f.account, config)
  expect(refreshed.items[0]).toMatchObject({ status: 'complete', cost: { fen: 2, state: 'charged' } })
})

it('keeps who submitted a job and when in the receipt, and reports them without querying again', async () => {
  const f = await setup()
  const started = await startAudioTranscription(f.project, f.input, 'zh', f.account, config, f.media, 'screenplay')
  expect(started).not.toHaveProperty('submitted_at')
  const timeline = { submitted_at: '2027-02-01T10:00:00.000Z', finished_at: '2027-02-01T10:01:30.000Z',
    submitted_by: { account_id: 'account-1' } }
  f.settle(started.job_id, { status: 'complete', segments: [{ start: 0, end: 1, text: 'hi' }], ...timeline })
  expect(await finishAudioTranscription(f.project, started.receipt, f.account)).toMatchObject(timeline)
  expect(await receiptOf(started.receipt)).toMatchObject(timeline)
  f.refuse.status = new MuseAsrError('server-unavailable')
  expect(await finishAudioTranscription(f.project, started.receipt, f.account)).toMatchObject(timeline)
})

it('adds the costs of a split receipt and says so when only some parts were charged', async () => {
  const f = await setup(25)
  f.answers.cost = (_id, service) => cost('quoted', 3, RATES[service])
  const started = await startAudioTranscription(f.project, f.input, 'zh', f.account, { ...config, chunkSeconds: 10 }, f.media, 'screenplay')
  expect(started.cost).toEqual({ fen: 9, yuan: '0.09', state: 'quoted', yuan_per_hour: 0.8 })
  const [one, two, three] = f.uploads.map(upload => upload.id)
  f.settle(one!, { status: 'complete', segments: [{ start: 0, end: 1, text: 'a' }], cost: cost('charged', 3) })
  f.settle(two!, { status: 'failed', cost: cost('not_charged', 0) })
  f.settle(three!, { status: 'complete', segments: [{ start: 0, end: 1, text: 'c' }], cost: cost('charged', 2) })
  const read = () => finishAudioTranscription(f.project, started.receipt, f.account, undefined, false)
  const mixed = await read()
  expect(mixed).toMatchObject({ status: 'failed', cost: { fen: 5, yuan: '0.05', state: 'partly_charged', yuan_per_hour: 0.8 } })
  expect((await receiptOf(started.receipt)).parts?.map(part => part.cost?.fen)).toEqual([3, 0, 2])
  f.settle(two!, { status: 'failed', cost: cost('not_charged', 0, 4.5) })
  expect((await read()).cost).not.toHaveProperty('yuan_per_hour')
  for (const [id, state] of [[one!, 'not_charged'], [two!, 'not_charged'], [three!, 'not_charged']] as const) f.settle(id, { status: 'failed', cost: cost(state, 0) })
  expect((await read()).cost).toEqual({ fen: 0, yuan: '0.00', state: 'not_charged', yuan_per_hour: 0.8 })
  f.refuse.status = new MuseAsrError('server-unavailable')
  expect(await read()).toMatchObject({ error_code: 'server-unavailable', cost: { state: 'not_charged' } })
})

it('reports no cost when the gateway reports none for a job, and refuses a stored cost that is not complete', async () => {
  const f = await setup(25)
  // Only the first part's answer carries a cost, so there is no total.
  f.answers.cost = () => f.uploads.length === 1 ? cost('quoted') : undefined
  const started = await startAudioTranscription(f.project, f.input, 'zh', f.account, { ...config, chunkSeconds: 10 }, f.media)
  expect(started).not.toHaveProperty('cost')
  const plain = await setup()
  plain.answers.cost = () => undefined
  const none = await startAudioTranscription(plain.project, plain.input, 'zh', plain.account, config, plain.media)
  expect(none).not.toHaveProperty('cost')
  const priced = await setup()
  const receipt = await startAudioTranscription(priced.project, priced.input, 'zh', priced.account, config, priced.media)
  const file = await receiptOf(receipt.receipt)
  for (const bad of [{ ...file, cost: { ...file.cost, state: 'refunded' } }, { ...file, service: 'standard-v9' }]) {
    await writeFile(receipt.receipt, JSON.stringify(bad))
    await expect(finishAudioTranscription(priced.project, receipt.receipt, priced.account)).rejects.toThrow()
  }
})

it('estimates what each service charges for the media before anything is uploaded', async () => {
  const f = await setup()
  const probe = async () => 1500
  expect(estimateTranscriptionFen(1500, 600, 4.5)).toBe(188)
  expect(estimateTranscriptionFen(1500, 600, 0.8)).toBe(35)
  expect(estimateTranscriptionFen(5, 600, 0.8)).toBe(1)
  const quote = await quoteAudioTranscriptions(f.project, [f.input], f.account, { ...config, chunkSeconds: 600 }, undefined, { probe })
  expect(quote).toEqual({ ...listing, items: [{ input: f.input, audio_seconds: 1500, segment_count: 3,
    by_service: [{ service_version: 'flash', fen: 188, yuan: '1.88' }, { service_version: 'standard-v2', fen: 35, yuan: '0.35' }] }] })
  expect(f.uploads).toEqual([])
  expect(await quoteAudioTranscriptions(f.project, [], f.account, config)).toEqual(listing)
  await expect(quoteAudioTranscriptions(f.project, ['missing.mp4'], f.account, config, undefined, { probe })).rejects.toThrow('Transcription input is not a file')
  await expect(quoteAudioTranscriptions(f.project, [f.input], f.account, { ...config, maxDurationSeconds: 100 }, undefined, { probe })).rejects.toThrow('exceeds the cloud transcription limit')
  await expect(quoteAudioTranscriptions(f.project, [f.input], f.account, config, undefined, { probe: async () => Number.NaN })).rejects.toThrow('exceeds the cloud transcription limit')
  const old: AudioAccount = { ...f.account, audioServices: async () => { throw new MuseAsrError('server-not-configured') } }
  await expect(quoteAudioTranscriptions(f.project, [f.input], old, config, undefined, { probe })).rejects.toMatchObject({ code: 'server-not-configured' })
})
