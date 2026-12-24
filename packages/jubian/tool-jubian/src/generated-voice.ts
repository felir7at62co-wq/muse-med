import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { JubianError, type JubianClient, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { MEDIA_LIMITS, nativeEpisodeScope, storyboardMaterials, terminalOutcome, validateNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import type { Session } from '@deepseek-ai/dsh-session'
import { readEpisodeBytes } from './episode-delivery.ts'
import { reconcileRecordedVideo } from './native.ts'
import type { HistoricalVideoSourceVerifier } from './prior-video-source.ts'
import { uploadGeneratedSample, type ReferenceUploadDeps } from './reference.ts'
import { readApprovedVideoSourceMetadata } from './video-recovery.ts'
import { recordedVideoPreview, recoveryProject } from './video-recovery-project.ts'
import { readVoiceCharacters, speakingVoices, type SpeakingVoice } from './video-voice-continuity.ts'
import { getAudioAsset } from './audio-asset-read.ts'
import { assertAudioNotHeld, sameAudioSource } from './audio-source.ts'
import { encodeVoiceSlot } from './voice-slot.ts'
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
  throw new JubianError('INVALID_ARGUMENT', '仅此声线待核。请核对原取样单、采用回片和下载回执。多人须核对已批准的两秒样本并现场听核。换片段或另查合规回片，无样本才按原授权独立取样。其他镜头可继续。')
}

interface VoiceReview {
  owner: () => Promise<string>
  ask: (items: AskUserQuestionItem[]) => Promise<AskUserQuestionAnswer>
}

function words(value: string): string {
  return value.replace(/[^\p{L}\p{N}]/gu, '')
}

function listeningEvidence(value: string) {
  const legacy = /^(\d{1,6})\s+(\d{1,6})\s+(.+)$/u.exec(value)
  if (legacy) return { fromMs: Number(legacy[1]), toMs: Number(legacy[2]), line: String(legacy[3]) }
  const range = /^(?:从\s*)?(\d{1,3}(?:\.\d{1,3})?)\s*(?:秒\s*)?[-–—到至]\s*(\d{1,3}(?:\.\d{1,3})?)[ \t]*秒?[ \t]*(?:[，,]|\r?\n)\s*(.+)$/u
  const [, from, to, line] = range.exec(value) ?? []
  if (!from || !to || !line) return
  const milliseconds = (time: string) => {
    const [seconds, fraction = ''] = time.split('.')
    return Number(seconds) * 1000 + Number(fraction.padEnd(3, '0'))
  }
  return { fromMs: milliseconds(from), toMs: milliseconds(to), line }
}

const registeredRole = z.object({
  character_id: identity,
  asset_id: z.union([id, identity]).nullish(),
  voice_profiles: z.tuple([z.object({ voice_period_id: identity, reference_audio_asset_id: id, reference_audio: z.string() })]),
})

// The original card has no audio. A later registration can explain a peer's changed status,
// but its audio never supplies the sample or replaces the original speaker in the listening review.
async function verifyRegisteredPeer(client: JubianClient, ledger: JubianLedger, scriptId: number, peer: SpeakingVoice,
  characters: Awaited<ReturnType<typeof readVoiceCharacters>>, signal: AbortSignal): Promise<void> {
  const roles = characters.filter(row => row.name === peer.name || Array.isArray(row.aliases) && row.aliases.includes(peer.name))
  const role = roles[0]
  const parsed = registeredRole.safeParse(role)
  if (roles.length !== 1 || !role || !parsed.success || peer.existing_material_keys?.length) return unavailable()
  const { character_id, asset_id, voice_profiles: [profile] } = parsed.data
  const actor = asset_id == null ? 'character:' + character_id : 'asset:' + String(asset_id)
  if (actor + '/' + profile.voice_period_id !== peer.slot || characters.some(row => row !== role
    && (row.character_id === character_id || asset_id != null && String(row.asset_id) === String(asset_id)))) return unavailable()
  const asset = await getAudioAsset(client, scriptId, profile.reference_audio_asset_id, signal)
  const url = asset?.url && URL.parse(asset.url)
  if (asset?.liveness !== 'active' || !asset.name
    || !url || url.protocol !== 'https:' || url.username || url.password || url.hash
    || !sameAudioSource(asset.url, profile.reference_audio)) return unavailable()
  assertAudioNotHeld(asset.url)
  const tag = encodeVoiceSlot(scriptId, character_id, profile.voice_period_id)
  if (asset.voice_slot_tag === tag) return
  // batchAdd stores only the display name. Require the accepted request that bound this URL to the frozen role.
  if (asset.voice_slot_tag !== undefined || asset.name !== peer.name) return unavailable()
  const digest = bodyHash({ scriptId, assetName: asset.name + ' ' + tag, assetType: 4, isLocal: 1, url: asset.url })
  if (!(await ledger.records()).some(record => record.method === 'asset_register' && record.script_id === scriptId
    && record.outcome === 'accepted' && record.request_sha256 === digest)) return unavailable()
}

async function reviewWindow(review: VoiceReview, args: z.infer<typeof request>, speaker: SpeakingVoice,
  speakers: SpeakingVoice[], cues: { slot: string; line: string }[], video: string, clip: string, digest: string): Promise<void> {
  const { start_ms: start, storyboard_id, first_result_id } = args.generated_voice
  const end = start + 2000
  const { answers } = await review.ask([{
    id: 'speaker', header: '两秒声线听核',
    question: '请在本机对照回片画面和前后对白，听完两秒样本。哪位角色单独清晰发声？选择角色即同意上传并登记该样本。',
    detail: `项目 ${args.script_id}，分镜 ${storyboard_id}，任务 ${args.task_id}，原结果 ${first_result_id}，分期 ${args.voice_period_id}。`
      + `取样范围 ${start}–${end} 毫秒。若有插话、重叠、噪声、失真或身份不明，请拒绝。\n原回片 ${video}\n样本 ${clip}\nSHA-256 ${digest}`,
    options: [{ label: '拒绝' }, ...speakers.map(row => ({ label: row.name }))],
  }, {
    id: 'interval', header: '核实单人区间',
    question: '请先写回片中该角色独占的清晰时间段，用秒表示（如 0–2.15 秒）。用逗号或换行隔开，再写下你在样本里实际听到的完整台词。'
      + '区间可含静音，不得含其他人声。无法核实时填拒绝。',
  }])
  const who = answers.find(row => row.id === 'speaker')
  const timing = answers.find(row => row.id === 'interval')
  const evidence = listeningEvidence(timing?.custom?.trim() ?? '')
  if (answers.length !== 2 || who?.selected.length !== 1 || who.selected[0] !== speaker.name || who.custom !== undefined
    || timing?.selected.length !== 0 || !evidence || evidence.fromMs > start || evidence.toMs < end) return unavailable()
  const heard = words(evidence.line)
  const matches = new Set(cues.filter(cue => words(cue.line) === heard).map(cue => cue.slot))
  if (!heard || matches.size !== 1 || !matches.has(speaker.slot)) return unavailable()
}

/** Derive a role-bound voice only from an accepted sample order and verified original generation.
 * Multiple speakers additionally require the approved provider result, exact WAV allowlist entry,
 * and signed-in owner's independent identification, audible line and exclusive interval.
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
  review?: VoiceReview | undefined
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
    || order.before_task_ids.includes(String(args.task_id)) || !order.voice_sample_slots?.length
    || order.video_episode_id !== undefined && order.video_episode_id !== sample.episode_id) return unavailable()
  const previewPath = await recordedVideoPreview(order, project, signal)
  if (!previewPath) return unavailable()
  const bytes = await readEpisodeBytes(previewPath, 8 * 1024 * 1024, signal)
  if (!bytes) return unavailable()
  const preview = validateNativeVideoPreview(JSON.parse(bytes.toString('utf8')))
  const characters = await readVoiceCharacters(project.directory)
  const roles = characters.filter(row => row.character_id === character_id)
  const cues: { slot: string; line: string }[] = []
  const speakers = speakingVoices(preview, characters, (slot, line) => cues.push({ slot, line }))
  const role = roles[0]
  const assetId = role?.asset_id
  if (assetId != null && typeof assetId !== 'string' && typeof assetId !== 'number') return unavailable()
  const actor = assetId != null ? 'asset:' + String(assetId) : 'character:' + character_id
  const slot = actor + '/' + voice_period_id
  const speaker = speakers.find(row => row.slot === slot)
  const slots = order.voice_sample_slots
  const episode = nativeEpisodeScope(preview.payload).episodeId
  // A generated track conditioned on another audio file cannot clear the original or derived voice holds.
  if (roles.length !== 1 || !role || !speaker?.clear_dialogue || speaker.status !== 'missing'
    || characters.some(row => row !== role && assetId != null
      && (typeof row.asset_id === 'number' || typeof row.asset_id === 'string') && String(row.asset_id) === String(assetId))
    || storyboardMaterials(preview.payload).materials.some(row => row.materialType === 'audio')
    || episode !== null && episode !== sample.episode_id
    || slots.length !== speakers.length || new Set(slots).size !== slots.length
    || speakers.some((row, index) => row.slot !== slots[index])
    || preview.scriptId !== script_id || preview.storyboardId !== sample.storyboard_id
    || bodyHash(preview.payload) !== order.request_sha256 || preview.idempotencyKey !== sample.original_key) return unavailable()
  const multi = speakers.length > 1
  const review = multi ? options.review : undefined
  const cwd = options.session.header.cwd
  if (multi && (!review || !cwd || await realpath(cwd) !== project.directory
    || !process.env.MUSE_APPROVED_VOICE_SHA256?.trim() || episode === null
    || role.name !== speaker.name && !(Array.isArray(role.aliases) && role.aliases.includes(speaker.name))
    || speakers.some(row => !row.clear_dialogue || row.name === '拒绝'
      || row.status !== 'missing' && row.status !== 'bind_existing')
    || new Set(speakers.map(row => row.name)).size !== speakers.length)) return unavailable()
  for (const peer of speakers) {
    if (peer.status === 'bind_existing') await verifyRegisteredPeer(client, ledger, script_id, peer, characters, signal)
  }
  const owner = await review?.owner()
  const result = await reconcileRecordedVideo(client, ledger, { idempotency_key: sample.original_key, preview_path: previewPath }, signal)
  if (result?.status !== 'submitted' || result.task_id !== String(args.task_id)
    || terminalOutcome(String(result.task_status)) !== 'succeeded' || !Array.isArray(result.result_urls)) return unavailable()
  const verifySource = async () => await options.verify(options.session, { projectDir: project.directory, sourcePath: sample.source_path,
    scriptId: script_id, episodeId: sample.episode_id, storyboardId: sample.storyboard_id, taskId: args.task_id,
    subtaskId: sample.subtask_id, firstResultId: sample.first_result_id }, signal)
  const source = await verifySource()
  const urls: unknown[] = result.result_urls
  const url = urls.find(value => typeof value === 'string' && createHash('sha256').update(value).digest('hex') === source.urlSha256)
  if (!url || process.env.MUSE_HELD_MEDIA_SHA256?.toLowerCase().split(/[\s,]+/).includes(source.sha256)) return unavailable()
  assertAudioNotHeld(url)
  const video = await readEpisodeBytes(source.path, MEDIA_LIMITS.video, signal)
  if (!video || createHash('sha256').update(video).digest('hex') !== source.sha256) return unavailable()
  const token = bodyHash({ script_id, character_id, voice_period_id, original: sample.original_key,
    video: source.sha256, offset: sample.start_ms }).slice(7)
  const key = 'voice-' + token
  const approved = async () => {
    const decision = await readApprovedVideoSourceMetadata(project.directory, sample.original_key, 8 * 1024 * 1024, signal)
    if (decision.taskId !== args.task_id || decision.kind !== 'provider' || decision.sha256 !== source.sha256) return unavailable()
    return decision.digest
  }
  const approval = review ? await approved() : undefined
  const replay = Boolean(await ledger.find(key))
  const voice = await uploadGeneratedSample(client, video, { token: token.slice(0, 32), startMs: sample.start_ms,
    at: new Date(order.at), replay, signal,
    ...review ? { review: async (inputPath: string, clipPath: string, digest: string) => {
      await reviewWindow(review, args, speaker, speakers, cues, inputPath, clipPath, digest)
      const current = await verifySource()
      if (current.sha256 !== source.sha256 || current.urlSha256 !== source.urlSha256
        || (await recoveryProject(project.directory, signal)).configSha256 !== project.configSha256
        || await approved() !== approval || await review.owner() !== owner) return unavailable()
    } } : {},
  }, options.deps)
  signal.throwIfAborted()
  return { script_id, asset_name: speaker.name, asset_url: voice.materialUrl, character_id, voice_period_id, idempotency_key: key }
}
