/** Shared-slot recovery uses only synthetic provider rows and a private local ledger. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { afterEach, expect, it, vi } from 'vitest'
import { registerAudioAsset } from '../src/audio-asset-register.ts'
import * as audioSource from '../src/audio-source.ts'
import { readVoiceCoordination, type VoiceCoordinator } from '../src/voice-coordination.ts'
import { encodeVoiceSlot } from '../src/voice-slot.ts'
import { bodyHash } from '../src/write.ts'

const scope = { script_id: 82, character_id: 'synthetic', voice_period_id: 'adult' }
const tag = encodeVoiceSlot(scope.script_id, scope.character_id, scope.voice_period_id)
const input = { ...scope, asset_name: 'New sample', asset_url: 'https://audio.invalid/new.wav', idempotency_key: 'sample-key' }
const old = { scriptId: scope.script_id, id: 11, assetType: 4, assetName: 'Old sample', url: 'https://audio.invalid/old.wav?Expires=2', delFlag: 0 }
const tagged = { ...old, assetName: 'Old ' + tag }
const fresh = { ...old, id: 12, assetName: input.asset_name, url: input.asset_url }
const identity = (row: typeof old) => bodyHash({ name: row.assetName, url: row.url })
function hold(row: typeof old) {
  const url = new URL(row.url)
  vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', createHash('sha256').update(url.origin + url.pathname).digest('hex'))
}
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(rows: (typeof old)[], options: {
  ready?: typeof old
  retiredDetail?: typeof old
  detail?: Partial<typeof old>
  replacement?: { replaces_asset_id: number; replaces_registration_sha256?: string }
  onPost?: () => void
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'voice-slot-recovery-'))
  roots.push(root)
  const ledger = new JubianLedger({ root })
  const actions: string[] = [], requests: string[] = []
  const client = new JubianClient({ credential: async () => 'fixture', fetch: async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
    requests.push(`${init?.method} ${path}`)
    if (init?.method === 'POST' && path.endsWith('/batchAdd')) {
      rows.push(fresh)
      options.onPost?.()
      return Response.json({ code: 200, data: fresh.id })
    }
    if (init?.method !== 'GET') throw new Error('Unexpected write')
    const data = path.endsWith('/list') ? { total: rows.length, rows }
      : options.retiredDetail && path.endsWith(`/${options.retiredDetail.id}`) ? options.retiredDetail
        : options.detail ?? rows.find(row => path.endsWith(`/${row.id}`)) ?? null
    return Response.json({ code: 200, data })
  } })
  const coordinator: VoiceCoordinator = { async request(request) {
    actions.push(request.action)
    const owner = { ...scope, owner_operation: true, lease_id: 'x'.repeat(43), ...options.replacement }
    if (request.action === 'abandon') return readVoiceCoordination({ ...scope, state: 'available' }, request)
    const row = options.ready ?? (request.action === 'complete' ? fresh : undefined)
    if (row) return readVoiceCoordination({ ...owner, state: 'ready', asset: { ...scope, asset_type: 4,
      asset_id: row.id, name: row.assetName, url: row.url, registration_sha256: identity(row), voice_slot_tag: tag } }, request)
    return readVoiceCoordination({ ...owner, state: request.action === 'acquire' ? 'reserved' : 'submitted',
      started_now: request.action === 'start' }, request)
  } }
  return { actions, requests, ledger, run: () => registerAudioAsset(client, ledger, input, { pageLimit: 1, pageSize: 10 }, coordinator) }
}

const pending = { status: 'voice_reference_pending', reuse_current: false, shared_slot_verified: false,
  canonical_voice_asset_id: null, verified_readback: false, retry_registration: false,
  reference_check_required: true, paid_requests: 0, work_can_continue: true }

it.each(['legacy', 'coordinated'])('keeps a held %s source pending across URL renewal', async (mode) => {
  hold(old)
  const f = mode === 'legacy' ? await fixture([tagged, { ...fresh, assetName: 'Other ' + tag }]) : await fixture([old], { ready: old })
  const result = await f.run()
  expect(result).toMatchObject({ ...pending, reason_code: 'asset-held', pending_asset_id: old.id, submission_attempted: false,
    original_idempotency_key: input.idempotency_key })
  expect(result.next).toContain('shared_usage_preview')
  expect(result.next).toContain('audio_delete_preview')
  expect(f.requests).toEqual(['GET /prod-api/aigc/asset/list', 'GET /prod-api/aigc/asset/11'])
  expect(f.actions).toEqual(mode === 'legacy' ? [] : ['acquire'])
  expect(await f.ledger.records()).toEqual([])
})

it('propagates a failed hold checker without interpreting it as a decision about the asset', async () => {
  const f = await fixture([tagged])
  const check = audioSource.assertAudioNotHeld
  const failure = new Error('Audio policy unavailable')
  vi.spyOn(audioSource, 'assertAudioNotHeld').mockImplementation((url) => {
    if (url === old.url) throw failure
    check(url)
  })
  await expect(f.run()).rejects.toBe(failure)
  expect(f.actions).toEqual([])
  expect(f.requests.every(row => row.startsWith('GET'))).toBe(true)
})

it('retains a submitted claim when its source becomes held before completion and on replay', async () => {
  const f = await fixture([], { onPost: () => { hold(fresh) } })
  expect(await f.run()).toMatchObject({ ...pending, reason_code: 'asset-held', registration_created_asset_id: fresh.id,
    outcome: 'accepted', submission_attempted: true, replayed: false })
  expect(await f.run()).toMatchObject({ ...pending, reason_code: 'asset-held', registration_created_asset_id: fresh.id,
    outcome: 'accepted', submission_attempted: false, replayed: true })
  expect(f.actions).toEqual(['acquire', 'start', 'read'])
  expect(f.requests.filter(row => !row.startsWith('GET'))).toEqual(['POST /prod-api/aigc/asset/batchAdd'])
  expect(await f.ledger.records()).toHaveLength(1)
})

it.each([
  { label: 'other period', retired: { ...old, assetName: 'Old ' + encodeVoiceSlot(scope.script_id, scope.character_id, 'child') } },
  { label: 'other character', retired: { ...old, assetName: 'Old ' + encodeVoiceSlot(scope.script_id, 'other', scope.voice_period_id) } },
  { label: 'unconfirmed deletion', retired: old, digest: identity(old), active: true },
  { label: 'different source', retired: old, digest: identity(fresh) },
  { label: 'conflicting digest on legacy tag', retired: tagged, digest: identity(fresh) },
])('requires retirement evidence before adopting an existing sample with $label', async ({ retired, digest, active }) => {
  const f = await fixture([{ ...retired, delFlag: active ? 0 : 1 }, fresh], {
    replacement: { replaces_asset_id: old.id, ...(digest ? { replaces_registration_sha256: digest } : {}) } })
  expect(await f.run()).toMatchObject({ ...pending, pending_asset_id: old.id, submission_attempted: false })
  expect(f.actions).toEqual(['acquire', 'abandon'])
  expect(f.requests.every(row => row.startsWith('GET'))).toBe(true)
  expect(await f.ledger.records()).toEqual([])
})

it('adopts the exact replacement after confirmed retirement and verifies its ready binding without POST', async () => {
  hold(old)
  const f = await fixture([{ ...old, delFlag: 1 }, fresh], {
    replacement: { replaces_asset_id: old.id, replaces_registration_sha256: identity(old) } })
  expect(await f.run()).toMatchObject({ canonical_voice_asset_id: fresh.id,
    canonical_voice_asset: { ...scope, url: fresh.url, registration_sha256: identity(fresh) },
    shared_slot_verified: true, exclusive_registration: true,
    speaker_verified: false, paid_requests: 0, registration_created_asset_id: null })
  expect(f.actions).toEqual(['acquire', 'start', 'complete'])
  expect(f.requests.every(row => row.startsWith('GET'))).toBe(true)
  expect(f.requests.at(-1)).toBe('GET /prod-api/aigc/asset/12')
})

it.each([{ asset_id: 15 }, { script_id: 95 }, { asset_type: 2 }])('rejects conflicting listed retirement identifiers %j', async (aliases) => {
  const retired = { ...old, delFlag: 1, ...aliases }
  const f = await fixture([retired], { retiredDetail: { ...old, delFlag: 1 },
    replacement: { replaces_asset_id: old.id, replaces_registration_sha256: identity(old) } })
  await expect(f.run()).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.requests).toEqual(['GET /prod-api/aigc/asset/list'])
  expect(f.actions).toEqual([])
  expect(await f.ledger.records()).toEqual([])
})

it('adopts a sample with a hidden tombstone and checks retirement again on a ready read', async () => {
  hold(old)
  const retiredDetail = { ...old, delFlag: 1 }
  const replacement = { replaces_asset_id: old.id, replaces_registration_sha256: identity(old) }
  const f = await fixture([fresh], { retiredDetail, replacement })
  expect(await f.run()).toMatchObject({ canonical_voice_asset_id: fresh.id, shared_slot_verified: true, paid_requests: 0 })
  expect(f.requests.filter(path => path.endsWith('/11'))).toHaveLength(2)
  expect(f.actions).toEqual(['acquire', 'start', 'complete'])
  expect(f.requests.every(path => path.startsWith('GET'))).toBe(true)
  const ready = await fixture([fresh], { retiredDetail, replacement, ready: fresh })
  expect(await ready.run()).toMatchObject({ canonical_voice_asset_id: fresh.id, shared_slot_verified: true })
  retiredDetail.delFlag = 0
  expect(await ready.run()).toMatchObject({ ...pending, pending_asset_id: old.id, reason_code: 'asset-liveness-unknown' })
  expect(ready.requests.every(path => path.startsWith('GET'))).toBe(true)
})

it('stops when an active coordination read contradicts the inventory source for that ID', async () => {
  const f = await fixture([old], { ready: { ...old, url: fresh.url }, detail: { ...old, url: fresh.url } })
  expect(await f.run()).toMatchObject({ ...pending, reason_code: 'asset-identity-changed', pending_asset_id: old.id })
  expect(f.actions).toEqual(['acquire'])
  expect(f.requests.every(row => row.startsWith('GET'))).toBe(true)
})

it.each([false, true])('requires affirmative detail to resolve ambiguous list flags, coordinated=%s', async (coordinated) => {
  const row = coordinated ? old : tagged
  const { delFlag: _flag, ...detail } = row
  const f = await fixture([{ ...row, delFlag: 2 }], { detail, ...(coordinated ? { ready: old } : {}) })
  expect(await f.run()).toMatchObject({ ...pending, reason_code: 'asset-liveness-unknown', pending_asset_id: old.id })
  expect(f.requests.every(row => row.startsWith('GET'))).toBe(true)
})

it('keeps the original claim pending when deletion evidence changes before completion', async () => {
  const retired = { ...old, delFlag: 1 }
  const f = await fixture([retired], { replacement: { replaces_asset_id: old.id, replaces_registration_sha256: identity(old) },
    onPost: () => { retired.delFlag = 0 } })
  expect(await f.run()).toMatchObject({ ...pending, submission_attempted: true, registration_created_asset_id: fresh.id,
    pending_asset_id: old.id, reason_code: 'asset-liveness-unknown' })
  expect(await f.run()).toMatchObject({ ...pending, submission_attempted: false, replayed: true, pending_asset_id: old.id })
  expect(f.actions).toEqual(['acquire', 'start', 'read'])
  expect(f.requests.filter(row => !row.startsWith('GET'))).toEqual(['POST /prod-api/aigc/asset/batchAdd'])
})

it('does not treat an embedded foreign slot as a short-name retirement even with a matching digest', async () => {
  const retired = { ...old, assetName: 'Other ' + encodeVoiceSlot(99, scope.character_id, scope.voice_period_id), delFlag: 1 }
  const f = await fixture([retired], { replacement: { replaces_asset_id: old.id, replaces_registration_sha256: identity(retired) } })
  expect(await f.run()).toMatchObject({ ...pending, reason_code: 'asset-identity-changed', pending_asset_id: old.id })
  expect(f.actions).toEqual(['acquire', 'abandon'])
  expect(f.requests.every(row => row.startsWith('GET'))).toBe(true)
})
