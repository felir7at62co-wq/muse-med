import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { JubianError, type JubianClient, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { MEDIA_LIMITS, terminalOutcome, validateNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import type { Session } from '@deepseek-ai/dsh-session'
import { readEpisodeBytes } from './episode-delivery.ts'
import { reconcileRecordedVideo } from './native.ts'
import type { HistoricalVideoSourceVerifier } from './prior-video-source.ts'
import { uploadGeneratedSample, type ReferenceUploadDeps } from './reference.ts'
import { recordedVideoPreview, recoveryProject } from './video-recovery-project.ts'
import { readVoiceCharacters, speakingVoices } from './video-voice-continuity.ts'
import { assertAudioNotHeld } from './audio-source.ts'
import { bodyHash } from './write.ts'

const id = z.number().int().positive()
const path = z.string().refine(isAbsolute)
const identity = z.string().trim().min(1).max(128).regex(/^[^/⟦⟧]+$/u)
const request = z.strictObject({
  method: z.literal('register_generated_voice'), script_id: id, task_id: id, project_dir: path,
  character_id: identity, voice_period_id: identity,
  generated_voice: z.strictObject({ episode_id: id, storyboard_id: id, subtask_id: id, first_result_id: id,
    source_path: path, original_key: z.string().min(1), start_ms: z.number().int().min(0).max(300_000) }),
})

function unavailable(): never {
  throw new JubianError('INVALID_ARGUMENT', '仅此声线待核。请核对原声线取样单、单人清晰对白和本项目新回片下载回执，其他镜头可继续。')
}

/** Derive a role-bound voice only from an accepted sample order and verified original generation.
 * @param input - Exact video, project, character and dialogue offset, without arbitrary upload inputs.
 * @param options - Host-owned order, native source evidence and cancellation.
 * @returns Shared voice registration arguments bound to this exact sample.
 */
export async function generatedVoice(input: unknown, options: {
  client: JubianClient
  ledger: JubianLedger
  session: Session
  signal: AbortSignal
  verify: HistoricalVideoSourceVerifier
  deps?: ReferenceUploadDeps
}): Promise<{
  script_id: number
  asset_name: string
  asset_url: string
  character_id: string
  voice_period_id: string
  idempotency_key: string
}> {
  const args = request.parse(input)
  const { generated_voice: sample, character_id, voice_period_id, script_id } = args
  const { signal, ledger, client } = options
  if (process.env.MUSE_GENERATED_VOICE_PROJECT_ID !== String(script_id)) return unavailable()
  const project = await recoveryProject(args.project_dir, signal)
  const order = await ledger.find(sample.original_key)
  if (!order || order.outcome !== 'accepted' || project.scriptId !== script_id || !order.before_task_ids
    || order.before_task_ids.includes(String(args.task_id)) || order.voice_sample_slots?.length !== 1) return unavailable()
  const previewPath = await recordedVideoPreview(order, project, signal)
  if (!previewPath) return unavailable()
  const bytes = await readEpisodeBytes(previewPath, 8 * 1024 * 1024, signal)
  if (!bytes) return unavailable()
  const preview = validateNativeVideoPreview(JSON.parse(bytes.toString('utf8')))
  const characters = await readVoiceCharacters(project.directory)
  const roles = characters.filter(row => row.character_id === character_id)
  const speakers = speakingVoices(preview, characters)
  const speaker = speakers[0]
  const role = roles[0]
  const assetId = role?.asset_id
  const actor = typeof assetId === 'string' || typeof assetId === 'number' ? 'asset:' + String(assetId) : 'character:' + character_id
  if (roles.length !== 1 || !role || speakers.length !== 1 || !speaker?.clear_dialogue || speaker.status !== 'missing'
    || speaker.slot !== order.voice_sample_slots[0] || speaker.slot !== actor + '/' + voice_period_id
    || preview.scriptId !== script_id || preview.storyboardId !== sample.storyboard_id
    || bodyHash(preview.payload) !== order.request_sha256 || preview.idempotencyKey !== sample.original_key) return unavailable()
  const result = await reconcileRecordedVideo(client, ledger, { idempotency_key: sample.original_key, preview_path: previewPath }, signal)
  if (result?.status !== 'submitted' || result.task_id !== String(args.task_id)
    || terminalOutcome(String(result.task_status)) !== 'succeeded' || !Array.isArray(result.result_urls)) return unavailable()
  const source = await options.verify(options.session, { projectDir: project.directory, sourcePath: sample.source_path,
    scriptId: script_id, episodeId: sample.episode_id, storyboardId: sample.storyboard_id, taskId: args.task_id,
    subtaskId: sample.subtask_id, firstResultId: sample.first_result_id }, signal)
  const urls: unknown[] = result.result_urls
  const url = urls.find(value => typeof value === 'string' && createHash('sha256').update(value).digest('hex') === source.urlSha256)
  if (!url || process.env.MUSE_HELD_MEDIA_SHA256?.toLowerCase().split(/[\s,]+/).includes(source.sha256)) return unavailable()
  assertAudioNotHeld(url)
  const video = await readEpisodeBytes(source.path, MEDIA_LIMITS.video, signal)
  if (!video || createHash('sha256').update(video).digest('hex') !== source.sha256) return unavailable()
  const token = bodyHash({ script_id, character_id, voice_period_id, original: sample.original_key,
    video: source.sha256, offset: sample.start_ms }).slice(7)
  const key = 'voice-' + token
  const replay = Boolean(await ledger.find(key))
  const voice = await uploadGeneratedSample(client, video, { token: token.slice(0, 32), startMs: sample.start_ms,
    at: new Date(order.at), replay, signal }, options.deps)
  signal.throwIfAborted()
  return { script_id, asset_name: speaker.name, asset_url: voice.materialUrl, character_id, voice_period_id, idempotency_key: key }
}
