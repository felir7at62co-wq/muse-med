/** Existing media registration uses explicit categories and reconciles audio identity by name and URL. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { assetMethod } from '../src/methods.ts'
import { encodeVoiceSlot } from '../src/voice-slot.ts'
import { readVoiceCoordination, type VoiceCoordinator } from '../src/voice-coordination.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/** A project whose existing asset is misfiled as a character, and the image it already holds. */
const MISFILED = { id: 125413, name: '豪华轿车内部｜日｜内｜现代都市豪门剧｜16x9空场景｜v1', assetType: 1 }
const IMAGE_URL = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/material/2026/09/19/aigc_image_995288.jpg'

interface Fixture {
  readonly client: JubianClient
  readonly ledger: JubianLedger
  readonly calls: { method: string; path: string; body: unknown }[]
  /** Add a row to what the next `/aigc/asset/list` answers, as a real create would. */
  readonly publish: (row: Record<string, unknown>) => void
}

/** Serve the asset list from mutable state; every other request is the create itself. */
async function fixture(created: Record<string, unknown> | null = {
  id: 900100, scriptId: 2708, name: MISFILED.name, assetType: 2, assetUrl: IMAGE_URL,
}, createAnswer: Record<string, unknown> = { code: 200, data: { id: 900100 } }): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-jubian-register-'))
  roots.push(root)
  let assets: Record<string, unknown>[] = [MISFILED]
  const calls: Fixture['calls'] = []
  const client = new JubianClient({ credential: async () => 'token',
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const path = (url as URL).toString()
      if (path.includes('/aigc/asset/list')) {
        const selected = path.includes('assetType=4') ? assets.filter(row => row.assetType === 4) : assets
        return new Response(JSON.stringify({ code: 200, data: { total: selected.length, rows: selected } }), { status: 200 })
      }
      if (init?.method === 'GET') return Response.json({ code: 200, data: assets.find(row => row.id === Number(path.split('/').at(-1))) ?? null })
      calls.push({ method: String(init?.method), path,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
      if (created !== null) assets = [...assets, created]
      return new Response(JSON.stringify(createAnswer), { status: 200 })
    } })
  return { client, ledger: new JubianLedger({ root: join(root, 'ledger') }), calls,
    publish: (row) => { assets = [...assets, row] } }
}

const ARGS = { method: 'register', script_id: 2708, asset_name: MISFILED.name, asset_url: IMAGE_URL } as const

it('registers an existing image under the requested category without generating one', async () => {
  const f = await fixture()
  const result = await assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 2, idempotency_key: 'k1' })
  expect(f.calls).toHaveLength(1)
  expect(f.calls[0]?.method).toBe('POST')
  expect(f.calls[0]?.path).toContain('/aigc/asset')
  // Exactly the captured upload-register body: no modelConfig and no isGenerate, which
  // is what keeps this request off the paid generation path.
  expect(f.calls[0]?.body).toEqual({ scriptId: 2708, assetName: MISFILED.name, assetType: 2, isLocal: 1, url: IMAGE_URL })
  expect(result.created_asset_id).toBe(900100)
  expect(result.new_asset_ids).toEqual([900100])
  // The tool must not report the operation as verified-free; the capture calls that an inference.
  expect(String(result.next)).toContain('账单')
})

it('says why the create request failed when the asset cannot be read back', async () => {
  const f = await fixture(null, { code: 500, msg: '图片宽高必须是 16 的倍数' })
  const result = await assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 2, idempotency_key: 'k1' })
  expect(result).toMatchObject({ status: 'unconfirmed', verified_readback: false, write_error: { code: 'CONTRACT_CHANGED' } })
  expect(JSON.stringify(result.write_error)).toContain('16 的倍数')
  expect(String(result.next)).toContain('write_error')
})

it('identifies the new asset by list diff, not by the create response body', async () => {
  // The create publishes nothing the list can show: identity has to come from the diff,
  // so an unidentifiable outcome must say so rather than name a guessed asset.
  const f = await fixture(null)
  const result = await assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 2, idempotency_key: 'k2' })
  expect(result.created_asset_id).toBeNull()
  expect(String(result.next)).toContain('无法唯一确定')
})

it('registers an uploaded voice in the audio category without generating media', async () => {
  const name = '周海生声线｜v1'
  const url = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice.wav'
  const f = await fixture({ id: 900101, scriptId: 2708, name, assetType: 4, assetUrl: url })
  const result = await assetMethod(f.client, f.ledger, {
    ...ARGS, asset_name: name, asset_type: 4, asset_url: url, idempotency_key: 'audio-register',
  })
  expect(result.created_asset_id).toBe(900101)
  expect(f.calls[0]?.body).toEqual({ scriptId: 2708, assetName: name, assetType: 4, isLocal: 1, url })
  expect(f.calls).toHaveLength(1)
  expect(String(result.next)).toContain('音频')
})

it('does not claim an unrelated audio registered concurrently as the requested voice', async () => {
  const f = await fixture({ id: 900101, scriptId: 2708, name: '另一角色', assetType: 4,
    assetUrl: 'https://media.example/unrelated.wav' })
  const result = await assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 4,
    asset_name: '周海生声线', asset_url: 'https://media.example/zhou.wav', idempotency_key: 'concurrent-voice' })
  expect(result.created_asset_id).toBeNull()
})

it('refuses a changed audio URL under an already claimed registration key', async () => {
  const url = 'https://media.example/zhou.wav'
  const f = await fixture({ id: 900101, scriptId: 2708, name: '周海生声线', assetType: 4, assetUrl: url })
  const args = { ...ARGS, asset_type: 4, asset_name: '周海生声线', asset_url: url, idempotency_key: 'voice-retry' }
  await assetMethod(f.client, f.ledger, args)
  await expect(assetMethod(f.client, f.ledger, { ...args, asset_url: url.replace('zhou', 'new') }))
    .rejects.toThrow(/key|request|请求/)
  expect(f.calls).toHaveLength(1)
})

it('refuses a category outside 1/2/3/4 before sending anything', async () => {
  const f = await fixture()
  await expect(assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 5, idempotency_key: 'k3' }))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(f.calls).toHaveLength(0)
})

it('does not resend a registration recorded under the same key', async () => {
  const f = await fixture()
  const first = await assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 2, idempotency_key: 'k4' })
  const second = await assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 2, idempotency_key: 'k4' })
  expect(first.replayed).toBe(false)
  expect(second.replayed).toBe(true)
  expect(f.calls).toHaveLength(1)
  expect(second.created_asset_id).toBe(900100)
})


it('dispatches shared character/period registration and reports actual project-bound slot identity', async () => {
  const tag = encodeVoiceSlot(2708, 'zhou', 'adult'), name = '周海生声线', url = 'https://media.example/adult.wav'
  const f = await fixture({ id: 900101, scriptId: 2708, assetType: 4, delFlag: '0', assetName: `${name} ${tag}`, url })
  const voiceCoordinator: VoiceCoordinator = { async request(request) {
    const state = request.action === 'acquire' ? 'reserved' : request.action === 'complete' ? 'ready' : 'submitted'
    return readVoiceCoordination({ ...request, state, owner_operation: true, lease_id: 'a'.repeat(43),
      ...(request.action === 'start' ? { started_now: true } : {}),
      ...(request.action === 'complete' ? { asset: { asset_id: 900101, script_id: 2708, asset_type: 4, name: `${name} ${tag}`, url,
        character_id: 'zhou', voice_period_id: 'adult', voice_slot_tag: tag } } : {}) }, request)
  } }
  const result = await assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 4, asset_name: name, asset_url: url,
    character_id: 'zhou', voice_period_id: 'adult', idempotency_key: 'shared-dispatch' }, { voiceCoordinator })
  expect(result).toMatchObject({ canonical_voice_asset_id: 900101, registration_created_asset_id: 900101, reuse_current: false,
    canonical_voice_asset: { character_id: 'zhou', voice_period_id: 'adult', voice_slot_tag: tag, url } })
  expect(f.calls[0]?.body).toEqual({ scriptId: 2708, assetName: `${name} ${tag}`, assetType: 4, isLocal: 1, url })
})

it('does not dispatch a new shared-period POST without a coordination provider', async () => {
  const f = await fixture()
  expect(await assetMethod(f.client, f.ledger, { ...ARGS, asset_type: 4, asset_name: '声线',
    asset_url: 'https://media.example/voice.wav', character_id: 'zhou', voice_period_id: 'adult',
    idempotency_key: 'no-provider' })).toMatchObject({ status: 'coordination_unavailable' })
  expect(f.calls).toEqual([])
})
