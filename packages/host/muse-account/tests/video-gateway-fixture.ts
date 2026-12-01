/** A scripted generation gateway for video batch tests: two video models, an estimate of 100 fen per second, jobs that end as told. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { vi } from 'vitest'
import { MuseGenerationError, type MuseGenerationClient } from '../src/generation.ts'
import type { MuseGenerationJob, MuseGenerationJobId, MuseGenerationModels, MuseGenerationRef } from '../src/generation-types.ts'

export const MODELS: MuseGenerationModels = { image: { models: [] }, upscale: null, erase: null, video: { models: [
  { id: 'seedance-2.0', price: { unit: 'second', yuan_per_unit: 1, basis: '按秒' }, status: 'available', resolutions: ['480p', '720p'],
    ratios: ['9:16', '16:9'], durations: [4, 15], audio: true },
  { id: 'seedance-2.5', price: { unit: 'second', yuan_per_unit: 1.2, basis: '按秒' }, status: 'available' },
] } }
export const PARAMS = { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', audio: true } as const

/**
 * A gateway whose jobs change as `decide` says when read; a done job gets one output and an exact cost of 100 fen per second.
 * @param decide - The change of a running job by its request key and how often it was read.
 * @returns The mocked client, the jobs by ID and every accepted submission with the jobs in flight at that moment.
 */
export function videoGateway(decide: (key: string, reads: number) => Partial<MuseGenerationJob> | undefined = () => ({ state: 'done' })) {
  const client = { videoEstimate: vi.fn<MuseGenerationClient['videoEstimate']>(), submit: vi.fn<MuseGenerationClient['submit']>(),
    job: vi.fn<MuseGenerationClient['job']>(), models: vi.fn<MuseGenerationClient['models']>() }
  const jobs = new Map<string, { key: string; reads: number; job: MuseGenerationJob }>()
  const submitted: Array<{ key: string; body: object; inFlight: number }> = []
  client.models.mockResolvedValue(MODELS)
  client.videoEstimate.mockImplementation(async (items) => {
    const priced = items.map(item => ({ fen: item.duration_sec * 100 * item.shots, basis: '按秒' }))
    return { fen: priced.reduce((sum, item) => sum + item.fen, 0), basis: '按秒', items: priced }
  })
  client.submit.mockImplementation(async (_kind, key, body) => {
    const id = brandString<MuseGenerationJobId>(`job-${key}`)
    jobs.set(id, { key, reads: 0, job: { job_id: id, kind: 'video', state: 'running', outputs: [] } })
    submitted.push({ key, body, inFlight: [...jobs.values()].filter(entry => entry.job.state === 'running').length })
    return { job_id: id, request_id: key, state: 'queued' }
  })
  client.job.mockImplementation(async (id) => {
    const entry = jobs.get(id)
    if (entry === undefined) throw new MuseGenerationError('not-found')
    entry.reads += 1
    const change = entry.job.state === 'running' ? decide(entry.key, entry.reads) : undefined
    if (change !== undefined) {
      const duration = (submitted.find(item => item.key === entry.key)?.body as { duration_sec: number }).duration_sec
      const made = { outputs: [{ ref: brandString<MuseGenerationRef>(`out-${entry.key}`), type: 'video' as const, sec: duration }],
        cost: { fen: duration * 100, state: 'exact' as const } }
      entry.job = { ...entry.job, ...(change.state === 'done' ? made : {}), ...change }
    }
    return entry.job
  })
  return { client, jobs, submitted }
}
