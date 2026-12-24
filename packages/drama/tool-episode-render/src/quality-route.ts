import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { ShotScriptVoiceParser } from '@deepseek-ai/dsh-tool-shot-script'
import { z } from 'zod'
import { fileSha256 } from './cache.ts'
import type { BuiltCues } from './cues.ts'
import { createFileCaptureChannel, createMediaToolkit } from './ffmpeg.ts'
import { episodePaths, shotFileName } from './paths.ts'
import type { PreparedEpisode } from './prepare.ts'
import { assertRenderResumeDirectory } from './render-resume.ts'
import type { SpeechCoverageReport } from './speech-coverage.ts'
import type { DramaRenderReport, RenderSettings, ShotSource } from './types.ts'
import { decodeAt, decodeProbePoints } from './verify.ts'

const positive = z.number().int().positive().int()
const plan = z.object({
  operation: z.literal('muse_production'), episode: z.string(), script_id: positive,
  source_path: z.string().min(1), source_sha256: z.string(),
  video_tasks: z.array(z.object({
    index: positive, shots: z.array(positive).min(1),
    material_bindings: z.array(z.object({ materialType: z.string(), materialAssetId: positive.optional(), assetId: positive.optional() })),
  })),
})
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

async function local(root: string, path: string, limit = 4 * 1024 * 1024) {
  const file = resolve(root, path)
  const suffix = relative(root, file)
  if (!suffix || suffix.startsWith('..') || suffix.includes(':') || !file.startsWith(root + sep)) throw Error('Invalid local source')
  let directory = root
  for (const component of suffix.split(sep).slice(0, -1)) {
    directory = join(directory, component)
    if (!(await lstat(directory)).isDirectory()) throw Error('Invalid source directory')
  }
  const info = await lstat(file)
  if (!info.isFile() || info.size > limit) throw Error('Invalid source size')
  return file
}

async function metadata(root: string, path: string) {
  return readFile(await local(root, path))
}

type Row = PreparedEpisode['selectedSources'][number]
type Result = 'checked' | 'no_frame' | 'unknown'
interface Job {
  key: string
  root: string
  file: string
  cache: string
  sha256: string
  duration: number
  shot: number
  priority: boolean
  sample: boolean
  status?: Result
}

async function speakers(root: string, episode: string, script: number, rows: readonly Row[], parse?: ShotScriptVoiceParser) {
  const risk = new Set<number>()
  if (!parse || !rows.some(row => row.package !== undefined)) return
  const bytes = await metadata(root, join('episode_packages', episode, 'package.json'))
  const manifest = plan.parse(JSON.parse(bytes.toString('utf8')))
  const hash = digest(bytes)
  if (manifest.episode !== episode || manifest.script_id !== script || manifest.video_tasks.length !== rows.length
    || !rows.every((row, index) => row.package === index + 1 && manifest.video_tasks[index]?.index === row.package
      && 'package_sha256' in row && row.package_sha256 === hash)) return
  const source = await metadata(root, manifest.source_path)
  if (digest(source) !== manifest.source_sha256) return
  const parsed = parse(source.toString('utf8'))
  const order = manifest.video_tasks.flatMap(task => task.shots)
  if (parsed.issues.some(issue => issue.severity === 'failure') || order.length !== parsed.shots.length
    || !parsed.shots.every((shot, index) => shot.shot === order[index]) || new Set(order).size !== order.length) return
  const shots = new Map(parsed.shots.map(shot => [shot.shot, shot]))
  const voices = new Map<string, string>()
  let previous: string | undefined
  for (const task of manifest.video_tasks) {
    const names = task.shots.flatMap((id) => {
      const shot = shots.get(id)
      return shot && shot.voiceType !== 'action' && shot.text.trim() && shot.speaker.trim() ? [shot.speaker.trim()] : []
    })
    const refs = task.material_bindings.filter(item => item.materialType === 'audio')
      .flatMap(item => item.assetId ?? item.materialAssetId ?? []).sort()
    const version = JSON.stringify(refs)
    const solo = new Set(names).size === 1
    for (const name of names) {
      if (previous !== name || voices.get(name) !== version) risk.add(task.index)
      if (solo) voices.set(name, version)
      previous = name
    }
  }
  return risk
}

function speechRisks(report: DramaRenderReport, coverage: SpeechCoverageReport, rows: readonly Row[]) {
  const risks = new Set<number>()
  const words = new Map(coverage.words.map(word => [word.id, word.shot]))
  for (const item of coverage.findings) {
    const clips = report.clips.filter(clip => clip.start_us < item.end_seconds * 1e6
      && clip.start_us + clip.duration_us > item.start_seconds * 1e6)
    const [clip, other] = clips
    if (!clip || other || item.word_ids.some(id => words.get(id) !== clip.shot)) continue
    const row = rows[clip.shot - 1]
    const audio = coverage.sources.find(source => source.shot === clip.shot && source.clip_index === clip.shot)
    if (row && audio?.transcript_sha256 && row.audio === row.video && audio.path === row.audio
      && row.sha256 === audio.sha256) risks.add(clip.shot)
  }
  return risks
}

async function inspect(job: Job, settings: RenderSettings, signal: AbortSignal): Promise<Result> {
  const current = async () => await fileSha256(await local(job.root, job.file, Number.MAX_SAFE_INTEGER), signal) === job.sha256
  const directory = job.cache
  await assertRenderResumeDirectory(job.root, directory)
  await mkdir(directory, { recursive: true })
  const target = join(directory, 'source-check-' + job.key + '.json')
  return withFileLock(target, async () => {
    if (!await current()) return 'unknown'
    const cached = await metadata(job.root, target).catch(() => undefined)
    if (cached) {
      const record = z.object({ key: z.literal(job.key), frames: z.array(z.number().int().nonnegative()).length(3) })
        .safeParse(JSON.parse(cached.toString('utf8')))
      if (record.success) return record.data.frames.includes(0) ? 'no_frame' : 'checked'
    }
    const channel = settings.channel ?? createFileCaptureChannel(signal)
    const toolkit = createMediaToolkit({ ...settings, channel: {
      async run(command, args) {
        const result = await channel.run(command, ['-nostdin', '-protocol_whitelist', 'file', '-threads', '1', ...args])
        if (result.code !== 0) throw Error('Source decode unavailable')
        return result
      },
    } })
    const frames: number[] = []
    for (const point of decodeProbePoints(job.duration)) {
      signal.throwIfAborted()
      frames.push((await decodeAt(toolkit, job.file, point)).frames)
    }
    if (!await current()) return 'unknown'
    await assertRenderResumeDirectory(job.root, directory)
    await writeFileAtomic(target, JSON.stringify({ key: job.key, frames }), { mode: 0o600 })
    return frames.includes(0) ? 'no_frame' : 'checked'
  }, { signal })
}

function deleteOldest(entries: Map<string, unknown>) {
  for (const key of entries.keys()) {
    entries.delete(key)
    break
  }
}

function requiredEntry<Entry>(entries: readonly Entry[], index: number): Entry {
  const value = entries[index]
  if (value === undefined) throw new TypeError('Missing source check entry at index ' + String(index))
  return value
}

function observationKey(script: number, source: ShotSource, durationUs: number, audioHash: string) {
  return digest(JSON.stringify([script, source.shot, source.package, source.video, source.audio, durationUs, audioHash]))
}
/**
 * Collect source QA observations for an episode without recording unevaluated shots as inspected.
 * @param ctx - Host services used to register the observation lifecycle.
 * @param settings - Render settings for the selected episode.
 * @param percent - Technical sampling percentage.
 * @returns A report collector that returns the observed sampling counts, or undefined when no report is available.
 */
export function sourceChecks(ctx: Context, settings: RenderSettings, percent: number): (
  report: DramaRenderReport, prepared?: PreparedEpisode, coverage?: SpeechCoverageReport, subtitles?: BuiltCues,
) => Promise<{
  technical: number
  priority: number
  speaker_map: boolean
  speaker_shots: number[]
  signal_shots: number[]
  selected: number
  sampled: number
  inspected: number
  pending: number
  unchecked: number
  findings: number[]
} | undefined> {
  const owner = new AbortController()
  const queued = new Map<string, Job>()
  const observations = new Map<string, Set<string>>()
  const batches = new Map<string, { script: number; rows: readonly Row[]; jobs: Job[]; speakers?: Set<number>; signals: Set<number> }>()
  let running: Promise<void> | undefined

  async function drain() {
    while (!owner.signal.aborted) {
      const job = [...queued.values()].find(item => item.priority) ?? queued.values().next().value
      if (!job) return
      const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(30_000)])
      job.status = await inspect(job, settings, signal).catch(() => 'unknown' as const)
      queued.delete(job.key)
    }
  }
  function start() {
    if (running || !queued.size || owner.signal.aborted) return
    running = drain().finally(() => {
      running = undefined
      start()
    })
  }

  ctx.effect(() => async () => {
    owner.abort()
    queued.clear()
    await running
    batches.clear()
    observations.clear()
  })

  return async (report: DramaRenderReport, prepared?: PreparedEpisode, coverage?: SpeechCoverageReport, subtitles?: BuiltCues) => {
    const episode = report.episode
    const root = await realpath(report.project)
    const paths = episodePaths(root, episode)
    let batch = batches.get(paths.sources)
    const project = await metadata(root, 'project_config.json')
    const script = z.object({ jubian_script_id: positive }).parse(JSON.parse(project.toString('utf8'))).jubian_script_id
    if (subtitles) {
      const keys = new Set<string>()
      for (const { source, video, audio, durationUs } of subtitles.shots) {
        const actual = subtitles.observedAudio.get(source.shot)
        if (actual) keys.add(observationKey(script, { ...source, video, audio }, durationUs, actual))
      }
      observations.delete(paths.sources)
      if (observations.size >= 64) deleteOldest(observations)
      if (keys.size) observations.set(paths.sources, keys)
    }
    if (prepared) {
      const rows = prepared.selectedSources
      const urgent = await speakers(root, episode, script, rows, ctx.get('shotScriptVoice')).catch(() => undefined)
      const jobs = rows.map((row, index): Job => {
        const id = JSON.stringify([script, episode, row.shot])
        const duration = requiredEntry(prepared.shots, index).durationUs / 1e6
        const key = digest(JSON.stringify(['decode-v1', root, id, row.sha256, duration]))
        const previous = queued.get(key) ?? batch?.jobs[index]
        const job = previous?.key === key ? previous : { key, sha256: row.sha256, root, duration, shot: row.shot,
          file: join(paths.videoDir, shotFileName(row.shot)), cache: paths.cacheDir, priority: false,
          sample: parseInt(digest(id).slice(0, 8), 16) % 100 < percent }
        return job
      })
      for (const old of batch?.jobs ?? []) {
        if (jobs[old.shot - 1]?.key !== old.key) queued.delete(old.key)
      }
      batch = { script, rows, jobs, ...(urgent && { speakers: urgent }), signals: new Set() }
      if (batches.size >= 64 && !batches.has(paths.sources)) deleteOldest(batches)
      batches.set(paths.sources, batch)
    }
    if (!batch || batch.script !== script || owner.signal.aborted) return
    const { jobs, rows } = batch
    if (!prepared) {
      const document = JSON.parse((await metadata(root, paths.sources)).toString('utf8')) as { shots?: unknown }
      if (JSON.stringify(document.shots) !== JSON.stringify(rows) || report.clips.length !== jobs.length
        || !report.clips.every((clip, index) => {
          const job = requiredEntry(jobs, index)
          return clip.shot === job.shot && clip.duration_us === Math.round(job.duration * 1e6)
            && (clip.source === job.file || clip.source === rows[index]?.video)
            && (!clip.source_sha256 || clip.source_sha256 === job.sha256)
        })) return
    }
    if (coverage) for (const shot of speechRisks(report, coverage, rows)) batch.signals.add(shot)
    const signals = new Set(batch.signals)
    const keys = observations.get(paths.sources)
    for (const job of jobs) {
      const row = requiredEntry(rows, job.shot - 1)
      const audioHash = row.video === row.audio ? row.sha256 : 'audio_sha256' in row ? row.audio_sha256 : undefined
      if (keys && typeof audioHash === 'string' && keys.has(observationKey(script, row, Math.round(job.duration * 1e6), audioHash))) {
        signals.add(job.shot)
      }
      job.priority = signals.has(job.shot) || !!batch.speakers?.has(job.shot)
      if ((job.priority || job.sample) && job.status === undefined && queued.size < 1024) queued.set(job.key, job)
    }
    start()
    const inspected = jobs.filter(job => job.status === 'checked' || job.status === 'no_frame')
    return {
      technical: jobs.length, priority: jobs.filter(job => job.priority).length,
      speaker_map: batch.speakers !== undefined, speaker_shots: Array.from(batch.speakers ?? []), signal_shots: [...signals],
      selected: jobs.filter(job => job.sample && !job.priority).length,
      sampled: inspected.filter(job => job.sample && !job.priority).length, inspected: inspected.length,
      pending: jobs.filter(job => queued.has(job.key)).length, unchecked: jobs.length - inspected.length,
      findings: inspected.filter(job => job.status === 'no_frame').map(job => job.shot),
    }
  }
}
