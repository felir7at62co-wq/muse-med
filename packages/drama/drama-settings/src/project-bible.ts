/** Authoritative project settings, revision previews and a derived readable project bible. */
import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, open, readFile, readdir, unlink } from 'node:fs/promises'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { renameAtomicTemp, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type SettingsForms from '@deepseek-ai/dsh-settings'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ProjectBudget } from '@deepseek-ai/dsh-jubian/types'
import { DRAMA_SETTINGS_NAMESPACE, type DramaSettings } from './settings.ts'

type JsonObject = { [key: string]: JsonValue }
type ProjectDefaults = JsonObject & { delivery: JsonObject }

/** Live budget data owned by the same authorization reader as Jubian paid calls. */
export interface ProjectBudgetReader {
  /** @param scriptId - Bound remote project ID. @returns Effective authorization and actual ledger totals. */
  read(scriptId: number): Promise<ProjectBudget>
}

/** Existing local project whose creative settings may initialize a different project directory. */
export interface ProjectMigrationSource {
  /** Existing absolute source directory; its files are retained unchanged. */
  project_dir: string
  /** Expected remote project ID currently recorded in the source configuration. */
  script_id: number
}

const VOICE_PROFILE_FIELDS = {
  speaker_id: { type: 'string' }, description: { type: 'string',
    description: 'Approved gender/age, timbre, speaking style and accent to reuse in each package.' },
  reference_audio: { oneOf: [{ type: 'string' }, { type: 'null' }], description: 'Approved reference path, ID or URL. Set null to remove the current reference and its asset ID, hash and duration; voice guidance remains.' },
  reference_audio_asset_id: { type: 'integer', description: 'Actual approved audio-category asset ID. Set together with its HTTPS reference_audio URL, measured SHA-256 and duration.' },
  reference_audio_sha256: { type: 'string', description: '64 hexadecimal SHA-256 characters of the approved audio bytes.' },
  reference_audio_duration_seconds: { type: 'number', description: 'Measured reference duration in seconds, greater than zero and at most 15; the usual sample is 2 seconds.' },
} as const

/** Changes accepted by the project tool; omitted fields preserve their current value. */
export const PROJECT_BIBLE_CHANGES = {
  title: { type: 'string', description: 'Project title.' },
  style: { type: 'string', description: 'Confirmed visual style as free text, including the user\'s custom answer and creative guidance.' },
  visual_medium: { type: 'string', enum: ['animation_3d', 'photorealistic'], description: 'Confirmed delivery medium: animation_3d adds no ending or watermark; photorealistic retains both. Independent of the full style text and aspect ratio; omitted legacy values keep marked delivery with a warning.' },
  aspect_ratio: { type: 'string', description: 'Confirmed generation aspect ratio, checked against the live catalogue.' },
  jubian_script_id: { type: 'integer', description: 'Actual remote project ID. An existing binding cannot be replaced.' },
  video: { type: 'object', additionalProperties: false, description: 'Exact catalogue selection; model, platform and resolution are required together.', properties: {
    model_id: { type: 'string', required: true },
    platform_id: { type: 'string', required: true, description: 'Exact catalogue platformId value.' },
    resolution: { type: 'string', required: true, description: 'Generation resolution, separate from delivery pixels.' },
    generation_type: { type: 'integer', description: 'Optional actual catalogue genType.' },
  } },
  delivery: { type: 'object', additionalProperties: false, description: 'Delivery target; omitted numeric fields inherit the current project or Settings.', properties: {
    width: { type: 'integer' }, height: { type: 'integer' }, fps: { type: 'integer' },
    min_bitrate_mbps: { type: 'number' }, max_effective_chars_per_shot: { type: 'integer' },
    require_source_review: { type: 'boolean', description: 'Require approved content review of all current package sources before staging.' },
    audio: { type: 'object', additionalProperties: false, description: 'Optional music archive requirement. Existing mix gains are preserved.', properties: {
      require_music_decision: { type: 'boolean', description: 'Require a recorded music decision and verify the actual composer bed before staging.' },
    } },
    subtitle: { type: 'object', additionalProperties: false, description: 'Optional archive requirements. Updates preserve omitted rules and the existing subtitle typography.', properties: {
      require_no_punctuation: { type: 'boolean', description: 'Refuse punctuation in the bound burned SRT before staging delivery.' },
      require_speech_coverage: { type: 'boolean', description: 'Require complete same-source word timing and resolve speech/subtitle findings before staging delivery.' },
    } },
    subtitle_visual: { type: 'object', additionalProperties: false,
      description: 'Optional shared reference-raster subtitle intent. Replaces this whole section; {} restores legacy per-engine styling. Approve real MP4/editor previews, not these nominal numbers.', properties: {
        schema_version: { type: 'integer', enum: [1] },
        reference_width: { type: 'number', description: 'Reference picture width, positive and at most 16384.' },
        reference_height: { type: 'number', description: 'Reference height; typography scales by actual height / reference height.' },
        font_size_px: { type: 'number', description: 'Nominal reference-pixel size, not measured glyph height or editor UI size.' },
        outline_px: { type: 'number', description: 'Black outline in reference pixels, from 0 through 100.' },
        center_y_ratio: { type: 'number', description: 'Text-box centre from the top, from 0 through 1; calibrate with real previews.' },
        max_width_ratio: { type: 'number', description: 'Actual picture width available for a single line, greater than 0 and at most 1; measure glyph width.' },
        font_family: { type: 'string', description: 'Optional requested local family, no comma or controls. A request does not prove both engines resolve the same font; never download missing fonts.' },
      } },
    draft_style: { type: 'object', additionalProperties: false, description: 'Editable Jianying typography in editor UI units, not formal-render pixels. Replaces the whole draft-style section; {} restores draft defaults after prepare.', properties: {
      watermark: { type: 'object', additionalProperties: false, properties: {
        font_size_ui: { type: 'number', description: 'Editor font size, greater than 0 and at most 100. Animation omits the watermark.' },
      } },
      subtitle: { type: 'object', additionalProperties: false, properties: {
        font_family: { type: 'string', description: 'Requested trimmed font name, 1–128 characters, no controls. Missing or unsupported editor resources require a warning and system-font fallback; no font download or license approval.' },
        font_size_ui: { type: 'number', description: 'Editor font size, greater than 0 and at most 100.' },
        border_width_ui: { type: 'number', description: 'Black border from 0 through 100 editor units, not the raw serialized width.' },
        transform_y: { type: 'number', description: 'Editor-relative vertical position from -1 through 1.' },
      } },
    } },
  } },
  episode_plan: { type: 'object', additionalProperties: false, description: 'Flexible outline and episode length; fixed counts are optional.', properties: {
    mode: { type: 'string', enum: ['flexible', 'fixed'] }, outline: { type: 'string' },
    episode_count: { type: 'integer' }, target_seconds: { type: 'number' },
  } },
  package_bindings: { type: 'array', description: 'Append stable package IDs mapped to remote storyboards. Keep the same package ID through content edits.', items: {
    type: 'object', additionalProperties: false, properties: {
      package_id: { type: 'string', required: true }, storyboard_id: { type: 'integer', required: true },
      episode_id: { type: 'integer' },
    },
  } },
  characters: { type: 'array', description: 'Stable character identities, role importance and approved voice guidance. Character-library use is decided by Host tools; catalog metadata never decides lead/support policy.', items: {
    type: 'object', additionalProperties: false, properties: {
      character_id: { type: 'string', required: true }, name: { type: 'string' },
      aliases: { type: 'array', items: { type: 'string' } }, asset_id: { type: 'integer' },
      role_class: { type: 'string', enum: ['lead', 'important_support', 'support', 'extra'],
        description: 'Project-owned role importance. The public character library is searched for lead characters by default; another role requires a recorded story-specific reason.' },
      voice_profile: { type: 'object', additionalProperties: false, description: 'Legacy default voice. Partial updates preserve approved guidance. Supply description when first creating a voice profile.', properties: VOICE_PROFILE_FIELDS },
      voice_profiles: { type: 'array', description: 'Voice periods of the same stable character, such as child and adult. Merge by voice_period_id; omissions and [] preserve existing periods. Costume changes preserve their period voice. Each new period requires description.', items: {
        type: 'object', additionalProperties: false, properties: {
          voice_period_id: { type: 'string', required: true, description: 'Stable explicit life-period ID, independent of costume and emotion.' },
          label: { type: 'string', description: 'Optional readable period label.' }, ...VOICE_PROFILE_FIELDS,
        },
      } },
    },
  } },
  completed_tasks: { type: 'array', description: 'Append completed task references. Existing records are preserved.', items: {
    type: 'object', additionalProperties: false, properties: {
      task_id: { type: 'string', required: true }, kind: { type: 'string', required: true },
      package_id: { type: 'string' }, result_ref: { type: 'string' },
    },
  } },
  bgm_feedback: { type: 'array', description: 'Append explicit user feedback for this project and similar context_tags only, not a global track blacklist. Preserve prior records; a later explicit change of mind needs a new feedback_id. Never record the Agent\'s own preference as user feedback.', items: {
    type: 'object', additionalProperties: false, properties: {
      feedback_id: { type: 'string', required: true, description: 'Unique immutable feedback ID; replaying the identical record is idempotent.' },
      track_id: { type: 'string', description: 'Actual catalogue track ID. Supply this or source_sha256, or both.' },
      source_sha256: { type: 'string', description: 'Actual source SHA-256: 64 hexadecimal characters, optionally prefixed sha256:.' },
      decision: { type: 'string', enum: ['accept', 'reject'], required: true },
      context_tags: { type: 'array', items: { type: 'string' }, required: true, description: 'Nonempty scene/emotion/instrumentation context tags; scope the feedback to similar use, never all projects or all scenes.' },
      reason: { type: 'string', required: true, description: 'Reason grounded in the explicit user feedback, not inferred Agent taste.' },
      recorded_at: { type: 'string', required: true, description: 'Known time of the explicit user feedback as an ISO timestamp with Z or numeric timezone offset; do not invent a time.' },
      episode: { type: 'integer', description: 'Optional positive episode number associated with the feedback.' },
      user_quote: { type: 'string', description: 'Optional exact nonempty user words supporting the decision.' },
    },
  } },
} as const

/** One logged project-tool result, including the revision needed for its next update. */
export type ProjectBibleResult = JsonObject & {
  status: string
  expected_revision: string
  preview_fingerprint: string
  config: JsonObject
  proposed: JsonObject
  affected_stages: string[]
}

/** A filesystem failure code, without relying on platform-specific error classes. */
function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

/** Refuse symbolic links and non-file output paths, including a held lock. */
async function plainFile(path: string): Promise<void> {
  let entry
  try { entry = await lstat(path) } catch (error) {
    if (hasCode(error, 'ENOENT')) return
    throw error
  }
  if (entry.isSymbolicLink() || !entry.isFile()) throw new Error(`Project output must be a regular file: ${path}`)
}

/** Existing real directory with no symbolic-link or junction ancestors. */
async function projectRoot(directory: string): Promise<string> {
  if (!isAbsolute(directory)) throw new Error('Project directory must be absolute.')
  const root = resolve(directory)
  let current = parse(root).root
  for (const component of relative(current, root).split(sep).filter(Boolean)) {
    current = join(current, component)
    const entry = await lstat(current)
    if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error(`Project path must be a real directory: ${current}`)
  }
  if (!(await lstat(root)).isDirectory()) throw new Error('Project path must be a directory.')
  return root
}

/** Create only the confirmed remote identity, without initializing project defaults.
 * Existing project files are never replaced; choose the directory and ID from verified project evidence.
 * @param directory - Existing project directory verified to belong to this project.
 * @param scriptId - Verified remote project ID.
 * @param signal - Optional cancellation signal, checked before publishing the binding.
 * @returns The newly created binding and its path.
 */
export async function createProjectBinding(directory: string, scriptId: number,
  signal?: AbortSignal): Promise<{ project_dir: string; script_id: number }> {
  signal?.throwIfAborted()
  const root = await projectRoot(directory)
  const id = positive(scriptId, 'jubian_script_id')
  const configPath = join(root, 'project_config.json')
  const lockPath = join(root, '.project-bible.lock')
  const lock = await open(lockPath, 'wx', 0o600)
  let committed = false
  try {
    try {
      try {
        await lstat(join(root, 'project-bible.md'))
        throw new Error('An existing project bible needs manual identity review before binding.')
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error
      }
      const temporary = join(root, `.project-binding-${randomUUID()}.tmp`)
      const file = await open(temporary, 'wx', 0o600)
      try {
        try { await file.writeFile(`${JSON.stringify({ jubian_script_id: id })}\n`, 'utf8') } finally { await file.close() }
        signal?.throwIfAborted()
        await link(temporary, configPath)
        committed = true
      } finally { await unlink(temporary) }
      return { project_dir: root, script_id: id }
    } finally {
      await lock.close()
      await unlink(lockPath)
    }
  } catch (error) {
    if (committed) throw new Error('Project binding was created but cleanup failed; read the original config before retrying.', { cause: error })
    throw error
  }
}

/** JSON object from a durable file or model/tool input. */
function object(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a JSON object.`)
  return value as JsonObject
}

/** Positive safe integer used for dimensions and provider identifiers. */
function positive(value: JsonValue | undefined, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`${label} must be a positive safe integer.`)
  return value
}

/** Nonempty caller-visible text. */
function text(value: JsonValue | undefined, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be nonempty text.`)
  return value
}

/** Feedback keeps the supplied user timestamp; parsing must not infer the host timezone. */
function feedbackTime(value: JsonValue | undefined): void {
  const timestamp = text(value, 'bgm_feedback.recorded_at')
  const date = timestamp.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(timestamp) ||
    !Number.isFinite(Date.parse(timestamp)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    throw new Error('bgm_feedback.recorded_at must be a valid ISO timestamp with an explicit timezone.')
  }
}

/** Scoped, append-only user decisions do not establish copyright permission or global preferences. */
function validateBgmFeedback(value: JsonValue | undefined): void {
  const ids = new Set<string>()
  for (const row of records(value, 'bgm_feedback')) {
    const id = text(row.feedback_id, 'bgm_feedback.feedback_id')
    if (ids.has(id)) throw new Error('bgm_feedback must contain unique feedback_id values.')
    ids.add(id)
    if (row.track_id === undefined && row.source_sha256 === undefined) {
      throw new Error('bgm_feedback requires track_id or source_sha256.')
    }
    if (row.track_id !== undefined) text(row.track_id, 'bgm_feedback.track_id')
    if (row.source_sha256 !== undefined &&
      (typeof row.source_sha256 !== 'string' || !/^(?:sha256:)?[a-f0-9]{64}$/i.test(row.source_sha256))) {
      throw new Error('bgm_feedback.source_sha256 must contain 64 hexadecimal characters, optionally prefixed sha256:.')
    }
    if (row.decision !== 'accept' && row.decision !== 'reject') throw new Error('bgm_feedback.decision must be accept or reject.')
    if (!Array.isArray(row.context_tags) || !row.context_tags.length ||
      !row.context_tags.every(tag => typeof tag === 'string' && tag.trim())) {
      throw new Error('bgm_feedback.context_tags must be a nonempty array of nonempty text.')
    }
    text(row.reason, 'bgm_feedback.reason')
    feedbackTime(row.recorded_at)
    if (row.episode !== undefined) positive(row.episode, 'bgm_feedback.episode')
    if (row.user_quote !== undefined) text(row.user_quote, 'bgm_feedback.user_quote')
  }
}

/** Reference fields are replaced or removed together for an approved remote voice asset. */
const VOICE_REFERENCE_FIELDS = ['reference_audio', 'reference_audio_asset_id', 'reference_audio_sha256', 'reference_audio_duration_seconds'] as const

/** Reject malformed audio metadata while preserving older unbound path/ID references. */
function validateVoice(voice: JsonObject): void {
  text(voice.description, 'voice_profile.description')
  for (const key of ['speaker_id', 'reference_audio']) if (voice[key] !== undefined) text(voice[key], `voice_profile.${key}`)
  if (voice.reference_audio_sha256 !== undefined &&
    (typeof voice.reference_audio_sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(voice.reference_audio_sha256))) {
    throw new Error('voice_profile.reference_audio_sha256 must contain 64 hexadecimal characters.')
  }
  if (voice.reference_audio_duration_seconds !== undefined &&
    (typeof voice.reference_audio_duration_seconds !== 'number' || !Number.isFinite(voice.reference_audio_duration_seconds) ||
      voice.reference_audio_duration_seconds <= 0 || voice.reference_audio_duration_seconds > 15)) {
    throw new Error('voice_profile.reference_audio_duration_seconds must be greater than zero and at most 15.')
  }
  if (voice.reference_audio_asset_id !== undefined) {
    positive(voice.reference_audio_asset_id, 'voice_profile.reference_audio_asset_id')
    let url: URL
    try { url = new URL(text(voice.reference_audio, 'voice_profile.reference_audio')) } catch (error) {
      throw new Error('voice_profile.reference_audio must be the approved audio asset HTTPS URL.', { cause: error })
    }
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('voice_profile.reference_audio must be the approved audio asset HTTPS URL.')
    if (voice.reference_audio_sha256 === undefined || voice.reference_audio_duration_seconds === undefined) {
      throw new Error('voice_profile.reference_audio_asset_id requires measured reference_audio_sha256 and reference_audio_duration_seconds.')
    }
  }
}

/** Merge reviewed voice changes without associating a new URL with an old asset measurement. */
function mergeVoice(previous: JsonValue | undefined, value: JsonValue): JsonObject {
  const existing = previous === undefined ? {} : object(previous, 'voice_profile')
  const added = object(value, 'voice_profile'), voice = { ...existing, ...added }
  if (added.reference_audio === null) {
    if (VOICE_REFERENCE_FIELDS.slice(1).some(key => added[key] !== undefined)) {
      throw new Error('voice_profile.reference_audio=null cannot be combined with an audio asset binding.')
    }
    delete voice.reference_audio
    delete voice.reference_audio_asset_id
    delete voice.reference_audio_sha256
    delete voice.reference_audio_duration_seconds
  } else if (voice.reference_audio_asset_id !== undefined && VOICE_REFERENCE_FIELDS.some(key =>
    added[key] !== undefined && added[key] !== existing[key])) {
    for (const key of VOICE_REFERENCE_FIELDS) {
      if (added[key] === undefined) throw new Error(`Replacing voice_profile.reference_audio requires ${VOICE_REFERENCE_FIELDS.join(', ')} together; missing ${key}.`)
    }
  }
  return voice
}

/** Merge explicit periods without discarding another period or the legacy default voice. */
function mergeVoicePeriods(previous: JsonValue | undefined, added: JsonValue): JsonObject[] {
  const profiles = records(previous, 'voice_profiles'), ids = new Set<string>()
  for (const profile of records(added, 'voice_profiles')) {
    const id = text(profile.voice_period_id, 'voice_period_id')
    if (ids.has(id)) throw new Error('voice_profiles must contain unique voice_period_id values.')
    ids.add(id)
    const index = profiles.findIndex(candidate => candidate.voice_period_id === id)
    const merged = mergeVoice(index < 0 ? undefined : profiles[index], profile)
    if (index < 0) profiles.push(merged)
    else profiles[index] = merged
  }
  return profiles
}

/** Printable JSON value with a label for an omitted optional field. */
function display(value: JsonValue | undefined, fallback = ''): string {
  if (value === undefined) return fallback
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** Current defaults are resolved once per read or preview, without writing Settings. */
function defaults(settings: SettingsForms): ProjectDefaults {
  const row = settings.describe().find(candidate => candidate.ns === DRAMA_SETTINGS_NAMESPACE)
  if (!row) throw new Error('Drama settings are unavailable.')
  const values = row.value as DramaSettings
  return { delivery: {
    width: values.deliverySpec.width, height: values.deliverySpec.height,
    fps: values.deliverySpec.fps, min_bitrate_mbps: values.deliverySpec.minBitrateMbps,
  } }
}

/** Revision covers exact file bytes, including legacy fields and external edits. */
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Read the sole authoritative file and validate its owned fields. */
async function state(root: string): Promise<{ config: JsonObject; revision: string }> {
  const path = join(root, 'project_config.json')
  await plainFile(path)
  let contents: string
  try { contents = await readFile(path, 'utf8') } catch (error) {
    if (hasCode(error, 'ENOENT')) return { config: {}, revision: 'missing' }
    throw error
  }
  const value: unknown = JSON.parse(contents.replace(/^\uFEFF/, ''))
  const config = object(value, 'project_config.json')
  if (config.jubian_script_id !== undefined) positive(config.jubian_script_id, 'jubian_script_id')
  if (config.project_bible !== undefined) validateBible(object(config.project_bible, 'project_bible'))
  return { config, revision: digest(contents) }
}

/** Validate explicit editor typography without resolving a platform font catalogue. */
function validateDraftStyle(value: JsonValue): void {
  const style = object(value, 'delivery.draft_style')
  for (const section of ['watermark', 'subtitle']) {
    if (style[section] === undefined) continue
    const fields = object(style[section], `delivery.draft_style.${section}`)
    const bounds = section === 'watermark'
      ? [['font_size_ui', 0, 100]] as const
      : [['font_size_ui', 0, 100], ['border_width_ui', 0, 100], ['transform_y', -1, 1]] as const
    for (const [key, minimum, maximum] of bounds) {
      const number = fields[key]
      if (number === undefined) continue
      if (typeof number !== 'number' || !Number.isFinite(number) || number < minimum || number > maximum
        || (key === 'font_size_ui' && number === 0)) {
        throw new Error(`delivery.draft_style.${section}.${key} is outside its finite editor-unit range.`)
      }
    }
    if (section === 'subtitle' && fields.font_family !== undefined) {
      const family = fields.font_family
      if (typeof family !== 'string' || !family.trim() || family.trim().length > 128 || /[\p{Cc}]/u.test(family)) {
        throw new Error('delivery.draft_style.subtitle.font_family requires 1–128 trimmed characters without controls.')
      }
    }
  }
}

/** Validate one complete visual intent, or an explicit empty reset, without resolving fonts. */
function validateSubtitleVisual(value: JsonValue): void {
  const row = object(value, 'delivery.subtitle_visual')
  if (Object.keys(row).length === 0) return
  if (row.schema_version !== 1) throw new Error('delivery.subtitle_visual.schema_version must be 1.')
  for (const [key, maximum, allowZero] of [
    ['reference_width', 16384, false], ['reference_height', 16384, false], ['font_size_px', 16384, false],
    ['outline_px', 100, true], ['center_y_ratio', 1, true], ['max_width_ratio', 1, false],
  ] as const) {
    const number = row[key]
    if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > maximum
      || (!allowZero && number === 0)) throw new Error(`delivery.subtitle_visual.${key} is outside its finite visual range.`)
  }
  if (row.font_family !== undefined && (typeof row.font_family !== 'string' || !row.font_family.trim()
    || row.font_family.trim().length > 128 || /[,\p{Cc}]/u.test(row.font_family))) {
    throw new Error('delivery.subtitle_visual.font_family requires 1–128 trimmed characters without commas or controls.')
  }
}

/** Validate owned numeric, selector and record fields at the durable/model JSON boundary. */
function validateBible(bible: JsonObject): void {
  if (bible.schema_version !== 1) throw new Error('Unsupported project_bible.schema_version; expected 1.')
  positive(bible.revision, 'project_bible.revision')
  for (const key of ['title', 'style', 'aspect_ratio']) if (bible[key] !== undefined) text(bible[key], key)
  // Older bibles carry a creation-time budget record; it is validated but never a spending limit.
  if (bible.initial_budget_cents !== undefined && (typeof bible.initial_budget_cents !== 'number'
    || !Number.isSafeInteger(bible.initial_budget_cents) || bible.initial_budget_cents < 0)) {
    throw new Error('initial_budget_cents must be nonnegative safe integer CNY cents.')
  }
  if (bible.visual_medium !== undefined && bible.visual_medium !== 'animation_3d' && bible.visual_medium !== 'photorealistic') {
    throw new Error('visual_medium must be animation_3d or photorealistic; preserve custom creative guidance in style.')
  }
  const delivery = object(bible.delivery, 'delivery')
  if (Object.hasOwn(delivery, 'require_source_review') && typeof delivery.require_source_review !== 'boolean') {
    throw new Error('delivery.require_source_review must be a boolean.')
  }
  if (delivery.audio !== undefined) {
    const audio = object(delivery.audio, 'delivery.audio')
    if (Object.hasOwn(audio, 'require_music_decision') && typeof audio.require_music_decision !== 'boolean') {
      throw new Error('delivery.audio.require_music_decision must be a boolean.')
    }
  }
  if (delivery.subtitle !== undefined) {
    const subtitle = object(delivery.subtitle, 'delivery.subtitle')
    for (const key of ['require_no_punctuation', 'require_speech_coverage']) {
      if (Object.hasOwn(subtitle, key) && typeof subtitle[key] !== 'boolean') {
        throw new Error(`delivery.subtitle.${key} must be a boolean.`)
      }
    }
  }
  if (delivery.draft_style !== undefined) validateDraftStyle(delivery.draft_style)
  if (delivery.subtitle_visual !== undefined) validateSubtitleVisual(delivery.subtitle_visual)
  for (const key of ['width', 'height', 'fps', 'max_effective_chars_per_shot']) {
    if (delivery[key] !== undefined) positive(delivery[key], `delivery.${key}`)
  }
  for (const key of ['width', 'height', 'fps']) positive(delivery[key], `delivery.${key}`)
  if (Number(delivery.fps) > 240) throw new Error('delivery.fps must not exceed 240.')
  if (typeof delivery.min_bitrate_mbps !== 'number' || !Number.isFinite(delivery.min_bitrate_mbps) || delivery.min_bitrate_mbps <= 0) {
    throw new Error('delivery.min_bitrate_mbps must be positive.')
  }
  if (bible.video !== undefined) {
    const video = object(bible.video, 'video')
    text(video.model_id, 'video.model_id')
    text(video.platform_id, 'video.platform_id')
    text(video.resolution, 'video.resolution')
    if (video.generation_type !== undefined) positive(video.generation_type, 'video.generation_type')
  }
  if (bible.episode_plan !== undefined) {
    const plan = object(bible.episode_plan, 'episode_plan')
    if (plan.mode !== 'flexible' && plan.mode !== 'fixed') throw new Error('episode_plan.mode must be flexible or fixed.')
    if (plan.outline !== undefined) text(plan.outline, 'episode_plan.outline')
    if (plan.episode_count !== undefined) positive(plan.episode_count, 'episode_plan.episode_count')
    if (plan.target_seconds !== undefined && (typeof plan.target_seconds !== 'number' || !Number.isFinite(plan.target_seconds) || plan.target_seconds <= 0)) {
      throw new Error('episode_plan.target_seconds must be positive.')
    }
  }
  const packages = records(bible.package_bindings, 'package_bindings')
  const ids = new Set<string>(), storyboards = new Set<number>()
  for (const row of packages) {
    const id = text(row.package_id, 'package_id'), storyboard = positive(row.storyboard_id, 'storyboard_id')
    if (ids.has(id) || storyboards.has(storyboard)) throw new Error('package_bindings must map unique package and storyboard IDs.')
    ids.add(id); storyboards.add(storyboard)
    if (row.episode_id !== undefined) positive(row.episode_id, 'episode_id')
  }
  const identities = new Set<string>(), names = new Map<string, string>()
  for (const row of records(bible.characters, 'characters')) {
    const id = text(row.character_id, 'character_id')
    if (identities.has(id)) throw new Error('characters must contain unique character IDs.')
    identities.add(id)
    const name = text(row.name, 'characters.name')
    if (row.asset_id !== undefined) positive(row.asset_id, 'characters.asset_id')
    if (row.role_class !== undefined && row.role_class !== 'lead' && row.role_class !== 'important_support'
      && row.role_class !== 'support' && row.role_class !== 'extra') {
      throw new Error('characters.role_class must be lead, important_support, support or extra.')
    }
    if (row.aliases !== undefined && (!Array.isArray(row.aliases) || !row.aliases.every(alias => typeof alias === 'string' && alias.trim()))) {
      throw new Error('characters.aliases must be nonempty text entries.')
    }
    for (const alias of [name, ...Array.isArray(row.aliases) ? row.aliases : []]) {
      const label = text(alias, 'character alias')
      if (names.has(label) && names.get(label) !== id) throw new Error(`Character name or alias is ambiguous: ${label}`)
      names.set(label, id)
    }
    if (row.voice_profile !== undefined) {
      validateVoice(object(row.voice_profile, 'voice_profile'))
    }
    const periods = new Set<string>()
    for (const profile of records(row.voice_profiles, 'voice_profiles')) {
      const period = text(profile.voice_period_id, 'voice_period_id')
      if (periods.has(period)) throw new Error('voice_profiles must contain unique voice_period_id values.')
      periods.add(period)
      if (profile.label !== undefined) text(profile.label, 'voice_profiles.label')
      validateVoice(profile)
    }
  }
  const tasks = new Set<string>()
  for (const row of records(bible.completed_tasks, 'completed_tasks')) {
    const id = text(row.task_id, 'task_id')
    if (tasks.has(id)) throw new Error('completed_tasks must contain unique task IDs.')
    tasks.add(id)
    text(row.kind, 'completed_tasks.kind')
    for (const key of ['package_id', 'result_ref']) if (row[key] !== undefined) text(row[key], key)
  }
  validateBgmFeedback(bible.bgm_feedback)
  for (const row of records(bible.history, 'history')) {
    positive(row.revision, 'history.revision')
    text(row.reason, 'history.reason')
    for (const key of ['changed_fields', 'affected_stages']) {
      if (!Array.isArray(row[key]) || !row[key].every(item => typeof item === 'string')) throw new Error(`history.${key} must be a text array.`)
    }
  }
}

/** Lists of owned records in model input and durable data. */
function records(value: JsonValue | undefined, label: string): JsonObject[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`)
  return value.map(row => object(row, label))
}

/** Append owned immutable records while preserving earlier versions and identities. */
function append(previous: JsonValue | undefined, added: JsonValue, key: string, label: string): JsonObject[] {
  const rows = records(previous, label)
  for (const row of records(added, label)) {
    const existing = rows.find(candidate => candidate[key] === row[key])
    if (existing && JSON.stringify(existing) !== JSON.stringify(row)) {
      throw new Error(`${label} ${display(row[key])} is already bound; preserve its original record.`)
    }
    if (!existing) rows.push(row)
  }
  return rows
}

/** Downstream work made stale by a changed creative or delivery requirement. */
function affected(keys: string[]): string[] {
  const stages = new Set<string>()
  for (const key of keys) {
    if (['style', 'visual_medium', 'aspect_ratio', 'characters'].includes(key)) for (const stage of ['asset_prompts', 'shots_and_matches', 'video_tasks', 'draft', 'export']) stages.add(stage)
    if (key === 'video') for (const stage of ['video_tasks', 'draft', 'export']) stages.add(stage)
    if (key === 'episode_plan') for (const stage of ['episodes', 'shots_and_matches', 'video_tasks', 'draft', 'export']) stages.add(stage)
    if (key === 'delivery') for (const stage of ['shots_and_matches', 'draft', 'export']) stages.add(stage)
    if (key === 'bgm_feedback') for (const stage of ['draft', 'export']) stages.add(stage)
  }
  return [...stages]
}

/** Build a candidate from current data, preserving unrelated legacy fields. */
function candidate(config: JsonObject, initial: JsonObject, changes: JsonObject,
  reason: string, inherited: JsonObject = {}): { config: JsonObject; fields: string[]; stages: string[] } {
  if (!reason.trim()) throw new Error('A project update reason is required.')
  for (const key of Object.keys(changes)) if (!Object.hasOwn(PROJECT_BIBLE_CHANGES, key)) throw new Error(`Unsupported project change: ${key}`)
  const previous = { ...inherited, ...(config.project_bible === undefined ? {} : object(config.project_bible, 'project_bible')) }
  const bible: JsonObject = {
    ...initial, ...previous, schema_version: 1, revision: Number(previous.revision ?? 0) + 1,
  }
  const next: JsonObject = { ...config, project_bible: bible }
  if (changes.jubian_script_id !== undefined) {
    const id = positive(changes.jubian_script_id, 'jubian_script_id')
    if (config.jubian_script_id !== undefined && config.jubian_script_id !== id) throw new Error('Project is already bound to another jubian_script_id.')
    next.jubian_script_id = id
  }
  const legacyDelivery = config.delivery === undefined ? {} : object(config.delivery, 'delivery')
  bible.delivery = { ...object(initial.delivery, 'delivery'), ...legacyDelivery,
    ...(previous.delivery === undefined ? {} : object(previous.delivery, 'delivery')) }
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'jubian_script_id') continue
    if (key === 'delivery' || key === 'episode_plan') {
      const current = bible[key] === undefined ? {} : object(bible[key], key)
      const update = object(value, key)
      const merged = { ...current, ...update }
      if (key === 'delivery') for (const section of ['subtitle', 'audio']) {
        if (update[section] === undefined) continue
        merged[section] = {
          ...(current[section] === undefined ? {} : object(current[section], `delivery.${section}`)),
          ...object(update[section], `delivery.${section}`),
        }
      }
      bible[key] = merged
    }
    else if (key === 'characters') {
      const characters = records(previous.characters, 'characters')
      for (const row of records(value, 'characters')) {
        const existing = characters.find(character => character.character_id === row.character_id)
        if (existing === undefined) characters.push({ ...row, ...(row.voice_profile === undefined ? {} : {
          voice_profile: mergeVoice(undefined, row.voice_profile),
        }), ...(row.voice_profiles === undefined ? {} : { voice_profiles: mergeVoicePeriods(undefined, row.voice_profiles) }) })
        else {
          characters[characters.indexOf(existing)] = { ...existing, ...row, ...(row.voice_profile === undefined ? {} : {
            voice_profile: mergeVoice(existing.voice_profile, row.voice_profile),
          }), ...(row.voice_profiles === undefined ? {} : {
            voice_profiles: mergeVoicePeriods(existing.voice_profiles, row.voice_profiles),
          }) }
        }
      }
      bible[key] = characters
    }
    else if (key === 'package_bindings') bible[key] = append(previous[key], value, 'package_id', key)
    else if (key === 'completed_tasks') bible[key] = append(previous[key], value, 'task_id', key)
    else if (key === 'bgm_feedback') {
      validateBgmFeedback(value)
      bible[key] = append(previous[key], value, 'feedback_id', key)
    }
    else bible[key] = value
  }
  if (changes.episode_plan !== undefined && object(changes.episode_plan, 'episode_plan').mode === undefined && previous.episode_plan === undefined) {
    object(bible.episode_plan, 'episode_plan').mode = 'flexible'
  }
  const fields = Object.keys(changes).filter(key => JSON.stringify(key === 'jubian_script_id' ? config[key] : previous[key])
    !== JSON.stringify(key === 'jubian_script_id' ? next[key] : bible[key]))
  const stages = affected(fields)
  bible.history = [...records(previous.history, 'history'), { revision: Number(bible.revision), reason, changed_fields: fields, affected_stages: stages }]
  const projectDelivery = object(bible.delivery, 'delivery')
  if (projectDelivery.max_effective_chars_per_shot !== undefined) next.delivery = {
    ...legacyDelivery, max_effective_chars_per_shot: projectDelivery.max_effective_chars_per_shot,
  }
  validateBible(bible)
  return { config: next, fields, stages }
}

/** Select portable fields without retaining unknown legacy references. */
function selectedFields(value: JsonObject, fields: readonly string[]): JsonObject {
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields.includes(key)))
}

/** Copy creative settings and local character identities, excluding remote work and media references. */
function migrationSettings(value: JsonObject): JsonObject {
  const selected = selectedFields(value,
    ['title', 'style', 'visual_medium', 'aspect_ratio', 'video', 'delivery', 'episode_plan', 'characters'])
  if (selected.video !== undefined) {
    selected.video = selectedFields(object(selected.video, 'video'), Object.keys(PROJECT_BIBLE_CHANGES.video.properties))
  }
  if (selected.episode_plan !== undefined) {
    selected.episode_plan = selectedFields(object(selected.episode_plan, 'episode_plan'), Object.keys(PROJECT_BIBLE_CHANGES.episode_plan.properties))
  }
  if (selected.delivery !== undefined) {
    const delivery = selectedFields(object(selected.delivery, 'delivery'), Object.keys(PROJECT_BIBLE_CHANGES.delivery.properties))
    if (delivery.audio !== undefined) {
      delivery.audio = selectedFields(object(delivery.audio, 'delivery.audio'), ['master_gain', 'bgm_gain', 'require_music_decision'])
    }
    if (delivery.subtitle !== undefined) {
      delivery.subtitle = selectedFields(object(delivery.subtitle, 'delivery.subtitle'),
        ['font_family', 'font_size_px', 'margin_bottom_px', 'require_no_punctuation', 'require_speech_coverage'])
    }
    if (delivery.subtitle_visual !== undefined) {
      delivery.subtitle_visual = selectedFields(object(delivery.subtitle_visual, 'delivery.subtitle_visual'),
        Object.keys(PROJECT_BIBLE_CHANGES.delivery.properties.subtitle_visual.properties))
    }
    if (delivery.draft_style !== undefined) {
      const draft = selectedFields(object(delivery.draft_style, 'delivery.draft_style'), ['watermark', 'subtitle'])
      for (const section of ['watermark', 'subtitle'] as const) {
        if (draft[section] !== undefined) {
          draft[section] = selectedFields(object(draft[section], `delivery.draft_style.${section}`),
            Object.keys(PROJECT_BIBLE_CHANGES.delivery.properties.draft_style.properties[section].properties))
        }
      }
      delivery.draft_style = draft
    }
    selected.delivery = delivery
  }
  if (selected.characters !== undefined) {
    selected.characters = records(selected.characters, 'characters').map((character) => {
      const row = selectedFields(character, ['character_id', 'name', 'aliases', 'role_class', 'voice_profile', 'voice_profiles'])
      if (row.voice_profile !== undefined) {
        row.voice_profile = selectedFields(object(row.voice_profile, 'voice_profile'), ['description'])
      }
      if (row.voice_profiles !== undefined) {
        row.voice_profiles = records(row.voice_profiles, 'voice_profiles').map(profile =>
          selectedFields(profile, ['voice_period_id', 'label', 'description']))
      }
      return row
    })
  }
  return selected
}

/** Inspect the source and prepare a fresh target without changing either project. */
async function migrationCandidate(root: string, target: { config: JsonObject; revision: string },
  changes: JsonObject, source: ProjectMigrationSource): Promise<{ settings: JsonObject; migration: JsonObject }> {
  const sourceRoot = await projectRoot(source.project_dir)
  if (relative(sourceRoot, root) === '') {
    throw new Error('Project migration requires a different target directory; retain the source project.')
  }
  if (target.revision !== 'missing') throw new Error('Project migration requires a target without project_config.json.')
  if ((await readdir(root)).some(name => name !== '.project-bible.lock')) {
    throw new Error('Project migration requires an empty target directory; retain existing files in their original project.')
  }
  const snapshot = await state(sourceRoot)
  const sourceId = positive(source.script_id, 'migration_from.script_id')
  if (snapshot.config.jubian_script_id !== sourceId) throw new Error('migration_from.script_id differs from the source project binding.')
  const targetId = positive(changes.jubian_script_id, 'changes.jubian_script_id')
  if (sourceId === targetId) throw new Error('Project migration requires a different target jubian_script_id.')
  const { jubian_script_id: _binding, ...creativeChanges } = changes
  const portableChanges = migrationSettings(creativeChanges)
  if (JSON.stringify(portableChanges) !== JSON.stringify(creativeChanges)) {
    throw new Error('Project migration changes must contain only creative settings and local character identities; register target assets and tasks afterward.')
  }
  const legacy = { ...snapshot.config }
  if (legacy.title === undefined && typeof legacy.project_name === 'string') legacy.title = legacy.project_name
  if (legacy.aspect_ratio === undefined && typeof legacy.ratio === 'string') legacy.aspect_ratio = legacy.ratio
  if (legacy.video === undefined && typeof legacy.video_model === 'string' && legacy.video_model.trim()
    && typeof legacy.platform_id === 'string' && legacy.platform_id.trim()
    && typeof legacy.resolution === 'string' && legacy.resolution.trim()) {
    legacy.video = { model_id: legacy.video_model, platform_id: legacy.platform_id, resolution: legacy.resolution }
  }
  const bible = snapshot.config.project_bible === undefined ? {} : object(snapshot.config.project_bible, 'project_bible')
  const inherited = migrationSettings({ ...legacy, ...bible })
  return { settings: inherited, migration: {
    source_project_dir: sourceRoot, source_script_id: sourceId, source_revision: snapshot.revision,
    target_script_id: targetId, inherited_fields: Object.keys(inherited),
    reset_fields: ['remote_asset_and_audio_references', 'package_bindings', 'completed_tasks', 'history', 'budget_authorization'],
  } }
}

/** Pure readable projection; the JSON file remains the only editable source. */
function markdown(config: JsonObject, localOnly = false): string {
  const bible = object(config.project_bible, 'project_bible')
  const delivery = object(bible.delivery, 'delivery')
  const rows = [
    `# ${display(bible.title, '项目圣经')}`, '',
    `版本：${display(bible.revision)}；数据格式：${display(bible.schema_version)}`, '',
    '本文件由 project_config.json 自动生成。请通过 drama_project 预览并更新项目设定。', '',
    `远端项目：${display(config.jubian_script_id, '未绑定')}`, '',
    `风格：${display(bible.style, '待确认')}`, '',
    `交付类型：${display(bible.visual_medium, '未确认；沿用旧版片尾与 AI 水印，请明确记录交付类型')}`, '',
    `生成比例：${display(bible.aspect_ratio, '待确认')}`, '',
    '## 生成与交付', '',
  ]
  if (bible.video !== undefined) {
    const video = object(bible.video, 'video')
    rows.push(`视频模型：${display(video.model_id)}；平台：${display(video.platform_id)}；生成分辨率：${display(video.resolution)}`, '')
  }
  rows.push(`成片：${display(delivery.width)} × ${display(delivery.height)}；${display(delivery.fps)} fps；最低 ${display(delivery.min_bitrate_mbps)} Mbps`, '',
    ...(bible.initial_budget_cents === undefined ? [] : [`预算初始记录：¥${(Number(bible.initial_budget_cents) / 100).toFixed(2)} CNY；初始记录不作为收费上限。`, '']),
    localOnly ? '本地项目未核对费用。绑定项目不授予付费权限。'
      : '当前项目总额度和已花/在途费用通过 drama_project read 或 jubian_budget read 从实际授权账本读取。', '', '## 分集计划', '')
  if (bible.episode_plan !== undefined) rows.push('```json', JSON.stringify(bible.episode_plan, null, 2), '```', '')
  else rows.push('按剧情灵活确定集数、提纲和每集长度。', '')
  for (const [title, key] of [['角色与声音', 'characters'], ['稳定视频包绑定', 'package_bindings'], ['已完成任务', 'completed_tasks'], ['配乐用户反馈', 'bgm_feedback'], ['版本与影响记录', 'history']] as const) {
    rows.push(`## ${title}`, '', '```json', JSON.stringify(bible[key] ?? [], null, 2), '```', '')
  }
  return rows.join('\n')
}

/** Add live authorization data to the model-facing projection without duplicating its editable amount. */
async function withBudget<T extends ProjectBibleResult>(value: T, reader?: ProjectBudgetReader | 'local'): Promise<T> {
  const selected = value.status === 'preview' ? value.proposed : value.config
  if (selected.jubian_script_id === undefined) return { ...value, budget: { status: 'unbound' } }
  if (!reader || reader === 'local') return { ...value, budget: { status: 'unavailable' } }
  const budget = await reader.read(positive(selected.jubian_script_id, 'jubian_script_id'))
  const limit = budget.limit_cents !== null ? `¥${(budget.limit_cents / 100).toFixed(2)} ${budget.unit}`
    : budget.source === 'uncapped' ? '不设上限' : '未授权'
  const live = `当前总额度：${limit}；已花 ¥${(budget.settled_cents / 100).toFixed(2)}；在途 ¥${(budget.reserved_cents / 100).toFixed(2)}。\n`
  return { ...value, budget: { status: 'ready', ...budget },
    ...(selected.project_bible === undefined ? {} : { markdown: `${markdown(selected)}\n${live}` }) }
}

/** Shared bounded result fields; full JSON is returned only on an explicit read or preview. */
function result(root: string, snapshot: { config: JsonObject; revision: string }, initial: ProjectDefaults): ProjectBibleResult {
  return { status: snapshot.config.project_bible === undefined ? 'unconfigured' : 'ready',
    project_dir: root, config_path: join(root, 'project_config.json'), bible_path: join(root, 'project-bible.md'),
    expected_revision: snapshot.revision, preview_fingerprint: '', config: snapshot.config,
    proposed: {}, affected_stages: [], defaults: initial }
}

/**
 * Read authoritative project settings and current Settings defaults without creating files.
 * @param settings - Provider owning the drama namespace.
 * @param directory - Existing absolute project directory with no link ancestors.
 * @param budget - Optional live reader shared with the actual Jubian authorization.
 * @returns Current config, file revision and defaults; missing bible returns unconfigured.
 */
export async function readProjectBible(settings: SettingsForms, directory: string,
  budget?: ProjectBudgetReader): Promise<ProjectBibleResult> {
  const root = await projectRoot(directory)
  return await withBudget(result(root, await state(root), defaults(settings)), budget)
}

/**
 * Preview a project update, its readable projection and downstream impact without writing.
 * Model support must be checked through the existing Jubian catalogue and preparation tools.
 * @param settings - Provider supplying first-project delivery defaults.
 * @param directory - Existing absolute project directory.
 * @param changes - Confirmed fields to merge; optional mappings and completed tasks append.
 * @param reason - User-visible reason preserved in revision history.
 * @param budget - Optional live reader for Jubian authorization. Local-only hosts pass `local` to omit ledger instructions.
 * @param migrationFrom - Explicit source for initializing a different empty target directory.
 * @returns Candidate config, expected revision, preview fingerprint and affected stages.
 */
export async function previewProjectBible(settings: SettingsForms, directory: string,
  changes: JsonObject, reason: string, budget?: ProjectBudgetReader | 'local',
  migrationFrom?: ProjectMigrationSource): Promise<ProjectBibleResult & { changed_fields: string[] }> {
  const root = await projectRoot(directory), snapshot = await state(root), initial = defaults(settings)
  const migration = migrationFrom === undefined ? undefined : await migrationCandidate(root, snapshot, changes, migrationFrom)
  const proposed = candidate(snapshot.config, initial, changes, reason, migration?.settings)
  const fingerprint = digest(JSON.stringify({ root, revision: snapshot.revision, config: proposed.config,
    ...(migration === undefined ? {} : { migration: migration.migration }) }))
  return await withBudget({ ...result(root, snapshot, initial), status: 'preview', proposed: proposed.config,
    preview_fingerprint: fingerprint, changed_fields: proposed.fields, affected_stages: proposed.stages,
    ...(migration === undefined ? {} : { migration: migration.migration }),
    markdown: markdown(proposed.config, budget === 'local') }, budget)
}

/** For an official binding, recheck local revocation at every rename attempt, including Windows retries. */
async function atomic(path: string, content: string, beforeCommit?: () => void): Promise<void> {
  await plainFile(path)
  if (!beforeCommit) {
    await writeFileAtomic(path, content, { mode: 0o600 })
    return
  }
  beforeCommit()
  const temporary = `${path}.${randomUUID()}.tmp`
  const file = await open(temporary, 'wx', 0o600)
  try {
    try { await file.writeFile(content, 'utf8') } finally { await file.close() }
    await renameAtomicTemp(temporary, path, () => {
      beforeCommit()
      return Promise.resolve()
    })
  } catch (error) {
    await unlink(temporary)
    throw error
  }
}

/**
 * Commit a reviewed update under exclusive project writer locks and exact file revisions.
 * JSON commits atomically before its derived Markdown; a Markdown failure reports the committed revision.
 * Migration holds both source and target writer locks and publishes only in the empty target.
 * @param settings - Provider supplying current first-project defaults.
 * @param directory - Existing absolute project directory.
 * @param changes - Same changes used by the preview.
 * @param reason - Same reason used by the preview.
 * @param expectedRevision - Exact revision returned by read or preview; missing creates a new config.
 * @param previewFingerprint - Fingerprint of the unchanged reviewed preview.
 * @param signal - Optional caller cancellation; observed before the commit starts.
 * @param budget - Optional live reader for Jubian authorization. Local-only hosts pass `local` to omit ledger instructions.
 * @param migrationFrom - Same explicit source used by the reviewed migration preview.
 * @param beforeCommit - Optional binding check before publishing the authoritative JSON. Ordinary edits use the local revision only.
 * @returns Saved config and new revision, preserving completed records and prior versions.
 */
export async function updateProjectBible(settings: SettingsForms, directory: string, changes: JsonObject, reason: string,
  expectedRevision: string, previewFingerprint: string, signal?: AbortSignal, budget?: ProjectBudgetReader | 'local',
  migrationFrom?: ProjectMigrationSource, beforeCommit?: () => void): Promise<ProjectBibleResult> {
  const root = await projectRoot(directory)
  const directories = [root]
  if (migrationFrom !== undefined) {
    const sourceRoot = await projectRoot(migrationFrom.project_dir)
    if (relative(sourceRoot, root) !== '') directories.push(sourceRoot)
  }
  const locks: { handle: Awaited<ReturnType<typeof open>>; path: string }[] = []
  try {
    for (const selected of directories) {
      signal?.throwIfAborted()
      const path = join(selected, '.project-bible.lock')
      await plainFile(path)
      try { locks.push({ handle: await open(path, 'wx', 0o600), path }) } catch (error) {
        if (hasCode(error, 'EEXIST')) throw new Error('Another project bible update holds .project-bible.lock; inspect that writer before removing an abandoned lock.')
        throw error
      }
    }
    const preview = await previewProjectBible(settings, root, changes, reason, undefined, migrationFrom)
    if (preview.expected_revision !== expectedRevision) throw new Error('Project file revision changed; read and preview again.')
    if (preview.preview_fingerprint !== previewFingerprint) throw new Error('Preview changed; preview the same changes and Settings again.')
    const configPath = join(root, 'project_config.json'), biblePath = join(root, 'project-bible.md')
    await plainFile(configPath)
    await plainFile(biblePath)
    signal?.throwIfAborted()
    const contents = `${JSON.stringify(preview.proposed, null, 2)}\n`
    await atomic(configPath, contents, beforeCommit)
    try { await atomic(biblePath, markdown(preview.proposed, budget === 'local')) } catch (error) {
      throw new Error(`Project JSON committed at revision ${digest(contents)}, but rendering project-bible.md failed. Read current config before retrying.`, { cause: error })
    }
    return await withBudget({ ...result(root, { config: preview.proposed, revision: digest(contents) }, defaults(settings)),
      status: 'ready', affected_stages: preview.affected_stages, changed_fields: preview.changed_fields,
      ...(preview.migration === undefined ? {} : { migration: preview.migration }) }, budget)
  } finally {
    await Promise.all(locks.map(async ({ handle, path }) => {
      try { await handle.close() } finally { await unlink(path) }
    }))
  }
}
