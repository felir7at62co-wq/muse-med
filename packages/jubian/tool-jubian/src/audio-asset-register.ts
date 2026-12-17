/** Audio-library registration reconciles exact requests and shared voice slots through complete inventories. */
import { JubianError } from '@deepseek-ai/dsh-jubian'
import type { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { encodeVoiceSlot } from './voice-slot.ts'
import { assertAudioNotHeld } from './audio-source.ts'
import { getAudioAsset, listAudioAssets } from './audio-asset-read.ts'
import type { AudioAsset } from './audio-asset-read.ts'
import type { AudioReferenceScanOptions } from './audio-asset-delete.ts'
import { bodyHash, need, requireKey, writeUnderLedger } from './write.ts'
import { VoiceCoordinationUnavailableError } from './voice-coordination.ts'
import type { VoiceCoordinator, VoiceCoordinationState, VoiceCoordinationUnavailableCode } from './voice-coordination.ts'
import type { MuseVoiceSlotRequest } from '@deepseek-ai/dsh-muse-account'

async function inventory(client: JubianClient, scriptId: number, limits: AudioReferenceScanOptions): Promise<AudioAsset[]> {
  const assets: AudioAsset[] = []
  const seen = new Set<number>()
  let total: number | undefined
  for (let page = 1; page <= limits.pageLimit; page++) {
    const result = await listAudioAssets(client, { script_id: scriptId, page_num: page, page_size: limits.pageSize })
    total ??= result.total
    if (total !== result.total || result.assets.some(asset => seen.has(asset.asset_id))) {
      throw new JubianError('CONTRACT_CHANGED', 'Audio registration inventory changed during pagination')
    }
    for (const asset of result.assets) { assets.push(asset); seen.add(asset.asset_id) }
    if (seen.size === total) return assets
    if (!result.returned) break
  }
  throw new JubianError('CONTRACT_CHANGED', 'Incomplete audio registration inventory; no identity can be claimed')
}

const SLOT_TAG = '⟦muse-voice:'
function voiceSlot(args: { script_id: number; asset_name: string; character_id?: string; voice_period_id?: string }): string | undefined {
  if (args.asset_name.includes(SLOT_TAG)) throw new JubianError('INVALID_ARGUMENT', 'asset_name cannot supply a reserved Muse voice slot tag')
  if (args.character_id === undefined && args.voice_period_id === undefined) return undefined
  if (typeof args.character_id !== 'string' || !args.character_id.trim()
    || typeof args.voice_period_id !== 'string' || !args.voice_period_id.trim()) {
    throw new JubianError('INVALID_ARGUMENT', 'Shared voice registration requires nonempty character_id and voice_period_id together')
  }
  return encodeVoiceSlot(args.script_id, args.character_id, args.voice_period_id)
}
function canonicalVoice(assets: AudioAsset[], slot: string): AudioAsset | undefined {
  return assets.filter(asset => asset.voice_slot_tag === slot && asset.liveness !== 'deleted').sort((left, right) => left.asset_id - right.asset_id)[0]
}
async function sharedResult(client: JubianClient, assets: AudioAsset[], slot: string, createdId: number | null,
  preferred?: AudioAsset): Promise<Record<string, unknown>> {
  const candidate = preferred ?? canonicalVoice(assets, slot)
  const removed = assets.filter(asset => asset.voice_slot_tag === slot && asset.liveness === 'deleted')
    .sort((left, right) => left.asset_id - right.asset_id)[0]
  if (candidate === undefined && removed !== undefined) throw new VoiceReferencePending('asset-deleted', removed.asset_id)
  const canonical = candidate === undefined ? undefined : await verifyExistingAsset(client, candidate,
    assets.find(asset => asset.asset_id === candidate.asset_id))
  const duplicates = assets.filter(asset => asset.voice_slot_tag === slot && asset.asset_id !== canonical?.asset_id)
    .sort((left, right) => left.asset_id - right.asset_id)
  const warnings = canonical && canonical.liveness === undefined
    ? { warnings: ['音频详情缺少删除标记，已按同项目音频 ID、名称、URL、角色和时期回读。'] } : {}
  return { ...warnings, voice_slot_tag: slot, canonical_voice_asset_id: canonical?.asset_id ?? null,
    canonical_voice_asset: canonical ?? null, registration_created_asset_id: createdId,
    reuse_current: canonical !== undefined && canonical.asset_id !== createdId, duplicate_assets: duplicates,
    shared_slot_verified: canonical !== undefined, speaker_verified: false, atomic_registration: false,
    next: canonical === undefined
      ? '尚未读到该角色、时期的共享音频条目；沿用原 key 对账，不重新登记。'
      : '已对照到同角色、同人生时期的当前复用候选。先 audio_get 核对来源，试听确认说话人和时期。'
        + '获授权后用原卡 audio_preview/audio_apply 绑定并回读，确认前保留本地候选。重复远端条目只列出，不自动删除。'
        + 'exclusive_registration=true 表示共享协调已确认该声线；新客户端首次登记受协调保护，供应商接口与旧客户端仍非原子登记。' }
}

async function verifyExistingAsset(client: JubianClient,
  expected: Pick<AudioAsset, 'script_id' | 'asset_id' | 'name' | 'url' | 'voice_slot_tag' | 'character_id' | 'voice_period_id' | 'liveness' | 'registration_sha256'>,
  listed?: AudioAsset): Promise<AudioAsset> {
  if (expected.liveness === 'deleted' || listed?.liveness === 'deleted') throw new VoiceReferencePending('asset-deleted', expected.asset_id)
  if (listed && (listed.name !== expected.name || listed.url !== expected.url)) {
    throw new VoiceReferencePending('asset-identity-changed', expected.asset_id)
  }
  const actual = await getAudioAsset(client, expected.script_id, expected.asset_id)
  if (actual === null) throw new VoiceReferencePending('asset-missing', expected.asset_id)
  if (actual.name !== expected.name || actual.url !== expected.url
    || (expected.registration_sha256 === undefined ? actual.voice_slot_tag !== expected.voice_slot_tag
      || actual.character_id !== expected.character_id || actual.voice_period_id !== expected.voice_period_id
      : actual.voice_slot_tag !== undefined || bodyHash({ name: actual.name, url: actual.url }) !== expected.registration_sha256)) {
    throw new VoiceReferencePending('asset-identity-changed', expected.asset_id)
  }
  if (actual.liveness === 'deleted' || actual.liveness === 'unknown'
    || (expected.liveness === 'unknown' || listed?.liveness === 'unknown') && actual.liveness === undefined) {
    throw new VoiceReferencePending(actual.liveness === 'deleted' ? 'asset-deleted' : 'asset-liveness-unknown', expected.asset_id)
  }
  let url: URL
  try { url = new URL(actual.url ?? '') } catch (_error) {
    throw new JubianError('CONTRACT_CHANGED', 'Voice registration readback has no readable HTTPS audio URL; do not replace it automatically')
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash || actual.url?.includes('\\')) {
    throw new JubianError('CONTRACT_CHANGED', 'Voice registration readback URL is not credential-free HTTPS')
  }
  try { assertAudioNotHeld(actual.url) }
  catch (error) {
    if (error instanceof JubianError && error.code === 'INVALID_ARGUMENT') throw new VoiceReferencePending('asset-held', actual.asset_id)
    throw error
  }
  return expected.registration_sha256 === undefined ? actual : { ...actual,
    voice_slot_tag: need(expected.voice_slot_tag), character_id: need(expected.character_id),
    voice_period_id: need(expected.voice_period_id), registration_sha256: expected.registration_sha256 }
}
async function verifiedReady(client: JubianClient, state: VoiceCoordinationState): Promise<AudioAsset> {
  return await verifyExistingAsset(client, need(state.asset))
}

const PENDING_REASONS: Record<VoiceCoordinationUnavailableCode | 'busy' | 'unconfirmed', string> = {
  'sign-in-required': '当前 Muse 未登录或登录已过期；后续需要复用共享声线时再恢复登录。',
  'account-changed': '执行期间 Muse 账号发生变化；在当前账号回读原操作与共享音频，不重新登记。',
  'not-configured': '当前运行环境尚未提供共享声线登记服务；没有降级为无协调登记。',
  network: '共享登记网络请求暂未确认；只查询原操作或已有共享音频，不补发登记。',
  unavailable: '共享登记暂不可用；保留候选，后续只核对原操作。',
  busy: '其他成员正在登记该角色、该人生时期的声线；回读已有音频，等待其结果，不竞争登记。',
  unconfirmed: '网关尚未允许本次声线登记或替换，先回读原操作的共享槽状态。',
}
function coordinationPending(status: 'coordination_unavailable' | 'coordination_busy' | 'coordination_pending', key: string,
  reason: keyof typeof PENDING_REASONS, state?: VoiceCoordinationState): Record<string, unknown> {
  return { replayed: false, outcome: 'not_submitted', status, verified_readback: false,
    created_asset_id: null, new_asset_ids: [], matching_assets: [], paid_requests: 0,
    coordination_state: state?.state ?? 'unavailable', reason_code: reason, original_idempotency_key: key,
    work_can_continue: true, failure_scope: 'voice_registration', submission_attempted: false, retry_registration: false,
    blocking_state: state?.blocking_state ?? null, exclusive_registration: false,
    next: PENDING_REASONS[reason] + '仅本次声线登记待处理。停止重复登记、不换 key，保留本地候选和原 idempotency_key；'
      + '继续无此参考音频的已授权初始视频或其他独立工作，不把此等待当成整集制作门禁。' }
}

type VoiceReferencePendingReason = 'asset-held' | 'asset-missing' | 'asset-deleted' | 'asset-liveness-unknown' | 'asset-identity-changed'
class VoiceReferencePending extends Error {
  constructor(readonly reason: VoiceReferencePendingReason, readonly assetId: number, readonly guidance?: string) {
    super('Voice reference requires read-only reconciliation')
  }
}
interface RegistrationArgs {
  script_id: number
  asset_name: string
  asset_url: string
  idempotency_key: string | undefined
  character_id?: string
  voice_period_id?: string
}
interface RegistrationAttempt { submitted: boolean; replayed: boolean; createdId: number | null; outcome: 'not_submitted' | 'accepted' | 'unknown' }
function referencePending(error: VoiceReferencePending, key: string, attempt: RegistrationAttempt): Record<string, unknown> {
  return { status: 'voice_reference_pending', outcome: attempt.outcome, reason_code: error.reason, verified_readback: false,
    canonical_voice_asset_id: null, canonical_voice_asset: null, shared_slot_verified: false, reuse_current: false,
    registration_created_asset_id: attempt.createdId, created_asset_id: attempt.createdId,
    replayed: attempt.replayed, submission_attempted: attempt.submitted, retry_registration: false,
    pending_asset_id: error.assetId, original_idempotency_key: key, paid_requests: 0,
    work_can_continue: true, failure_scope: 'voice_registration', reference_check_required: true,
    next: (error.guidance ?? (error.reason === 'asset-held' ? '音频来源未通过隔离清单核验。' : '共享声线状态或身份未确认。'))
      + '保留本地候选及原 idempotency_key 对账，不复用、不换 key 补发、不重复购买。'
      + '先按 pending_asset_id 用 audio_get 核对项目、来源、角色和时期，用 shared_usage_preview 查引用并核对本地角色绑定。'
      + '引用不明时停止变更。删除须用户明确授权、audio_delete_preview 完整核对无引用并确认，禁止自动删除。'
      + '替换须已确认删除、取得共享槽替换许可及独立授权。继续不依赖此声线的其他独立已授权工作。' }
}

async function retirementIssue(client: JubianClient, assets: AudioAsset[], slot: string, state: VoiceCoordinationState):
Promise<VoiceReferencePending | undefined> {
  const id = state.replaces_asset_id
  if (id === undefined) {
    const deleted = assets.find(asset => asset.voice_slot_tag === slot && asset.liveness === 'deleted')
    return deleted && new VoiceReferencePending('asset-deleted', deleted.asset_id, '网关未授权替换这条已删除的声线，请核对共享槽状态。')
  }
  // Only the validated owner response identifies the retired asset. A complete list may
  // omit deleted rows. Never override a conflicting listed row or infer deletion from absence.
  const unverified = (reason: VoiceReferencePendingReason) => new VoiceReferencePending(reason, id,
    '网关已允许替换，但客户端未核实旧声线的身份及删除状态。请按原 ID 回查详情。')
  let retired = assets.find(asset => asset.asset_id === id)
  if (retired === undefined) {
    try {
      const detail = await getAudioAsset(client, state.script_id, id)
      if (detail === null) return unverified('asset-missing')
      retired = detail
    } catch (error) {
      return unverified(error instanceof JubianError && error.code === 'CONTRACT_CHANGED'
        ? 'asset-identity-changed' : 'asset-liveness-unknown')
    }
  }
  if (retired.liveness !== 'deleted') return unverified('asset-liveness-unknown')
  const digest = state.replaces_registration_sha256
  const matches = digest === undefined ? retired.voice_slot_tag === slot && retired.url !== null
    : retired.name !== null && !retired.name.includes(SLOT_TAG) && retired.url !== null
      && digest === bodyHash({ name: retired.name, url: retired.url })
  return matches ? undefined : unverified('asset-identity-changed')
}

/**
 * Register one uploaded voice and identify it by exact name, URL and project readback.
 * The local ledger retains the project-scoped identity; new provider rows carry the display
 * name alone. The lowest remaining legacy candidate needs an exact detail read with unchanged
 * identity and URL. Missing flags alone produce a warning. Ambiguous flags require affirmative
 * detail. Held references stay pending, including on replay. Replacing a retired slot, even by
 * adopting a previously uploaded sample, requires gateway permission and deletion evidence
 * from the complete inventory or, only for an omitted row, the original asset's exact detail.
 * Shared post-send and coordination-ready results perform the same exact active readback;
 * after POST it reports the lowest slot ID and duplicates separately from the submitted URL's
 * uniquely identified addition. New shared-slot POSTs require a durable server start permission;
 * a submitted or ambiguous operation only reconciles. Legacy clients can still create duplicates,
 * and none are deleted automatically. Slot metadata is not evidence of sound quality. Missing,
 * deleted without replacement permission, uncertain or changed same-project voice references
 * return a scoped pending result, and independent work may continue.
 * A claimed key only reconciles; changed requests cannot reuse that key.
 * @param client - Provider asset transport.
 * @param ledger - Durable registration claims.
 * @param args - Explicit project, voice name, uploaded HTTPS URL, stable key and optional shared voice identity.
 * @param limits - Resolved bounds for the complete before/after inventories.
 * @param coordinator - Current Muse account's shared registration provider; required only for a new slot POST.
 * @returns Registration outcome, submitted request identity, current slot candidate and actual inventory evidence.
 */
export async function registerAudioAsset(client: JubianClient, ledger: JubianLedger, args: RegistrationArgs,
  limits: AudioReferenceScanOptions, coordinator?: VoiceCoordinator): Promise<Record<string, unknown>> {
  const attempt: RegistrationAttempt = { submitted: false, replayed: false, createdId: null, outcome: 'not_submitted' }
  try { return await registerAudioAssetAttempt(client, ledger, args, limits, coordinator, attempt) }
  catch (error) {
    if (error instanceof VoiceReferencePending) return referencePending(error, requireKey(args.idempotency_key), attempt)
    throw error
  }
}
async function registerAudioAssetAttempt(client: JubianClient, ledger: JubianLedger, args: RegistrationArgs,
  limits: AudioReferenceScanOptions, coordinator: VoiceCoordinator | undefined,
  attempt: RegistrationAttempt): Promise<Record<string, unknown>> {
  const key = requireKey(args.idempotency_key)
  let url: URL
  try { url = new URL(args.asset_url) } catch (_error) { throw new JubianError('INVALID_ARGUMENT', 'asset_url must be an uploaded HTTPS audio URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || !args.asset_name.trim()) {
    throw new JubianError('INVALID_ARGUMENT', 'asset_name and an uploaded HTTPS audio URL are required')
  }
  const slot = voiceSlot(args)
  // Retain the historical request identity in the ledger so an upgrade never resubmits an old operation.
  const name = slot === undefined ? args.asset_name : `${args.asset_name} ${slot}`
  const body = { scriptId: args.script_id, assetName: name, assetType: 4, isLocal: 1, url: args.asset_url }
  let prior = await ledger.find(key)
  if (prior !== undefined && (prior.method !== 'asset_register' || prior.script_id !== args.script_id
    || prior.request_sha256 !== bodyHash(body))) {
    throw new JubianError('CONTRACT_CHANGED', 'Idempotency key belongs to a different audio registration request')
  }
  if (prior === undefined) assertAudioNotHeld(args.asset_url)
  const before = prior === undefined ? await inventory(client, args.script_id, limits) : []
  if (prior === undefined) {
    prior = await ledger.find(key)
    if (prior !== undefined && (prior.method !== 'asset_register' || prior.script_id !== args.script_id
      || prior.request_sha256 !== bodyHash(body))) {
      throw new JubianError('CONTRACT_CHANGED', 'Idempotency key belongs to a different audio registration request')
    }
  }
  if (prior?.outcome === 'not_sent') {
    throw new JubianError('CONTRACT_CHANGED', 'Audio registration cannot use an image-generation pre-dispatch recovery state')
  }
  attempt.replayed = prior !== undefined
  attempt.outcome = prior === undefined ? 'not_submitted' : prior.outcome ?? 'unknown'
  const slotAssets = slot === undefined ? [] : before.filter(asset => asset.voice_slot_tag === slot)
  if (prior === undefined && slot !== undefined && slotAssets.length > 0
    && (coordinator === undefined || slotAssets.some(asset => asset.liveness !== 'deleted'))
    && await ledger.find(key) === undefined) {
    return { replayed: false, outcome: 'not_submitted', status: 'reuse_current', verified_readback: true,
      created_asset_id: null, new_asset_ids: [], matching_assets: [], paid_requests: 0,
      ...await sharedResult(client, before, slot, null) }
  }
  const existing = slot === undefined ? [] : before.filter(asset => asset.name === args.asset_name && asset.url === args.asset_url
    && asset.liveness !== 'deleted')
  const registrationDigest = bodyHash({ name: args.asset_name, url: args.asset_url })
  const scope: MuseVoiceSlotRequest | undefined = slot === undefined ? undefined : {
    action: prior === undefined && existing.length < 2 ? 'acquire' : 'read', script_id: args.script_id,
    character_id: need(args.character_id), voice_period_id: need(args.voice_period_id), operation_key: key }
  let coordination: VoiceCoordinationState | undefined
  let ready: AudioAsset | undefined
  if (scope !== undefined) {
    if (coordinator === undefined && prior === undefined) return coordinationPending('coordination_unavailable', key, 'not-configured')
    if (coordinator !== undefined) {
      try { coordination = await coordinator.request(scope.action === 'acquire'
        ? { ...scope, registration_sha256: registrationDigest } : scope) }
      catch (error) {
        if (error instanceof JubianError && error.code === 'CONTRACT_CHANGED') throw error
        if (prior === undefined && slotAssets[0]?.liveness === 'deleted') {
          throw new VoiceReferencePending('asset-deleted', slotAssets[0].asset_id)
        }
        if (prior === undefined) return coordinationPending('coordination_unavailable', key,
          error instanceof VoiceCoordinationUnavailableError ? error.code : 'unavailable')
      }
    }
    if (coordination?.state === 'ready') {
      if (prior === undefined && coordination.replaces_asset_id !== undefined) {
        const issue = await retirementIssue(client, before, need(slot), coordination)
        if (issue !== undefined) throw issue
      }
      ready = await verifiedReady(client, coordination)
      if (prior === undefined) return { replayed: false, outcome: 'not_submitted', status: 'reuse_current',
        verified_readback: true, created_asset_id: null, new_asset_ids: [], matching_assets: [], paid_requests: 0,
        coordination_state: 'ready', exclusive_registration: true, ...await sharedResult(client, before, slot as string, null, ready) }
    }
    if (existing.length > 1) throw new JubianError('CONTRACT_CHANGED', 'Multiple existing audio assets match the same name and source URL; choose the original asset before registering')
    if (prior === undefined && coordination?.state === 'busy') return coordinationPending('coordination_busy', key, 'busy', coordination)
    if (prior === undefined && coordination?.state !== 'reserved' && coordination?.state !== 'submitted') {
      return coordinationPending('coordination_pending', key, 'unconfirmed', coordination)
    }
  }
  let responseStatus = prior?.outcome ?? 'unknown'
  let replayed = prior !== undefined
  const existingAsset = existing[0]
  const startRegistration = async (request: MuseVoiceSlotRequest, reserved: VoiceCoordinationState) => {
    const lease = need(reserved.lease_id)
    const started = await need(coordinator).request({ ...request, action: 'start', lease_id: lease })
    if (started.state !== 'submitted' || started.owner_operation !== true || started.lease_id !== lease || started.started_now !== true
      || started.replaces_asset_id !== reserved.replaces_asset_id
      || started.replaces_registration_sha256 !== reserved.replaces_registration_sha256) {
      throw new JubianError('CONTRACT_CHANGED', 'Shared voice registration start was already used or the lease changed; reconcile only')
    }
    return started
  }
  if (prior === undefined && scope !== undefined && coordination?.state === 'reserved') {
    const issue = await retirementIssue(client, before, need(slot), coordination)
    if (issue !== undefined) {
      try {
        const abandoned = await need(coordinator).request({ ...scope, action: 'abandon', lease_id: need(coordination.lease_id) })
        if (abandoned.state !== 'available') throw new VoiceCoordinationUnavailableError('unavailable')
      } catch (error) {
        return coordinationPending('coordination_unavailable', key,
          error instanceof VoiceCoordinationUnavailableError ? error.code : 'unavailable')
      }
      throw issue
    }
  }
  if (existingAsset !== undefined && scope !== undefined && coordination?.state === 'reserved') {
    await verifyExistingAsset(client, existingAsset)
    try { coordination = await startRegistration(scope, coordination) }
    catch (error) {
      if (error instanceof JubianError && error.code === 'CONTRACT_CHANGED') throw error
      return coordinationPending('coordination_unavailable', key,
        error instanceof VoiceCoordinationUnavailableError ? error.code : 'unavailable')
    }
  }
  if (existingAsset === undefined && prior === undefined && (scope === undefined || coordination?.state === 'reserved')) {
    const send = { started: false }
    try {
      const result = await writeUnderLedger(client, ledger, key, 'asset_register', () => body, async (payload) => {
        if (scope !== undefined) {
          coordination = await startRegistration(scope, need(coordination))
        }
        send.started = true
        attempt.submitted = true
        attempt.outcome = 'unknown'
        return scope === undefined ? await client.request({ method: 'POST', path: '/aigc/asset', body: need(payload) })
          : await client.request({ method: 'POST', path: '/aigc/asset/batchAdd', body: [{ ...need(payload), assetName: args.asset_name }] })
      }, undefined, { scriptId: args.script_id, verifyReplayBody: true })
      responseStatus = result.outcome
      replayed = result.replayed
      attempt.replayed = replayed
      attempt.outcome = result.outcome
      if (result.replayed && scope !== undefined) {
        try { await need(coordinator).request({ ...scope, action: 'abandon', lease_id: need(coordination?.lease_id) }) }
        catch (_error) { /* An unsubmitted reservation may expire; a claimed original key still cannot send. */ }
      }
    } catch (error) {
      if (!send.started) {
        if (scope !== undefined && !(error instanceof JubianError && error.code === 'CONTRACT_CHANGED')) {
          return coordinationPending('coordination_unavailable', key,
            error instanceof VoiceCoordinationUnavailableError ? error.code : 'unavailable')
        }
        throw error
      }
    }
  }
  const after = await inventory(client, args.script_id, limits)
  const matched = after.filter(asset => (asset.name === args.asset_name || asset.name === name) && asset.url === args.asset_url)
  const created = replayed ? matched : matched.filter(asset => !before.some(old => old.asset_id === asset.asset_id))
  const createdAsset = existingAsset === undefined ? (created.length === 1 ? created[0] : undefined)
    : matched.find(asset => asset.asset_id === existingAsset.asset_id)
  const createdId = existingAsset === undefined ? createdAsset?.asset_id ?? null : null
  attempt.createdId = createdId
  if (coordination?.state === 'ready' && coordination.replaces_asset_id !== undefined) {
    const issue = await retirementIssue(client, after, need(slot), coordination)
    if (issue !== undefined) throw issue
  }
  if (scope !== undefined && createdAsset !== undefined && (ready === undefined || ready.asset_id === createdAsset.asset_id)) {
    await verifyExistingAsset(client, createdAsset)
  }
  if (createdAsset !== undefined && scope !== undefined && coordinator !== undefined && coordination?.state === 'submitted'
    && coordination.owner_operation === true && coordination.lease_id !== undefined) {
    if (coordination.replaces_asset_id !== undefined) {
      const issue = await retirementIssue(client, after, need(slot), coordination)
      if (issue !== undefined) throw issue
    }
    try {
      let complete: VoiceCoordinationState | undefined
      try {
        complete = await coordinator.request({ ...scope, action: 'complete', lease_id: coordination.lease_id, asset_id: createdAsset.asset_id,
          ...(createdAsset.name === args.asset_name ? { registration_sha256: registrationDigest } : {}) })
        if (complete.state !== 'ready' || complete.asset?.asset_id !== createdAsset.asset_id
          || complete.asset.name !== createdAsset.name || complete.asset.url !== createdAsset.url) {
          throw new JubianError('CONTRACT_CHANGED', 'Shared voice completion is not ready for the original asset')
        }
      } catch (error) {
        if (error instanceof JubianError && error.code === 'CONTRACT_CHANGED') throw error
        // A read can return the shared slot even when this lease did not complete it.
        const reread = await coordinator.request({ ...scope, action: 'read' })
        if (reread.state === 'ready' && reread.owner_operation === true && reread.lease_id === coordination.lease_id) {
          const asset = need(reread.asset)
          if (asset.asset_id === createdAsset.asset_id && asset.name === createdAsset.name && asset.url === createdAsset.url) {
            complete = reread
          }
        }
      }
      if (complete?.state === 'ready') {
        ready = await verifiedReady(client, complete)
        coordination = complete
      }
    } catch (error) {
      if (error instanceof VoiceReferencePending || error instanceof JubianError && error.code === 'CONTRACT_CHANGED') throw error
      // Remote registration may be complete; retain its original operation for read-only reconciliation.
    }
  }
  const failedReceipt = createdAsset === undefined && responseStatus === 'unknown' ? await ledger.find(key) : undefined
  return { replayed, outcome: existingAsset === undefined ? responseStatus : 'not_submitted', verified_readback: createdAsset !== undefined,
    ...(failedReceipt === undefined ? {} : { original_idempotency_key: key,
      provider_http_status: failedReceipt.http_status, provider_business_code: failedReceipt.application_code }),
    created_asset_id: createdId, new_asset_ids: replayed ? [] : created.map(asset => asset.asset_id),
    matching_assets: matched, paid_requests: 0,
    next: createdAsset !== undefined
      ? '音频资产已回读核对名称、项目、类别与 URL。试听认可后保存角色声线，再用原卡 audio_preview/audio_apply 绑定；没有生成音频或视频。'
      : '无法唯一确定本次音频资产；沿用原 key，用 audio_list/audio_get 核对实际名称与 URL，不猜 ID、不重新登记。',
    ...(slot === undefined ? {} : { ...await sharedResult(client, after, slot, createdId, ready),
      coordination_state: coordination?.state ?? 'unavailable', exclusive_registration: coordination?.state === 'ready' }) }
}
