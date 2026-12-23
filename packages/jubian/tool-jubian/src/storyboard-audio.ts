/** Frozen, free audio-reference updates on existing storyboard cards with verified readback. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { open, readFile, realpath, stat, unlink } from 'node:fs/promises'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import type { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { normalizedPrompt, referenceAudioUrls, stableJson, stableSha256, storyboardMaterials, validateAudioMaterial } from '@deepseek-ai/dsh-jubian-api'
import { atomicWriteJson, positiveInteger, validateProjectBinding } from './native.ts'
import { readPreparedJson } from './prepared-file.ts'
import { bodyHash, need, requireKey, writeUnderLedger } from './write.ts'
import { assertAudioNotHeld, sameAudioSource } from './audio-source.ts'
import { getAudioAsset } from './audio-asset-read.ts'
import { assertNoAudioDeletion } from './audio-operation-lock.ts'
import { corroborateAudioMetadata, referenceAudioWarnings } from './audio-readback.ts'
import { hasPromptSpeech, speakingVoices } from './video-voice-continuity.ts'

type Row = Record<string, unknown>
const BOARD_FIELDS = ['id', 'scriptId', 'episodeId', 'episodeCount', 'scriptName', 'storyboardName', 'sortOrder'] as const
const MATERIAL_FIELDS = ['assetId', 'materialAssetId', 'materialType', 'materialUrl', 'fileName', 'materialName', 'materialKey', 'sortOrder', 'audioDuration'] as const

/** Schema-validated tool arguments for a complete audio-list replacement on one existing card. */
export interface StoryboardAudioArgs {
  /** Preview or apply the reviewed audio replacement. */
  method: string
  /** Existing project directory bound to script_id. */
  project_dir?: string
  /** Existing remote project ID. */
  script_id?: number
  /** Existing remote storyboard ID; no card is created. */
  storyboard_id?: number
  /** Ordered audio rows; already adopted voices may be inspected without a period. [] removes all audio. */
  audio_references?: Row[]
  /** Complete updated prompt retaining the original image markers and their order. */
  prompt?: string
  /** Canonical project-bound preview path returned by audio_preview. */
  preview_path?: string
  /** Exact reviewed audio-preview fingerprint. */
  expected_fingerprint?: string
  /** Same preview fingerprint; a claimed key never sends another PUT. */
  idempotency_key?: string
}

interface AudioBinding {
  asset_id: number
  material_key: string
  url: string
  character_id?: string
  voice_period_id?: string
  voice_profile_fingerprint?: string
}
interface AudioPlan {
  version: 1
  operation: 'storyboard_audio'
  script_id: number
  storyboard_id: number
  audio_references: Row[]
  audio_asset_bindings: AudioBinding[]
  prompt: string
  before_snapshot: Row
  after_snapshot: Row
  request_hash: string
  fingerprint: string
}

function refuse(detail: string): never { throw new JubianError('CONTRACT_CHANGED', detail) }
function invalid(detail: string): never { throw new JubianError('INVALID_ARGUMENT', detail) }
function object(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse('Expected a JSON object')
  return value as Row
}
function configOf(board: Row): Row {
  if (typeof board.modelConfig !== 'string') return object(board.modelConfig)
  try { return object(JSON.parse(board.modelConfig)) }
  catch (error) { return refuse(error instanceof JubianError ? error.message : 'Invalid modelConfig JSON') }
}
function materials(value: unknown): Row[] {
  let parsed = value
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value) }
    catch (_error) { return refuse('Invalid material-list JSON') }
  }
  if (!Array.isArray(parsed)) return refuse('Expected a material list')
  return parsed.map(object)
}
function markers(prompt: string): { name: string; key: string }[] {
  const seen = new Set<string>()
  return [...normalizedPrompt(prompt).matchAll(/@\[([^\]]+)\]\(([^()\s]+)\)/g)]
    .map(match => ({ name: String(match[1]), key: String(match[2]) }))
    .filter(marker => !seen.has(marker.key) && Boolean(seen.add(marker.key)))
}
function materialSnapshot(rows: Row[], expected?: Row[]): Row[] {
  return rows.map((row, index) => Object.fromEntries(MATERIAL_FIELDS
    .filter(field => Object.hasOwn(expected?.[index] ?? row, field))
    .map(field => [field, row[field] ?? null])))
}
function readbackSnapshot(board: Row, expected: Row): Row {
  const result = snapshot(board, expected)
  const modelRows = materials(object(result.modelConfig).materialList)
  const expectedRows = materials(expected.storyboardMaterialList)
  const liveRows = storyboardMaterials(board).materials
  const expectedModels = materials(object(expected.modelConfig).materialList)
  const exactLegacyNames = expectedRows.some(row => row.materialType === 'audio' && row.materialName != null)
  result.storyboardMaterialList = materials(result.storyboardMaterialList).map((row, index) => {
    const expectedModel = expectedModels.find(candidate => candidate.materialType === 'audio'
      && candidate.materialKey === row.materialKey && candidate.materialUrl === row.materialUrl)
    const actualName = liveRows[index]?.materialName
    const normalized = exactLegacyNames ? row : corroborateAudioMetadata(row, expectedRows[index], modelRows)
    if (row.materialType === 'audio' && expectedRows[index]?.materialName === undefined
      && expectedModel?.materialName != null && actualName != null && actualName !== expectedModel.materialName) {
      return { ...normalized, materialName: actualName }
    }
    return normalized
  })
  return result
}
async function verifyBindings(client: JubianClient, scriptId: number, bindings: AudioBinding[],
  warnings: Set<string>, preview?: { audio: Row[]; prompt: string }): Promise<void> {
  for (const binding of bindings) {
    const asset = await getAudioAsset(client, scriptId, binding.asset_id)
    if (asset === null || !sameAudioSource(asset.url, binding.url)) refuse('Audio asset is missing or its URL differs from the reviewed reference')
    const material = preview?.audio.find(row => row.materialKey === binding.material_key)
    if (preview && material && material.fileName === undefined) {
      const label = markers(preview.prompt).find(marker => marker.key === binding.material_key)?.name
      if (!label || label.trim() !== label || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label)
        || asset.liveness !== 'active' || asset.url !== binding.url || asset.name !== label || asset.character_id !== undefined) {
        invalid('New audio references require a nonempty fileName or materialName')
      }
      material.fileName = label
    }
    if (asset.url !== binding.url) {
      warnings.add('音频链接签名已更新，已核对同项目音频 ID、资源路径及内容参数。')
      if (material && asset.url !== null) {
        binding.url = asset.url
        material.materialUrl = asset.url
      }
    }
    if (asset.liveness === undefined) warnings.add('音频详情缺少删除标记，本次按原项目、音频 ID 及媒体 URL 继续；共享声线仍核对角色和时期。')
    if (asset.liveness === 'deleted' || asset.liveness === 'unknown') {
      refuse('Only this storyboard audio binding is pending: deleted or unconfirmed voice asset; continue independent work without saving this card')
    }
    if (asset.character_id !== undefined && binding.character_id === undefined) {
      invalid('Shared character voice requires character_id and voice_period_id; adopt its approved project voice before previewing, do not remove identity fields')
    }
    if (binding.character_id !== undefined && asset.character_id !== undefined
      && (asset.character_id !== binding.character_id || asset.voice_period_id !== binding.voice_period_id)) {
      refuse('Remote voice slot differs from the requested character or life period')
    }
  }
}
function localObject(value: unknown, field: string): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`Project voice configuration ${field} must be a JSON object; adopt the approved character voice, then preview again`)
  return value as Row
}
async function projectCharacters(root: string, scriptId: number, required: boolean): Promise<Row[]> {
  let value: unknown
  try { value = JSON.parse((await readFile(join(root, 'project_config.json'), 'utf8')).replace(/^\uFEFF/, '')) }
  catch (_error) { return invalid('Cannot read current project voice identities from project_config.json') }
  const config = localObject(value, 'project_config.json')
  if (positiveInteger(config.jubian_script_id) !== scriptId) invalid('Project voice identity belongs to another project')
  if (config.project_bible === undefined && !required) return []
  const bible = localObject(config.project_bible, 'project_bible')
  if (bible.characters === undefined && !required) return []
  if (!Array.isArray(bible.characters)) invalid('Project voice identities are not configured: adopt the approved audio asset for the character and life period in project_config.json project_bible.characters, then preview again')
  return bible.characters.map(row => localObject(row, 'project_bible.characters[]'))
}
async function verifyIdentityDeclarations(root: string, scriptId: number, audio: Row[], bindings: AudioBinding[]): Promise<void> {
  const characters = await projectCharacters(root, scriptId, false)
  for (const row of audio) {
    const binding = bindings.find(candidate => candidate.material_key === row.materialKey)
    for (const character of characters) {
      const profiles = character.voice_profiles === undefined ? [] : materials(character.voice_profiles)
      for (const profile of profiles) {
        if (!sameAudioSource(profile.reference_audio, row.materialUrl)
          && (binding === undefined || profile.reference_audio_asset_id !== binding.asset_id)) continue
        if (binding === undefined || binding.character_id !== character.character_id
          || binding.voice_period_id !== profile.voice_period_id) {
          invalid('Adopted character voice requires its exact audio_asset_id, character_id and configured voice_period_id; '
            + 'do not remove identity fields to use a legacy reference')
        }
      }
    }
  }
}
function identityText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) invalid(`${field} must be a nonempty stable ID`)
  return value
}
async function readVoiceProfile(root: string, scriptId: number, binding: AudioBinding): Promise<Row> {
  const characters = (await projectCharacters(root, scriptId, true)).filter(row => row.character_id === binding.character_id)
  if (characters.length !== 1) refuse('Voice reference requires one exact stable character identity')
  const character = object(characters[0])
  const periods = character.voice_profiles === undefined ? [] : materials(character.voice_profiles)
  let profile: Row
  if (periods.length) {
    if (binding.voice_period_id === undefined) refuse('Phased character voice requires voice_period_id; no default voice fallback')
    const selected = periods.filter(row => row.voice_period_id === binding.voice_period_id)
    if (selected.length !== 1) refuse('Voice period is missing or ambiguous; no child/adult voice fallback')
    profile = object(selected[0])
  } else {
    if (binding.voice_period_id !== undefined) refuse('Voice period is not configured; no legacy voice fallback')
    profile = localObject(character.voice_profile, 'voice_profile')
  }
  if (profile.reference_audio_asset_id !== binding.asset_id || !sameAudioSource(profile.reference_audio, binding.url)) {
    refuse('Audio asset ID and URL differ from the current character voice period')
  }
  return profile
}
function voiceFingerprint(profile: Row, binding: AudioBinding): string {
  return stableSha256({ ...profile, reference_audio: binding.url })
}
async function verifyVoiceIdentities(root: string, scriptId: number, bindings: AudioBinding[]): Promise<void> {
  for (const binding of bindings) {
    if (binding.character_id !== undefined
      && voiceFingerprint(await readVoiceProfile(root, scriptId, binding), binding) !== binding.voice_profile_fingerprint) {
      refuse('Character voice period changed since audio preview; preview again')
    }
  }
}
async function audioReferences(client: JubianClient, root: string, scriptId: number, input: Row[], prompt?: string): Promise<{
  audio: Row[]
  bindings: AudioBinding[]
  warnings: Set<string>
}> {
  for (const row of input) validateAudioMaterial(row)
  for (const row of input) assertAudioNotHeld(row.materialUrl)
  referenceAudioUrls(input)
  const bindings: AudioBinding[] = []
  const audio = input.map((row) => {
    const { audio_asset_id: assetId, character_id: characterId, voice_period_id: periodId, ...material } = row
    if (assetId === undefined || material.fileName !== undefined || material.materialName !== undefined) {
      material.fileName = typeof material.fileName === 'string' && material.fileName.trim() ? material.fileName
        : typeof material.materialName === 'string' && material.materialName.trim() ? material.materialName
          : invalid('New audio references require a nonempty fileName or materialName')
    }
    if (characterId !== undefined || periodId !== undefined) {
      identityText(characterId, 'character_id')
      if (assetId === undefined) invalid('Character voice references require audio_asset_id')
    }
    if (assetId !== undefined) bindings.push({ asset_id: positiveInteger(assetId),
      material_key: String(material.materialKey), url: String(material.materialUrl),
      ...(characterId === undefined ? {} : { character_id: identityText(characterId, 'character_id') }),
      ...(periodId === undefined ? {} : { voice_period_id: identityText(periodId, 'voice_period_id') }) })
    return material
  })
  const warnings = new Set<string>()
  const profiles = new Map<AudioBinding, Row>()
  for (const binding of bindings) {
    if (binding.character_id !== undefined) profiles.set(binding, await readVoiceProfile(root, scriptId, binding))
  }
  await verifyBindings(client, scriptId, bindings, warnings, prompt === undefined ? undefined : { audio, prompt })
  for (const [binding, profile] of profiles) {
    if (profile.reference_audio !== binding.url) warnings.add('角色时期的参考音频与当前 URL 仅签名不同，已核对同一资产。')
    binding.voice_profile_fingerprint = voiceFingerprint(profile, binding)
  }
  await verifyIdentityDeclarations(root, scriptId, audio, bindings)
  await verifyVoiceIdentities(root, scriptId, bindings)
  return { audio, bindings, warnings }
}
function snapshot(board: Row, expected?: Row): Row {
  const config = configOf(board)
  const expectedConfig = expected === undefined ? undefined : object(expected.modelConfig)
  const keys = expectedConfig === undefined ? Object.keys(config) : Object.keys(expectedConfig)
  const selected = Object.fromEntries(keys.map(key => [key, key === 'materialList'
    ? materialSnapshot(materials(config[key]), expectedConfig === undefined ? undefined : materials(expectedConfig[key]))
    : config[key] ?? null]))
  return { ...Object.fromEntries(BOARD_FIELDS.filter(field => Object.hasOwn(expected ?? board, field))
    .map(field => [field, board[field] ?? null])), modelConfig: selected,
  storyboardMaterialList: materialSnapshot(storyboardMaterials(board).materials,
    expected === undefined ? undefined : materials(expected.storyboardMaterialList)) }
}
async function readBoard(client: JubianClient, scriptId: number, storyboardId: number): Promise<Row> {
  const board = object((await client.request({ method: 'GET', path: `/aigc/storyboard/${storyboardId}` })).data)
  if (positiveInteger(board.id) !== storyboardId || positiveInteger(board.scriptId) !== scriptId) refuse('Storyboard identity mismatch')
  return board
}

function voiceFactConflict(reason: string): never {
  return refuse(`只读声线核对未通过：${reason}。未保存分镜；只核对当前卡的声线和实际使用时期，不需要手填内部 ID`)
}

async function projectEvidenceFile(root: string, file: string): Promise<string> {
  const path = await realpath(resolve(root, file)).catch(() => voiceFactConflict('项目内的原样本记录或原文件已不存在'))
  const local = relative(root, path)
  if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) {
    voiceFactConflict('原样本不在同一项目')
  }
  if (!(await stat(path).catch(() => voiceFactConflict('无法读取项目内的原样本文件'))).isFile()) {
    voiceFactConflict('原样本来源不是项目内的普通文件')
  }
  return path
}

async function verifyApprovedSample(root: string, scriptId: number, characterId: string, profile: Row) {
  const path = await projectEvidenceFile(root, 'audio/voice-references/manifest.json')
  const read = () => readFile(path, 'utf8').catch(() => voiceFactConflict('无法读取项目的正式样本记录'))
  const before = await read()
  let raw: unknown
  try { raw = JSON.parse(before.replace(/^\uFEFF/u, '')) }
  catch { return voiceFactConflict('正式样本记录无效') }
  const manifest = object(raw)
  if (manifest.script_id !== undefined && manifest.script_id !== scriptId) voiceFactConflict('样本记录属于另一项目')
  if (!Array.isArray(manifest.samples)) voiceFactConflict('正式样本清单不可核实')
  const candidates = materials(manifest.samples).filter(row => row.asset_id === profile.reference_audio_asset_id
    || sameAudioSource(row.url, profile.reference_audio))
  const [sample, duplicate] = candidates
  if (!sample || duplicate || sample.status !== 'approved'
    || sample.script_id !== undefined && sample.script_id !== scriptId || sample.character_id !== characterId
    || sample.voice_period_id !== profile.voice_period_id || sample.asset_id !== profile.reference_audio_asset_id
    || sample.url !== profile.reference_audio || sample.duration_seconds !== profile.reference_audio_duration_seconds
    || typeof sample.sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(sample.sha256) || sample.sha256 !== profile.reference_audio_sha256) {
    voiceFactConflict('原卡时期、正式采用样本或音频版本不一致，或仍有多个候选')
  }
  if (typeof sample.source_path !== 'string' || !sample.source_path.trim()
    || typeof sample.source_sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(sample.source_sha256)
    || typeof sample.start_seconds !== 'number' || !Number.isFinite(sample.start_seconds) || sample.start_seconds < 0) {
    voiceFactConflict('正式样本缺少原录音来源或裁切位置')
  }
  const sourcePath = sample.source_path
  const digest = sample.source_sha256.toLowerCase()
  const source = await projectEvidenceFile(root, sourcePath)
  return async () => {
    const hash = createHash('sha256')
    try {
      for await (const bytes of createReadStream(source) as AsyncIterable<Buffer>) hash.update(bytes)
    } catch { return voiceFactConflict('无法核对原样本的来源文件') }
    if (hash.digest('hex') !== digest) voiceFactConflict('原样本来源已变化')
    if (await projectEvidenceFile(root, 'audio/voice-references/manifest.json') !== path || await read() !== before
      || await projectEvidenceFile(root, sourcePath) !== source) voiceFactConflict('原样本记录在核对时有变更')
  }
}

function exactVoiceProfile(characters: Row[], selected: Row, assetId: number, url: string): Row {
  const candidates = characters.flatMap((character) => {
    const phases = character.voice_profiles === undefined ? [] : materials(character.voice_profiles)
    const profiles = phases.length || character.voice_profile === undefined
      ? phases : [localObject(character.voice_profile, 'voice_profile')]
    return profiles.filter(profile => profile.reference_audio_asset_id === assetId || sameAudioSource(profile.reference_audio, url))
      .map(profile => ({ character, profile }))
  })
  const [candidate, duplicate] = candidates
  if (!candidate || duplicate || candidate.character !== selected || candidate.profile.reference_audio_asset_id !== assetId
    || candidate.profile.reference_audio !== url) voiceFactConflict('音频无法唯一对应到当前角色已采用的时期')
  const period = identityText(candidate.profile.voice_period_id, 'voice_period_id')
  if (materials(selected.voice_profiles).filter(profile => profile.voice_period_id === period).length !== 1) {
    voiceFactConflict('角色配置中有多个相同的时期')
  }
  return candidate.profile
}

function assertSingleVoiceCue(board: Row, config: Row, prompt: string, characters: Row[], character: Row, period: string) {
  const keys = new Set([`character:${String(character.character_id)}/${period}`])
  const face = String(character.asset_id)
  if (/^[1-9]\d*$/u.test(face)) keys.add(`asset:${face}/${period}`)
  const cues = (value: string) => speakingVoices({
    payload: { ...board, modelConfig: JSON.stringify({ ...config, prompt: value }) },
  }, characters)
  const speakers = cues(prompt)
  if (speakers.length > 1 || speakers.some(speaker => speaker.status !== 'bound' || !keys.has(speaker.slot))
    || prompt.split(/\r?\n/u).some(line => hasPromptSpeech(line) && !cues(line).length)) {
    voiceFactConflict('本卡有多个说话人或未核实的对白角色；请确认该段对白由哪个角色、哪个时期发声')
  }
}

async function existingVoiceFacts(client: JubianClient, root: string, scriptId: number, board: Row,
  request: Row[], revisedPrompt?: string): Promise<Row | undefined> {
  const [input, extra] = request
  if (!input || extra || input.character_id === undefined || input.audio_asset_id === undefined
    || input.voice_period_id !== undefined) return
  const config = configOf(board)
  const saved = storyboardMaterials(board).materials.filter(row => row.materialType === 'audio')
  if (!saved.length) return
  const characters = await projectCharacters(root, scriptId, false)
  const [character, duplicate] = characters.filter(row => row.character_id === input.character_id)
  if (!character || duplicate || !Array.isArray(character.voice_profiles) || !character.voice_profiles.length) return
  const characterId = identityText(input.character_id, 'character_id')
  const assetId = positiveInteger(input.audio_asset_id)
  const url = String(input.materialUrl)
  const liveUrl = URL.parse(url)
  if (!liveUrl || liveUrl.protocol !== 'https:' || liveUrl.username || liveUrl.password || liveUrl.hash
    || [...liveUrl.searchParams.keys()].some(key => /expires|signature|token|^x-amz-|^x-oss-/iu.test(key))) {
    voiceFactConflict('音频地址不是可核实的固定来源，或使用了有时效的签名链接')
  }
  validateAudioMaterial(input)
  assertAudioNotHeld(url)
  const model = materials(config.materialList).filter(row => row.materialType === 'audio')
  const [savedVoice] = saved
  const [modelVoice] = model
  if (saved.length !== 1 || model.length !== 1 || !savedVoice || !modelVoice
    || [savedVoice, modelVoice].some(row => row.materialKey !== input.materialKey || row.materialUrl !== url
      || row.materialAssetId !== assetId && row.materialAssetId !== String(assetId) || row.sortOrder !== input.sortOrder)) {
    voiceFactConflict('当前卡的分镜引用和模型引用不是同一条已绑定音频')
  }
  if (typeof config.prompt !== 'string' || revisedPrompt !== undefined && revisedPrompt !== config.prompt) {
    voiceFactConflict('本次对白或场次有改动，不能沿用原卡已有时期')
  }
  const profile = exactVoiceProfile(characters, character, assetId, url)
  const period = identityText(profile.voice_period_id, 'voice_period_id')
  const duration = profile.reference_audio_duration_seconds
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > 15
    || savedVoice.audioDuration !== duration || modelVoice.audioDuration !== duration
    || input.audioDuration !== undefined && input.audioDuration !== duration) voiceFactConflict('已采用音频的来源时长不一致')
  assertSingleVoiceCue(board, config, config.prompt, characters, character, period)
  const canonicalRoot = await realpath(root)
  await assertNoAudioDeletion(canonicalRoot)
  const recheckSample = await verifyApprovedSample(canonicalRoot, scriptId, characterId, profile)
  const asset = await getAudioAsset(client, scriptId, assetId)
  if (asset?.liveness !== 'active' || asset.url !== url || asset.character_id !== characterId
    || asset.voice_period_id !== period) voiceFactConflict('平台音频不是当前项目中仍有效且时期一致的原资产')
  const current = await readBoard(client, scriptId, positiveInteger(board.id))
  await recheckSample()
  if (stableSha256(snapshot(current)) !== stableSha256(snapshot(board))
    || stableSha256(await projectCharacters(canonicalRoot, scriptId, true)) !== stableSha256(characters)) {
    voiceFactConflict('核对期间原卡或项目角色配置有变更')
  }
  await assertNoAudioDeletion(canonicalRoot)
  return { status: 'existing_voice_verified', read_only: true, paid_requests: 0, remote_writes: 0, local_writes: 0,
    script_id: scriptId, storyboard_id: board.id,
    voice_reference: { audio_asset_id: assetId, character_id: characterId, voice_period_id: period, material_key: input.materialKey },
    next: '此卡的现有参考声线已核实，无需重新绑定。此结果不是试听确认，也不能应用或付费。' }
}

function payload(board: Row, audio: Row[], bindings: AudioBinding[], prompt: string): Row {
  referenceAudioUrls(audio)
  for (const row of audio) {
    if (typeof row.fileName !== 'string' || !row.fileName.trim()) {
      invalid('Audio preview needs a nonempty persisted fileName; preview again')
    }
  }
  const current = storyboardMaterials(board)
  const config = configOf(board)
  if (typeof config.prompt !== 'string' || !prompt.trim()) invalid('A complete audio-edit prompt is required')
  const configMaterials = config.materialList === undefined ? current.materials : materials(config.materialList)
  const saved = [...current.materials, ...configMaterials]
  const imageKeys = new Set(saved.filter(row => row.materialType !== 'audio').map(row => row.materialKey))
  const oldAudioKeys = new Set(saved.filter(row => row.materialType === 'audio').map(row => row.materialKey))
  const keys = audio.map(row => row.materialKey)
  if (new Set(keys).size !== keys.length || keys.some(key => imageKeys.has(key))) invalid('Audio material keys must be unique and separate from image keys')
  const audioLabels = new Map<string, string>()
  for (const match of normalizedPrompt(prompt).matchAll(/@\[([^\]]*)\]\(([^()\s]+)\)/g)) {
    const name = String(match[1]), key = String(match[2])
    if (!name.trim() || (keys.includes(key) && audioLabels.has(key) && audioLabels.get(key) !== name)) {
      invalid('Audio prompt labels must be nonempty and consistent for each audio key')
    }
    if (keys.includes(key)) audioLabels.set(key, name)
  }
  const newMarkers = markers(prompt)
  const verifiedKeys = new Set(bindings.map(binding => binding.material_key))
  // The provider can save a prompt before saving its voice selection. Only the
  // same reviewed marker may be repaired this way, and saved image evidence wins.
  const oldImages = markers(config.prompt).filter(marker => imageKeys.has(marker.key)
    || (!oldAudioKeys.has(marker.key) && !(verifiedKeys.has(marker.key)
      && newMarkers.some(next => next.key === marker.key && next.name === marker.name))))
  const newImages = newMarkers.filter(marker => !keys.includes(marker.key))
  if (stableJson(oldImages) !== stableJson(newImages)) {
    const mismatch = oldImages.findIndex((marker, index) => marker.key !== newImages[index]?.key || marker.name !== newImages[index].name)
    const index = mismatch === -1 ? oldImages.length : mismatch
    invalid(`Audio edits must preserve image marker names, keys and order (first mismatch: ${oldImages[index]?.key ?? 'none'} → ${newImages[index]?.key ?? 'none'}). To repair a dangling voice marker, retain its name and key and supply its verified audio_asset_id.`)
  }
  if (stableJson(newMarkers.filter(marker => keys.includes(marker.key)).map(marker => marker.key)) !== stableJson(keys)) {
    invalid('Audio prompt markers must match the final audio keys in order')
  }
  const selected = [...current.materials.filter(row => row.materialType !== 'audio'), ...audio.map((material) => {
    const row = { ...material }
    delete row.materialName
    return row
  })]
  const modelImages = configMaterials.filter(row => row.materialType !== 'audio')
  const nextConfig = { ...config, prompt, materialList: [...modelImages, ...audio] }
  return { ...board, isGenerate: 0,
    modelConfig: typeof board.modelConfig === 'string' ? JSON.stringify(nextConfig) : nextConfig,
    storyboardMaterialList: current.serialized ? JSON.stringify(selected) : selected }
}
function planOf(board: Row, audio: Row[], bindings: AudioBinding[], prompt: string): AudioPlan {
  const body = payload(board, audio, bindings, prompt)
  const plan = { version: 1, operation: 'storyboard_audio', script_id: positiveInteger(board.scriptId),
    storyboard_id: positiveInteger(board.id), audio_references: audio, audio_asset_bindings: bindings, prompt,
    before_snapshot: snapshot(board), after_snapshot: snapshot(body), request_hash: bodyHash(body) } as const
  return { ...plan, fingerprint: stableSha256(plan) }
}
function parsePlan(value: unknown): AudioPlan {
  const raw = object(value)
  if (raw.version !== 1 || raw.operation !== 'storyboard_audio' || typeof raw.prompt !== 'string'
    || typeof raw.request_hash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(raw.request_hash)) refuse('Invalid storyboard audio preview')
  const audio = materials(raw.audio_references)
  for (const row of audio) {
    if (['audio_asset_id', 'character_id', 'voice_period_id'].some(field => Object.hasOwn(row, field))) {
      refuse('Frozen provider audio rows must omit local identity fields')
    }
    validateAudioMaterial(row)
  }
  referenceAudioUrls(audio)
  if (!Array.isArray(raw.audio_asset_bindings)) refuse('Invalid audio asset bindings')
  const bindings = raw.audio_asset_bindings.map((value): AudioBinding => {
    const binding = object(value)
    if (typeof binding.material_key !== 'string' || typeof binding.url !== 'string'
      || !audio.some(row => row.materialKey === binding.material_key && row.materialUrl === binding.url)) {
      refuse('Audio asset binding differs from the reviewed audio row')
    }
    if ((binding.character_id === undefined && (binding.voice_period_id !== undefined || binding.voice_profile_fingerprint !== undefined))
      || (binding.character_id !== undefined && (typeof binding.voice_profile_fingerprint !== 'string'
        || !/^[a-f0-9]{64}$/.test(binding.voice_profile_fingerprint)))) refuse('Invalid frozen voice identity')
    const identity = binding.character_id === undefined ? {} : {
      character_id: identityText(binding.character_id, 'character_id'),
      ...(binding.voice_period_id === undefined ? {} : { voice_period_id: identityText(binding.voice_period_id, 'voice_period_id') }),
      voice_profile_fingerprint: String(binding.voice_profile_fingerprint),
    }
    return { asset_id: positiveInteger(binding.asset_id), material_key: binding.material_key, url: binding.url, ...identity }
  })
  if (new Set(bindings.map(binding => binding.material_key)).size !== bindings.length) refuse('Duplicate audio asset binding')
  const plan = { version: 1, operation: 'storyboard_audio', script_id: positiveInteger(raw.script_id),
    storyboard_id: positiveInteger(raw.storyboard_id), audio_references: audio, audio_asset_bindings: bindings, prompt: raw.prompt,
    before_snapshot: object(raw.before_snapshot), after_snapshot: object(raw.after_snapshot), request_hash: raw.request_hash } as const
  const result = { ...plan, fingerprint: stableSha256(plan) }
  if (raw.fingerprint !== result.fingerprint || stableJson(raw) !== stableJson(result)) refuse('Audio preview fingerprint mismatch')
  return result
}
async function readback(client: JubianClient, plan: AudioPlan, replayed: boolean, outcome: string,
  warnings?: Set<string>): Promise<Row> {
  const notices = warnings?.size ? { warnings: [...warnings] } : {}
  try {
    const live = await readBoard(client, plan.script_id, plan.storyboard_id)
    const saved = readbackSnapshot(live, plan.after_snapshot)
    const mismatched = Object.keys(plan.after_snapshot)
      .filter(field => stableJson(saved[field]) !== stableJson(plan.after_snapshot[field]))
    const verified = mismatched.length === 0
    return { status: verified ? 'applied' : 'readback_mismatch', replayed, outcome,
      storyboard_id: plan.storyboard_id, verified_readback: verified, mismatched_fields: mismatched, paid_requests: 0,
      ...(verified ? referenceAudioWarnings(object(saved.modelConfig), plan.audio_references, warnings) : notices),
      next: verified ? 'Saved audio references are verified; generated character voices still require listening review.'
        : 'Audio binding is not verified. Read the mismatched fields on the current card and reconcile with the original preview and key. Do not claim completion or resend with a new key.' }
  } catch (error) {
    return { status: 'unknown', replayed, outcome, storyboard_id: plan.storyboard_id, ...notices,
      verified_readback: false, paid_requests: 0, error: error instanceof JubianError ? error.code : 'READBACK_FAILED',
      next: 'Audio binding is not verified. Reconcile with the original preview and key; do not claim completion or resend with a new key.' }
  }
}

/**
 * Preview or replace one existing card's audio references without creating a card or generating media.
 * Image rows, model selectors, duration and episode identity are retained. Apply requires the exact
 * preview fingerprint and key; claimed or unknown writes only reconcile through a fresh GET.
 * Readback compares requested fields and excludes provider-added fields and material row IDs.
 * A missing storyboard audio materialName or audioDuration is accepted only when the unique same-key
 * and same-URL model audio row retains the exact requested value; conflicting values still fail.
 * Preview input and frozen files require audio-only rows in consecutive group order.
 * An exclusive project-local card lock covers apply's live checks, PUT and readback; a competing
 * audio apply refuses while that lock exists. This lock does not serialize provider UI edits.
 * Apply checks the project's deletion flag before and after acquiring the card lock; both new
 * writes and claimed-key readback refuse while a local project audio deletion is active.
 * Optional audio_asset_id associations are independently verified on preview and before a new PUT,
 * then omitted from provider material rows. Optional character_id and voice_period_id require the
 * exact current character's reference ID and URL, retain the selected profile fingerprint in the
 * preview and recheck it before a new PUT. Phased voices never fall back to a legacy default or
 * another period. Deleted assets are rejected; phased references require explicit active evidence.
 * Legacy unphased references retain compatibility when deletion evidence is absent. Refusal affects
 * this card's audio edit only; it sends no PUT and does not block independent work.
 * Asset-ID references to shared slots and references matching adopted phases require explicit local identities; removing
 * identity fields cannot downgrade them to legacy references. Missing project-bible adoption
 * reports a local configuration error. Local identity fields are omitted from provider material rows.
 * A claimed key only reads the original card, even if its
 * audio-library asset has changed. Unphased legacy and unrelated URL-only references remain supported
 * without a fabricated asset ID. A URL without an asset ID or local adopted profile does not
 * establish a remote shared identity.
 * A preview may report the verified period of one unchanged adopted reference without writing
 * a preview file or returning an apply key. This does not establish a spoken-audio review.
 * @param client - Current-card reads and the single free isGenerate=0 PUT transport.
 * @param ledger - Durable write claims preventing repeated saves under one reviewed key.
 * @param args - Bound card, final audio list and prompt for preview, or frozen preview fields for apply.
 * @returns Preview before/after audio and declared changes, or independently reported save/readback outcomes.
 * @throws {JubianError} For an unbound project, invalid audio/markers, stale card or mismatched preview.
 */
export async function storyboardAudioMethod(client: JubianClient, ledger: JubianLedger, args: StoryboardAudioArgs): Promise<Row> {
  const scriptId = positiveInteger(need(args.script_id, 'script_id'))
  const storyboardId = positiveInteger(need(args.storyboard_id, 'storyboard_id'))
  const binding = await validateProjectBinding(need(args.project_dir, 'project_dir'), scriptId)
  if (args.method === 'audio_preview') {
    const board = await readBoard(client, scriptId, storyboardId)
    const request = need(args.audio_references, 'audio_references')
    const voiceFacts = await existingVoiceFacts(client, binding.project_root, scriptId, board, request, args.prompt)
    if (voiceFacts) return voiceFacts
    if (args.prompt === undefined && request.length > 0) invalid('jubian_storyboard audio_preview requires prompt')
    const { audio, bindings, warnings } = await audioReferences(client, binding.project_root, scriptId,
      structuredClone(request), args.prompt)
    const config = configOf(board)
    const prompt = args.prompt ?? (typeof config.prompt === 'string' ? config.prompt : invalid('Missing storyboard prompt'))
    const plan = planOf(board, audio, bindings, prompt)
    const path = join(binding.project_root, 'video_tasks', `${plan.fingerprint}.storyboard-audio.prepared.json`)
    await atomicWriteJson(path, plan)
    return { ...plan, ...referenceAudioWarnings(config, audio, warnings), status: 'ready',
      before: storyboardMaterials(board).materials.filter(row => row.materialType === 'audio'),
      after: audio, changed_fields: ['storyboardMaterialList.audio', 'modelConfig.materialList.audio', 'modelConfig.prompt'],
      preserved_fields: ['image_materials', 'model_selectors', 'duration', 'episode_binding', 'storyboard_identity'],
      preview_path: path, paid_requests: 0 }
  }
  if (args.method !== 'audio_apply') invalid('Unknown storyboard audio method')
  const key = requireKey(args.idempotency_key)
  if (need(args.expected_fingerprint, 'expected_fingerprint') !== key) refuse('Reviewed audio fingerprint/key mismatch')
  const plan = parsePlan(await readPreparedJson(binding.project_root, key, need(args.preview_path, 'preview_path'), 'storyboard-audio'))
  if (plan.fingerprint !== key || plan.script_id !== scriptId || plan.storyboard_id !== storyboardId) refuse('Audio preview project/card/key mismatch')
  await assertNoAudioDeletion(binding.project_root)
  const lockPath = join(binding.project_root, 'video_tasks', `${scriptId}.${storyboardId}.storyboard-audio.lock`)
  const lock = await open(lockPath, 'wx', 0o600).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      refuse('Another audio edit holds this storyboard lock; inspect that writer before removing an abandoned lock')
    }
    throw error
  })
  try {
    await assertNoAudioDeletion(binding.project_root)
    const prior = await ledger.find(key)
    if (prior !== undefined) {
      if (prior.method !== 'storyboard_save' || prior.script_id !== scriptId || prior.request_sha256 !== plan.request_hash) refuse('Idempotency key belongs to a different audio edit')
      return await readback(client, plan, true, prior.outcome ?? 'unknown')
    }
    const warnings = new Set<string>()
    for (const row of plan.audio_references) assertAudioNotHeld(row.materialUrl)
    await verifyBindings(client, scriptId, plan.audio_asset_bindings, warnings)
    const board = await readBoard(client, scriptId, storyboardId)
    if (stableSha256(snapshot(board, plan.before_snapshot)) !== stableSha256(plan.before_snapshot)) refuse('Stale storyboard audio preview; preview again')
    const body = payload(board, plan.audio_references, plan.audio_asset_bindings, plan.prompt)
    if (bodyHash(body) !== plan.request_hash) refuse('Storyboard request changed since audio preview; preview again')
    await verifyIdentityDeclarations(binding.project_root, scriptId, plan.audio_references, plan.audio_asset_bindings)
    await verifyVoiceIdentities(binding.project_root, scriptId, plan.audio_asset_bindings)
    const send = { started: false }
    let replayed = false
    let outcome = 'unknown'
    try {
      const result = await writeUnderLedger(client, ledger, key, 'storyboard_save', () => body, (payload) => {
        send.started = true
        return client.request({ method: 'PUT', path: '/aigc/storyboard', body: need(payload) })
      }, undefined, { scriptId })
      replayed = result.replayed
      outcome = result.outcome
    } catch (error) {
      if (!send.started) throw error
    }
    return await readback(client, plan, replayed, outcome, warnings)
  } finally {
    try { await lock.close() } finally { await unlink(lockPath) }
  }
}
