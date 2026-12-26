/**
 * Per-shot transcripts keyed by audio digest, produced through packed cloud transcription.
 *
 * A local build never calls the account. Receipt lookup always uses inspect without upload recovery, even during
 * a request for new recognition. Only a new pack with a fresh, priced Host approval may start once.
 */
import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { AudioAccount, AudioMediaOperations, AudioRunnerConfig, AudioRunResult }
  from '@deepseek-ai/dsh-tool-audio-transcribe/runner'
import { extractSpeechPcm, finishAudioTranscription, probeMediaDuration, readPublishedSegments, SPEECH_SAMPLE_RATE,
  speechWavHeader, startAudioTranscriptionBatch } from '@deepseek-ai/dsh-tool-audio-transcribe/runner'
import { authorizePacks, type UploadApproval } from './approval.ts'
import { planPacks, splitPack, type PackMember } from './asr-pack.ts'
import type { BlockReason, ShotTranscript, TranscriptionMode } from './types.ts'

/** Lifecycle of one pack manifest. */
type PackStatus = 'staged' | 'pending' | 'complete' | 'silent' | 'failed' | 'uncertain'

/** `transcript/packs/<sha>.json`. */
interface PackManifest {
  readonly version: 1
  readonly sha256: string
  readonly rate: number
  readonly gap_samples: number
  readonly members: readonly PackMember[]
  readonly wav: string
  readonly receipt?: string
  readonly status: PackStatus
}

/** Settings and services of one transcription pass. */
export interface AsrDeps {
  readonly root: string
  readonly account: AudioAccount
  readonly runner: AudioRunnerConfig
  /** Absent for calls without a live human question channel. */
  readonly approval?: UploadApproval | undefined
  readonly pollIntervalMs: number
  readonly packSeconds: number
  readonly gapSeconds: number
  readonly maxBatchInputs: number
  /** Deterministic media replacements in tests; production uses FFmpeg. */
  readonly media?: {
    readonly runner?: AudioMediaOperations
    readonly extractPcm?: (source: string, target: string, signal?: AbortSignal) => Promise<void>
  }
}

/** Transcription state of one shot after this pass. */
export type ShotAsrState =
  | { readonly kind: 'ready'; readonly transcript: ShotTranscript; readonly sha256: string }
  | { readonly kind: 'pending' }
  | { readonly kind: 'blocked'; readonly reason: BlockReason }

/** Summary of one pass for the compact result. */
export interface AsrOutcome {
  readonly states: Map<string, ShotAsrState>
  /** Speech seconds in newly acknowledged packs, excluding silent gaps and unknown outcomes. */
  readonly newSeconds: number
  readonly pendingPacks: number
  readonly retryAfter?: number
  /** Whether `release` ended the wait for a pack that is still pending. */
  readonly released?: true
}

/** One shot that needs a transcript. */
export interface AsrRequest {
  readonly episode: number
  readonly shot: number
  readonly audio_sha256: string
  readonly audio: string
}

function dirs(root: string) {
  const transcript = join(root, 'transcript')
  return { shots: join(transcript, 'shots'), packs: join(transcript, 'packs'), pcm: join(transcript, 'packs', 'pcm') }
}

/**
 * Read a cached shot transcript.
 * @param root - Project root.
 * @param audioSha - Shot audio digest.
 * @returns The transcript and the digest of its file, or undefined on a cache miss.
 */
export async function readShotTranscript(root: string, audioSha: string):
Promise<{ transcript: ShotTranscript; sha256: string } | undefined> {
  let text: string
  try { text = await readFile(join(dirs(root).shots, `${audioSha}.json`), 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  // The cache file is read from disk: check its fields before treating it as a transcript.
  const parsed = JSON.parse(text) as { readonly version?: unknown; readonly audio_sha256?: unknown; readonly words?: unknown }
  if (parsed.version !== 1 || parsed.audio_sha256 !== audioSha || !Array.isArray(parsed.words)) {
    throw new Error(`${join(dirs(root).shots, `${audioSha}.json`)}: 镜头转写缓存无效，请删除该文件后重跑。`)
  }
  const transcript = parsed as ShotTranscript
  return { transcript, sha256: createHash('sha256').update(text).digest('hex') }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(value)}\n`, { mode: 0o600, dirMode: 0o700 })
}

async function loadPacks(root: string): Promise<PackManifest[]> {
  let names: string[]
  try { names = await readdir(dirs(root).packs) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const packs: PackManifest[] = []
  for (const name of names.filter(entry => /^[0-9a-f]{64}\.json$/u.test(entry)).sort()) {
    packs.push(JSON.parse(await readFile(join(dirs(root).packs, name), 'utf8')) as PackManifest)
  }
  return packs
}

function reasonOf(result: AudioRunResult): BlockReason | 'pending' {
  if (result.error_code === 'sign-in-required') return 'sign_in_required'
  if (result.error_code === 'daily_quota') return 'daily_quota'
  if (result.status === 'uncertain' || result.error_code === 'job-not-found' || result.recovery?.next_action === 'inspect_receipt'
    || result.recovery?.next_action === 'resume_upload') return 'asr_uncertain'
  if (result.status === 'failed') return 'asr_failed'
  if (result.error_code !== undefined) return 'asr_error'
  return 'pending'
}

/** An interrupted start may leave the runner's durable receipt before the pack records its path. */
async function receiptsFor(root: string, sha: string): Promise<string[]> {
  const jobs = join(root, 'transcript', 'jobs')
  try {
    return (await readdir(jobs)).filter(name => name.startsWith(sha + '-v') && /^-v\d+\.json$/u.test(name.slice(sha.length)))
      .map(name => join(jobs, name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * Bring every requested shot to a cached transcript where the gateway allows it.
 * @param requests - Shots that miss the cache, in episode and shot order; duplicates are ignored.
 * @param deps - Runner settings, account and roots.
 * @param options - The requested mode limits which operations may run. `waitMs` bounds polling and `release`
 *   ends that polling early, normally on a user message, leaving every pack's cloud task and receipt unchanged.
 * @param signal - Owning call cancellation.
 * @returns Per-shot state and the pass summary.
 */
export async function transcribeShots(requests: readonly AsrRequest[], deps: AsrDeps,
  options: { readonly transcription: TranscriptionMode; readonly waitMs: number; readonly release?: AbortSignal | undefined },
  signal?: AbortSignal): Promise<AsrOutcome> {
  const states = new Map<string, ShotAsrState>()
  const wanted = new Map<string, string>()
  for (const request of requests) if (!wanted.has(request.audio_sha256)) wanted.set(request.audio_sha256, request.audio)
  const deadline = Date.now() + options.waitMs
  let newSeconds = 0, retryAfter: number | undefined
  // Set inside poll(); a holder keeps the flag readable after the closures run.
  const wait = { released: false }
  const mediaRunner = deps.media?.runner
  const runnerProbe = mediaRunner?.probe !== undefined
    ? (file: string, probeSignal?: AbortSignal) => mediaRunner.probe(file, probeSignal)
    : (file: string, probeSignal?: AbortSignal) => probeMediaDuration(file, deps.runner, probeSignal)

  const block = (pack: PackManifest, reason: BlockReason) => {
    for (const member of pack.members) states.set(member.audio_sha256, { kind: 'blocked', reason })
  }
  const finishPack = async (pack: PackManifest, result: AudioRunResult): Promise<PackManifest> => {
    let status: PackStatus = 'pending'
    if (result.status === 'complete' && result.output_json !== undefined) {
      const words = splitPack(await readPublishedSegments(result.output_json, signal), pack)
      for (const member of pack.members) {
        const own = words.get(member.audio_sha256) ?? { words: [], flags: [] }
        const transcript: ShotTranscript = { version: 1, audio_sha256: member.audio_sha256, samples: member.samples,
          pack: { sha256: pack.sha256, receipt: result.receipt, offset_samples: member.offset_samples },
          ...(result.service_version === undefined ? {} : { service_version: result.service_version }),
          silent: own.words.length === 0, words: own.words, flags: own.flags }
        await writeJson(join(dirs(deps.root).shots, `${member.audio_sha256}.json`), transcript)
      }
      status = 'complete'
    } else if (result.status === 'silent') {
      for (const member of pack.members) {
        await writeJson(join(dirs(deps.root).shots, `${member.audio_sha256}.json`), { version: 1, audio_sha256: member.audio_sha256,
          samples: member.samples, pack: { sha256: pack.sha256, receipt: result.receipt, offset_samples: member.offset_samples },
          silent: true, words: [], flags: [] } satisfies ShotTranscript)
      }
      status = 'silent'
    } else {
      const reason = reasonOf(result)
      if (reason === 'asr_failed') status = 'failed'
      else if (result.recovery?.next_action === 'inspect_receipt') status = 'uncertain'
      if (reason !== 'pending') block(pack, reason)
      const wait = result.retry_after_seconds ?? result.recovery?.retry_after
      if (wait !== undefined) retryAfter = Math.max(retryAfter ?? 0, wait)
    }
    const next = { ...pack, receipt: result.receipt, status }
    await writeJson(join(dirs(deps.root).packs, `${pack.sha256}.json`), next)
    if (status === 'complete' || status === 'silent') await rm(join(dirs(deps.root).packs, pack.sha256 + '.wav'), { force: true })
    return next
  }

  const poll = async (pack: PackManifest): Promise<PackManifest> => {
    if (pack.status === 'failed' || pack.status === 'uncertain') {
      block(pack, pack.status === 'failed' ? 'asr_failed' : 'asr_uncertain')
      return pack
    }
    const existing = await receiptsFor(deps.root, pack.sha256)
    const receipt = pack.receipt === undefined ? (existing.length === 1 ? existing[0] : undefined)
      : existing.find(path => path === resolve(deps.root, pack.receipt ?? ''))
    if (receipt === undefined || resolve(deps.root, pack.wav) !== join(dirs(deps.root).packs, pack.sha256 + '.wav')) {
      block(pack, 'asr_uncertain')
      return pack
    }
    if (options.transcription === 'local') {
      block(pack, 'asr_receipt')
      return pack
    }
    const waitMs = Math.max(0, Math.min(30_000, deadline - Date.now()))
    let result: AudioRunResult
    try {
      result = await finishAudioTranscription(deps.root, receipt, deps.account, signal, false,
        { waitMs, pollIntervalMs: deps.pollIntervalMs, probe: runnerProbe, release: options.release })
    } catch (error) {
      signal?.throwIfAborted()
      // An unreadable or foreign receipt cannot establish whether the upload was accepted.
      void error
      block(pack, 'asr_uncertain')
      return pack
    }
    const next = await finishPack(pack, result)
    if (waitMs > 0 && options.release?.aborted === true && next.status === 'pending') wait.released = true
    return next
  }

  const known = new Map<string, PackManifest>()
  for (const pack of await loadPacks(deps.root)) for (const member of pack.members) known.set(member.audio_sha256, pack)
  const touched = new Set<string>()
  const settled = new Map<string, PackManifest>()
  for (const sha of wanted.keys()) {
    const pack = known.get(sha)
    if (pack === undefined || touched.has(pack.sha256)) continue
    touched.add(pack.sha256)
    settled.set(pack.sha256, await poll(pack))
  }

  const canSubmit = () => states.size === 0
  const fresh = [...wanted.entries()].filter(([sha]) => !known.has(sha))
  if (fresh.length > 0 && options.transcription === 'request' && deps.approval === undefined) {
    for (const [sha] of fresh) states.set(sha, { kind: 'blocked', reason: 'asr_approval_required' })
  } else if (fresh.length > 0 && options.transcription === 'request' && canSubmit()) {
    const { pcm, packs } = dirs(deps.root)
    await mkdir(pcm, { recursive: true, mode: 0o700 })
    const measured: { audio_sha256: string; samples: number; file: string }[] = []
    for (const [sha, audio] of fresh) {
      const file = join(pcm, `${sha}.pcm`)
      const before = await stat(audio)
      if (deps.media?.extractPcm !== undefined) await deps.media.extractPcm(audio, file, signal)
      else await extractSpeechPcm(audio, file, deps.runner, signal)
      const after = await stat(audio)
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) {
        await rm(file, { force: true })
        states.set(sha, { kind: 'blocked', reason: 'media_changed' })
        continue
      }
      const samples = Math.floor((await stat(file)).size / 2)
      if (samples === 0) {
        await writeJson(join(dirs(deps.root).shots, `${sha}.json`), { version: 1, audio_sha256: sha, samples: 0,
          pack: { sha256: '', receipt: '', offset_samples: 0 }, silent: true, words: [], flags: [] } satisfies ShotTranscript)
        await rm(file, { force: true })
        continue
      }
      measured.push({ audio_sha256: sha, samples, file })
    }
    const rate = SPEECH_SAMPLE_RATE
    const plans = planPacks(measured, Math.round(deps.packSeconds * rate), Math.round(deps.gapSeconds * rate), rate)
    const created: PackManifest[] = []
    for (const plan of plans) {
      const wav = join(packs, `${plan.sha256}.wav`)
      const manifest: PackManifest = { version: 1, sha256: plan.sha256, rate, gap_samples: plan.gap_samples,
        members: plan.members, wav, status: 'staged' }
      if ((await receiptsFor(deps.root, plan.sha256)).length > 0) {
        block(manifest, 'asr_uncertain')
        continue
      }
      await writePackWav(wav, plan.members, plan.gap_samples, measured)
      created.push(manifest)
    }
    for (const file of measured) await rm(file.file, { force: true })
    const unstarted = new Set(created)
    try {
      for (let index = 0; index < created.length && canSubmit(); index += deps.maxBatchInputs) {
        const chunk = created.slice(index, index + deps.maxBatchInputs)
        const members = new Set(chunk.flatMap(pack => pack.members.map(member => member.audio_sha256)))
        const grant = await authorizePacks(deps, chunk, requests.filter(row => members.has(row.audio_sha256)), signal)
        if ('reason' in grant) {
          for (const pack of unstarted) block(pack, grant.reason)
          break
        }
        // A successful HTTP response can itself report uncertain acceptance. Settle each pack before starting the next.
        for (const pack of chunk) {
          signal?.throwIfAborted()
          if ((await receiptsFor(deps.root, pack.sha256)).length > 0) {
            block(pack, 'asr_uncertain')
            break
          }
          const permit = await grant.prepare(pack)
          if ('reason' in permit) {
            block(pack, permit.reason)
            break
          }
          // An interrupted start must leave the pack identifiable even before the runner returns the receipt.
          await writeJson(join(packs, pack.sha256 + '.json'), pack)
          unstarted.delete(pack)
          const batch = await startAudioTranscriptionBatch(deps.root, [pack.wav], 'zh', permit.account, deps.runner,
            deps.media?.runner, 'subtitles', signal, undefined, undefined, grant.service)
          const [item] = batch.items
          if (item === undefined || 'error' in item) {
            const stopped = permit.stopped()
            if (stopped !== undefined) {
              // The runner already persisted the receipt before calling submitAudio, including any earlier parts.
              const receipts = await receiptsFor(deps.root, pack.sha256)
              const [receipt] = receipts
              if (receipt !== undefined && receipts.length === 1) await writeJson(join(packs, pack.sha256 + '.json'),
                { ...pack, receipt, status: stopped === 'asr_failed' ? 'failed' : 'uncertain' } satisfies PackManifest)
            }
            block(pack, stopped ?? 'asr_uncertain')
            break
          }
          const next = await finishPack(pack, item)
          if (!item.remote_status_unknown && reasonOf(item) === 'pending') {
            newSeconds += pack.members.reduce((total, member) => total + member.samples, 0) / rate
          }
          settled.set(pack.sha256, next)
          for (const member of pack.members) known.set(member.audio_sha256, next)
          if (!canSubmit()) break
          const stopped = permit.stopped()
          if (stopped !== undefined) {
            for (const remaining of unstarted) block(remaining, stopped)
            break
          }
        }
      }
    } finally {
      for (const pack of unstarted) await rm(pack.wav, { force: true })
    }
  }

  let pendingPacks = 0
  for (const pack of settled.values()) {
    if (pack.status === 'pending' && pack.members.some(member => wanted.has(member.audio_sha256) && !states.has(member.audio_sha256))) pendingPacks++
  }
  for (const sha of wanted.keys()) {
    if (states.has(sha)) continue
    const cached = await readShotTranscript(deps.root, sha)
    if (cached !== undefined) { states.set(sha, { kind: 'ready', ...cached }); continue }
    const pack = known.get(sha)
    states.set(sha, pack === undefined ? { kind: 'blocked', reason: 'asr_missing' } : { kind: 'pending' })
  }
  return { states, newSeconds: Math.round(newSeconds), pendingPacks,
    ...(retryAfter === undefined ? {} : { retryAfter }), ...(wait.released ? { released: true as const } : {}) }
}

async function writePackWav(target: string, members: readonly PackMember[], gapSamples: number,
  measured: readonly { audio_sha256: string; file: string }[]): Promise<void> {
  const dataBytes = members.reduce((total, member) => total + (member.samples + gapSamples) * 2, 0)
  const temporary = `${target}.${String(process.pid)}.tmp`
  const handle = await open(temporary, 'w', 0o600)
  try {
    await handle.write(speechWavHeader(dataBytes))
    const silence = Buffer.alloc(gapSamples * 2)
    for (const member of members) {
      const source = measured.find(row => row.audio_sha256 === member.audio_sha256)
      if (source === undefined) throw new Error('Pack member PCM is missing')
      const pcm = await readFile(source.file)
      await handle.write(pcm.subarray(0, member.samples * 2))
      await handle.write(silence)
    }
  } finally { await handle.close() }
  await rename(temporary, target)
}
