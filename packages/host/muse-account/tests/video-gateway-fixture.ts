/** A scripted generation gateway for video batch tests: two video models, an estimate of 100 fen per second, jobs that end as told. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { vi } from 'vitest'
import { MuseGenerationError, type MuseGenerationClient } from '../src/generation.ts'
import type { MuseGenerationJob, MuseGenerationJobId, MuseGenerationModels, MuseGenerationRef } from '../src/generation-types.ts'

const seconds = Array.from({ length: 12 }, (_, index) => index + 4)
export const MODELS: MuseGenerationModels = { image: { models: [] }, upscale: null, erase: null, video: { models: [
  { id: 'seedance-2.0', price: { unit: 'second', yuan_per_unit: 1, basis: '按秒' }, status: 'available', resolutions: ['480p', '720p'],
    ratios: ['9:16', '16:9'], durations: seconds },
  { id: 'seedance-2.5', price: { unit: 'second', yuan_per_unit: 1.2, basis: '按秒' }, status: 'available', durations: seconds },
] } }
export const PARAMS = { model: 'seedance-2.0', resolution: '720p', ratio: '9:16' } as const

/**
 * A gateway whose jobs change as `decide` says when read; a done job gets one output and an exact cost of 100 fen per second.
 * @param decide - The change of a running job by its request key and how often it was read.
 * @returns The mocked client, the jobs by ID, every accepted submission with the jobs in flight at that moment, and the video
 *   projects the batches' shots were placed on.
 */
export function videoGateway(decide: (key: string, reads: number) => Partial<MuseGenerationJob> | undefined = () => ({ state: 'done' })) {
  const workbench = videoProjects()
  const client = { videoEstimate: vi.fn<MuseGenerationClient['videoEstimate']>(), submit: vi.fn<MuseGenerationClient['submit']>(),
    videoReceipt: vi.fn<MuseGenerationClient['videoReceipt']>(), job: vi.fn<MuseGenerationClient['job']>(), models: vi.fn<MuseGenerationClient['models']>(), videoProject: workbench.call }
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
  client.videoReceipt.mockImplementation(async (key) => {
    const entry = [...jobs.values()].find(item => item.key === key)
    if (entry === undefined) throw new MuseGenerationError('not-found')
    return { job_id: entry.job.job_id, request_id: key, state: 'queued' }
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
      const error = change.error
      // The fixture's explicit settled charge stands for a synthetic supplier record, not just a gateway estimate.
      const diagnostic = error === undefined ? undefined : error.diagnostic ?? {
        code: 'VIDEO_PROVIDER_FAILED', stage: 'supplier_status' as const, admission: 'accepted' as const,
        evidence: 'supplier_status' as const, http_status: null, provider_code: null, parameter: null,
        retryable: null, retry_after_seconds: null, supplier_usage_tokens: null,
        supplier_charge: change.cost?.state === 'exact' ? 'recorded' as const : 'unknown' as const,
      }
      entry.job = { ...entry.job, ...(change.state === 'done' ? made : {}), ...change,
        ...(error === undefined ? {} : { error: { ...error, diagnostic } }) }
    }
    return entry.job
  })
  return { client, jobs, submitted, projects: workbench.projects }
}

/** One fake video project: its name, and its episodes by number with their shots in order. */
export interface FakeVideoProject {
  readonly name: string
  readonly episodes: Map<number, { readonly id: string; readonly shots: string[] }>
}

/**
 * The gateway's video projects as workbench placing uses them: a project by name (making one that exists answers 409 with its
 * ID), episodes by number, shots appended in order, and 404 for anything deleted.
 * @returns The mocked call and the projects by ID.
 */
export function videoProjects() {
  let made = 0
  const next = (prefix: string) => `${prefix}_${(made += 1).toString(16).padStart(16, '0')}`
  const projects = new Map<string, FakeVideoProject>()
  const episodeOf = (id: unknown) =>
    [...projects.values()].flatMap(project => [...project.episodes.values()]).find(episode => episode.id === id)
  const missing = { status: 404, body: { code: 'not_found', reason: '没有这个项目' } }
  const call = vi.fn<MuseGenerationClient['videoProject']>(async (method, path, body) => {
    const fields = { ...body } as Record<string, unknown>
    const [kind, id] = path.split('/')
    if (method === 'POST' && path === 'projects') {
      const taken = [...projects].find(([, project]) => project.name === fields['name'])
      if (taken !== undefined) return { status: 409, body: { code: 'name_taken', reason: '你已经有一个同名项目', id: taken[0] } }
      const project = next('pj')
      projects.set(project, { name: String(fields['name']), episodes: new Map() })
      return { status: 201, body: { id: project, name: fields['name'] } }
    }
    if (method === 'GET' && kind === 'projects') {
      const project = projects.get(String(id))
      return project === undefined ? missing
        : { status: 200, body: { id, episodes: [...project.episodes].map(([number, episode]) => ({ id: episode.id, number })) } }
    }
    if (method === 'POST' && path === 'episodes') {
      const project = projects.get(String(fields['project_id'])), number = Number(fields['number'])
      if (project === undefined) return missing
      if (project.episodes.has(number)) return { status: 409, body: { code: 'episode_taken', reason: `第 ${number} 集已经有了` } }
      const episode = { id: next('ep'), shots: [] }
      project.episodes.set(number, episode)
      return { status: 201, body: { id: episode.id, number } }
    }
    if (method === 'GET' && kind === 'episodes') {
      const episode = episodeOf(id)
      return episode === undefined ? missing : { status: 200, body: { id, shots: episode.shots.map(shot => ({ id: shot })) } }
    }
    if (method === 'POST' && path === 'shots') {
      const episode = episodeOf(fields['episode_id'])
      if (episode === undefined) return missing
      const shot = next('sh')
      episode.shots.push(shot)
      return { status: 201, body: { id: shot } }
    }
    throw new Error(`no fake for ${method} ${path}`)
  })
  return { call, projects }
}
