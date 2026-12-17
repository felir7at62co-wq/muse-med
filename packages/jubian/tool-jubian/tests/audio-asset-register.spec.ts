/** Voice registration preserves claims and reconciles only complete, stable inventories. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { encodeVoiceSlot } from '../src/voice-slot.ts'
import { JubianClient, JubianLedger, JubianError } from '@deepseek-ai/dsh-jubian'
import { registerAudioAsset } from '../src/audio-asset-register.ts'
import { bodyHash } from '../src/write.ts'
import { readVoiceCoordination, VoiceCoordinationUnavailableError, type VoiceCoordinator } from '../src/voice-coordination.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
const args = { script_id: 2708, asset_name: '角色声线 v1', asset_url: 'https://media.example/voice.wav', idempotency_key: 'voice-key' }
const limits = { pageLimit: 2, pageSize: 1 }
const asset = { id: 7, scriptId: 2708, assetType: 4, assetName: args.asset_name, url: args.asset_url, delFlag: '0' }
const body = { scriptId: 2708, assetName: args.asset_name, assetType: 4, isLocal: 1, url: args.asset_url }

async function fixture(options: {
  pages?: (read: number, page: number) => unknown
  beforeRead?: (ledger: JubianLedger) => Promise<void>
  sendFailure?: boolean
  businessCode?: number
  getAsset?: unknown
  getAssetById?: (id: number) => unknown
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'jubian-audio-register-'))
  roots.push(root)
  const ledger = new JubianLedger({ root }), requests: string[] = []
  let read = 0, sent = false
  const listedAssets = new Map<number, unknown>()
  const client = new JubianClient({ credential: async () => 'mock-token', fetch: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    requests.push(`${init?.method} ${url.pathname}`)
    if (init?.method === 'POST') {
      sent = true
      if (options.sendFailure) throw new Error('response disconnected')
      return new Response(JSON.stringify({ code: options.businessCode ?? 200, data: 7 }))
    }
    if (!url.pathname.endsWith('/list')) {
      const id = Number(url.pathname.split('/').at(-1))
      return Response.json({ code: 200, data: options.getAssetById ? options.getAssetById(id)
        : Object.hasOwn(options, 'getAsset') ? options.getAsset : listedAssets.get(id) ?? asset })
    }
    if (++read === 1) await options.beforeRead?.(ledger)
    const data = options.pages?.(read, Number(url.searchParams.get('pageNum')))
      ?? { total: sent ? 1 : 0, rows: sent ? [asset] : [] }
    if (data !== null && typeof data === 'object' && 'rows' in data && Array.isArray(data.rows)) {
      const rows: unknown[] = data.rows
      for (const row of rows) if (row !== null && typeof row === 'object' && 'id' in row && typeof row.id === 'number') {
        listedAssets.set(row.id, row)
      }
    }
    return new Response(JSON.stringify({ code: 200, data }))
  } })
  return { client, ledger, requests }
}

it.each(['invalid', 'http://media.example/voice.wav', 'https://name:secret@media.example/voice.wav',
  'https://media.example/voice.wav#fragment'])('rejects unsafe uploaded voice URL %s before inventory reads', async (url) => {
  const f = await fixture()
  await expect(registerAudioAsset(f.client, f.ledger, { ...args, asset_url: url }, limits))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(f.requests).toEqual([])
})

it('holds a quarantined voice before registration even after URL renewal', async () => {
  const client = await fixture()
  vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', createHash('sha256').update(args.asset_url).digest('hex'))
  try {
    await expect(registerAudioAsset(client.client, client.ledger, { ...args, asset_url: args.asset_url + '?Expires=2' }, limits))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail: '音频来源已隔离，停止登记、绑定及生成。请核验新回片的对白来源，不要改名重传。' })
    expect(client.requests).toEqual([])
  } finally { vi.unstubAllEnvs() }
})

it('rejects an empty voice name and a claimed key belonging to another request', async () => {
  const f = await fixture()
  await expect(registerAudioAsset(f.client, f.ledger, { ...args, asset_name: ' ' }, limits))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await f.ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_register',
    scriptId: 2708, requestSha256: 'sha256:different' })
  await expect(registerAudioAsset(f.client, f.ledger, args, limits)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.requests).toEqual([])
})

it('does not reuse an image-only not-sent recovery state for audio registration', async () => {
  const f = await fixture()
  const { record } = await f.ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_register',
    scriptId: args.script_id, requestSha256: bodyHash(body) })
  const find = vi.spyOn(f.ledger, 'find').mockResolvedValue({ ...record, outcome: 'not_sent' })
  try {
    await expect(registerAudioAsset(f.client, f.ledger, args, limits))
      .rejects.toThrow('cannot use an image-generation pre-dispatch recovery state')
    expect(f.requests).toEqual([])
    expect(await f.ledger.records()).toEqual([record])
  } finally { find.mockRestore() }
})

it.each([
  { total: 3, repeated: false }, { total: 2, repeated: true },
])('refuses changed totals or repeated identities across pages %j', async ({ total, repeated }) => {
  const f = await fixture({ pages: (_read, page) => page === 1
    ? { total: 2, rows: [asset] } : { total, rows: [{ ...asset, id: repeated ? 7 : 8 }] } })
  await expect(registerAudioAsset(f.client, f.ledger, args, limits)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.requests.some(request => request.startsWith('POST'))).toBe(false)
  expect(await f.ledger.records()).toEqual([])
})

it.each([true, false])('refuses incomplete inventory at %s empty-page termination', async (empty) => {
  const f = await fixture({ pages: () => ({ total: 3, rows: empty ? [] : [asset] }) })
  await expect(registerAudioAsset(f.client, f.ledger, args, { pageLimit: 1, pageSize: 1 }))
    .rejects.toThrow('Incomplete audio registration inventory')
  expect(f.requests).toHaveLength(1)
})

it('reconciles a timed-out registration by exact URL and name without submitting again', async () => {
  const f = await fixture({ sendFailure: true })
  expect(await registerAudioAsset(f.client, f.ledger, args, limits))
    .toMatchObject({ outcome: 'unknown', verified_readback: true, created_asset_id: 7, replayed: false })
  expect(await registerAudioAsset(f.client, f.ledger, args, limits))
    .toMatchObject({ outcome: 'unknown', verified_readback: true, created_asset_id: 7, replayed: true })
  expect(f.requests.filter(request => request.startsWith('POST'))).toHaveLength(1)
})

it('refuses incomplete post-send inventory and excludes existing exact matches from new identity', async () => {
  const f = await fixture({ pages: (read, page) => read === 1 ? { total: 1, rows: [asset] }
    : { total: 3, rows: [{ ...asset, id: page + 6 }] } })
  await expect(registerAudioAsset(f.client, f.ledger, args, limits)).rejects.toThrow('Incomplete')
  const prior = await fixture({ pages: () => ({ total: 1, rows: [asset] }) })
  expect(await registerAudioAsset(prior.client, prior.ledger, args, limits))
    .toMatchObject({ outcome: 'accepted', created_asset_id: null, verified_readback: false })
})

it('reconciles a matching claim that arrived during the preflight inventory', async () => {
  const f = await fixture({ beforeRead: async (ledger) => {
    await ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_register',
      scriptId: 2708, requestSha256: bodyHash(body) })
  }, pages: () => ({ total: 1, rows: [asset] }) })
  expect(await registerAudioAsset(f.client, f.ledger, args, limits))
    .toMatchObject({ replayed: true, outcome: 'unknown', created_asset_id: 7 })
  expect(f.requests.some(request => request.startsWith('POST'))).toBe(false)
})

it('propagates a conflicting claim that arrived before sending the registration', async () => {
  const f = await fixture({ beforeRead: async (ledger) => {
    await ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_remove', requestSha256: 'sha256:other' })
  } })
  await expect(registerAudioAsset(f.client, f.ledger, args, limits)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.requests.some(request => request.startsWith('POST'))).toBe(false)
})


const sharedArgs = { ...args, character_id: 'zhou', voice_period_id: 'adult' }
const sharedLimits = { pageLimit: 5, pageSize: 1 }
const slotTag = (period = 'adult') => encodeVoiceSlot(args.script_id, 'zhou', period)
const sharedAsset = (id: number, period = 'adult', extra = {}) => ({ ...asset, id,
  assetName: `协作声线 ${slotTag(period)}`, ...extra })

async function sharedFixture(initial: Record<string, unknown>[] = [], race = false) {
  const inventory = [...initial], posts: Record<string, unknown>[] = []
  let readsBeforePost = 0
  let readyReads: (() => void) | undefined
  const readsReady = new Promise<void>((resolve) => { readyReads = resolve })
  const states = new Map<string, { owner: string; key: string; lease: string; state: 'reserved' | 'submitted' | 'ready'; assetId?: number; digest?: string }>()
  const clients: { client: JubianClient; ledger: JubianLedger; coordinator: VoiceCoordinator }[] = []
  for (const account of ['first', 'second']) {
    const root = await mkdtemp(join(tmpdir(), `jubian-shared-voice-${account}-`))
    roots.push(root)
    const client = new JubianClient({ credential: async () => account, fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      if (init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Fixture requires serialized POST body')
        expect(url.pathname).toMatch(/\/aigc\/asset\/batchAdd$/)
        const rows = JSON.parse(init.body) as Record<string, unknown>[]
        expect(rows).toHaveLength(1)
        const body = rows[0]!
        posts.push(body)
        const id = 100 + posts.length
        inventory.push({ id, scriptId: body.scriptId, assetType: body.assetType, assetName: body.assetName, url: body.url, delFlag: '0' })
        return new Response(JSON.stringify({ code: 200, data: id }))
      }
      if (!url.pathname.endsWith('/list')) {
        return new Response(JSON.stringify({ code: 200, data: inventory.find(row => row.id === Number(url.pathname.split('/').at(-1))) ?? null }))
      }
      const page = Number(url.searchParams.get('pageNum')), size = Number(url.searchParams.get('pageSize'))
      const data = { total: inventory.length, rows: structuredClone(inventory.slice((page - 1) * size, page * size)) }
      if (race && posts.length === 0) {
        if (++readsBeforePost === 2) readyReads?.()
        await readsReady
      }
      return new Response(JSON.stringify({ code: 200, data }))
    } })
    const coordinator: VoiceCoordinator = { async request(request) {
      const scope = [request.script_id, request.character_id, request.voice_period_id].join(':')
      let state = states.get(scope)
      if (request.action === 'acquire' && state === undefined) {
        state = { owner: account, key: request.operation_key, lease: 'a'.repeat(43), state: 'reserved',
          ...(request.registration_sha256 === undefined ? {} : { digest: request.registration_sha256 }) }
        states.set(scope, state)
      }
      if (state === undefined) return readVoiceCoordination({ ...request, state: 'available' }, request)
      const owner = state.owner === account && state.key === request.operation_key
      if (!owner && state.state !== 'ready') return readVoiceCoordination({ ...request, state: 'busy', blocking_state: state.state }, request)
      let startedNow: boolean | undefined
      if (request.action === 'start') {
        if (!owner || request.lease_id !== state.lease) throw new Error('Lease rejected')
        startedNow = state.state === 'reserved'
        state.state = 'submitted'
      }
      if (request.action === 'complete') {
        if (!owner || request.lease_id !== state.lease || state.state !== 'submitted') throw new Error('Completion rejected')
        if (request.asset_id === undefined) throw new Error('Missing completion identity')
        state.state = 'ready'; state.assetId = request.asset_id
      }
      if (request.action === 'abandon' && owner && state.state === 'reserved') {
        states.delete(scope); return readVoiceCoordination({ ...request, state: 'available' }, request)
      }
      const row = inventory.find(asset => asset.id === state.assetId)
      return readVoiceCoordination({ state: state.state, script_id: request.script_id, character_id: request.character_id,
        voice_period_id: request.voice_period_id, owner_operation: owner, ...(owner ? { lease_id: state.lease } : {}),
        ...(startedNow === undefined ? {} : { started_now: startedNow }),
        ...(row === undefined ? {} : { asset: { asset_id: row.id, script_id: row.scriptId, asset_type: 4,
          name: row.assetName, url: row.url, registration_sha256: state.digest,
          character_id: request.character_id, voice_period_id: request.voice_period_id,
          voice_slot_tag: encodeVoiceSlot(request.script_id, request.character_id, request.voice_period_id) } }) }, request)
    } }
    clients.push({ client, ledger: new JubianLedger({ root }), coordinator })
  }
  return { clients, posts, inventory }
}
const registration = (f: Awaited<ReturnType<typeof sharedFixture>>, account: number, extra = {}) => {
  const current = f.clients[account]
  if (!current) throw new Error('Missing independent client fixture')
  return registerAudioAsset(current.client, current.ledger, { ...sharedArgs, ...extra }, sharedLimits, current.coordinator)
}

it('reuses the existing structured voice slot across independent account ledgers without another POST', async () => {
  const f = await sharedFixture()
  const first = await registration(f, 0)
  expect(first).toMatchObject({ canonical_voice_asset_id: 101, registration_created_asset_id: 101,
    reuse_current: false, shared_slot_verified: true, speaker_verified: false, atomic_registration: false })
  expect(first.canonical_voice_asset).toMatchObject({ name: args.asset_name, url: args.asset_url, voice_slot_tag: slotTag() })
  expect(f.posts[0]).toEqual(body)
  const second = await registration(f, 1, { asset_name: '另一个成员的样本', asset_url: 'https://media.example/collaborator.wav',
    idempotency_key: 'second-key' })
  expect(second).toMatchObject({ outcome: 'not_submitted', status: 'reuse_current', canonical_voice_asset_id: 101,
    registration_created_asset_id: null, created_asset_id: null, reuse_current: true, duplicate_assets: [] })
  expect(f.posts).toHaveLength(1)
  expect(await f.clients[1]?.ledger.records()).toEqual([])
  expect(await registration(f, 0)).toMatchObject({ replayed: true, canonical_voice_asset_id: 101, registration_created_asset_id: 101 })
  expect(f.posts).toHaveLength(1)
})

it('allows only one POST across independent Muse accounts racing for an empty slot', async () => {
  const f = await sharedFixture([], true)
  const results = await Promise.all([registration(f, 0), registration(f, 1, { asset_name: '成员二样本',
    asset_url: 'https://media.example/other.wav', idempotency_key: 'concurrent-second' })])
  expect(f.posts).toHaveLength(1)
  expect(f.inventory).toHaveLength(1)
  expect(results.some(result => result.status === 'coordination_busy')).toBe(true)
  expect(results.some(result => result.exclusive_registration === true)).toBe(true)
  expect(await registration(f, 1, { asset_name: '成员二样本', asset_url: 'https://media.example/other.wav',
    idempotency_key: 'concurrent-second' })).toMatchObject({ canonical_voice_asset_id: 101,
    reuse_current: f.inventory[0]?.url !== 'https://media.example/other.wav' })
  expect(f.posts).toHaveLength(1)
})

it('recovers the existing short-named sample by project, exact name and uploaded URL without another provider write', async () => {
  const f = await sharedFixture([{ ...asset, id: 384761 }])
  const recovered = await registration(f, 0)
  expect(recovered).toMatchObject({ outcome: 'not_submitted', verified_readback: true, created_asset_id: null,
    canonical_voice_asset_id: 384761, exclusive_registration: true, reuse_current: true })
  const colleague = await registration(f, 1, { idempotency_key: 'another-account', asset_url: 'https://media.example/other.wav' })
  expect(colleague).toMatchObject({ status: 'reuse_current', canonical_voice_asset_id: 384761 })
  expect(f.posts).toEqual([])
})

it('reports ambiguous matching samples without registering another copy', async () => {
  const f = await sharedFixture([{ ...asset, id: 6 }, { ...asset, id: 7 }])
  await expect(registration(f, 0)).rejects.toThrow('Multiple existing audio')
  expect(f.posts).toEqual([])
})

it.each(['contract', 'network', 'unavailable'])('keeps a previously uploaded short name when its adoption start fails: %s', async (failure) => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [asset] }) })
  const coordinator: VoiceCoordinator = { async request(request) {
    if (request.action !== 'start') return await permissiveCoordinator().request(request)
    if (failure === 'contract') throw new JubianError('CONTRACT_CHANGED', 'Unverified lease')
    if (failure === 'network') throw new VoiceCoordinationUnavailableError('network')
    throw new Error('Transport interrupted')
  } }
  const result = registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)
  if (failure === 'contract') await expect(result).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  else expect(await result).toMatchObject({ status: 'coordination_unavailable', reason_code: failure })
  expect(f.requests.filter(request => request.startsWith('POST'))).toHaveLength(0)
})

it('keeps child and adult slots separate and does not adopt an ordinary same-name asset', async () => {
  const f = await sharedFixture([{ ...asset, url: 'https://media.example/unrelated.wav' }, sharedAsset(9, 'child')])
  const result = await registration(f, 0)
  expect(result).toMatchObject({ canonical_voice_asset_id: 101, registration_created_asset_id: 101, reuse_current: false })
  expect(f.posts).toHaveLength(1)
  expect(await registration(f, 1, { voice_period_id: 'child' })).toMatchObject({ canonical_voice_asset_id: 9, reuse_current: true })
  expect(f.posts).toHaveLength(1)
})

it('selects the lowest slot ID across complete pages regardless of names or inventory order', async () => {
  const f = await sharedFixture([sharedAsset(8), sharedAsset(7, 'adult', { assetName: `别名 ${slotTag()}` }), sharedAsset(9)])
  const result = await registration(f, 0)
  expect(result).toMatchObject({ canonical_voice_asset_id: 7, registration_created_asset_id: null, reuse_current: true })
  expect(result.duplicate_assets).toMatchObject([{ asset_id: 8 }, { asset_id: 9 }])
  expect(f.posts).toEqual([])
})

const invalidSharedIdentities: { character_id?: string; voice_period_id?: string }[] = [
  { voice_period_id: 'adult' }, { character_id: 'zhou' },
  { character_id: '', voice_period_id: 'adult' }, { character_id: 'zhou', voice_period_id: ' ' },
]
it.each(invalidSharedIdentities)('rejects incomplete or blank shared identities %j before inventory reads', async (identity) => {
  const f = await fixture()
  await expect(registerAudioAsset(f.client, f.ledger, { ...args, ...identity }, limits)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(f.requests).toEqual([])
})

it.each([{}, { character_id: 'zhou', voice_period_id: 'adult' }])('rejects caller-written reserved tags in asset_name %j', async (identity) => {
  const f = await fixture()
  await expect(registerAudioAsset(f.client, f.ledger, { ...args, ...identity, asset_name: `伪造 ${slotTag()}` }, limits))
    .rejects.toThrow('reserved Muse voice slot tag')
  expect(f.requests).toEqual([])
})

it('does not register against incomplete shared inventory even if one visible row already matches the slot', async () => {
  const f = await fixture({ pages: () => ({ total: 3, rows: [sharedAsset(7)] }) })
  await expect(registerAudioAsset(f.client, f.ledger, sharedArgs, { pageLimit: 1, pageSize: 1 })).rejects.toThrow('Incomplete')
  expect(f.requests.some(request => request.startsWith('POST'))).toBe(false)
})

it.each([null, 'broken', 'http://media.example/voice.wav', 'https://x:y@media.example/voice.wav',
  'https://media.example/voice.wav#hash', 'https://media.example/voice\\bad.wav'])('refuses unusable canonical slot URL %s without a replacement POST', async (url) => {
  const f = await sharedFixture([sharedAsset(7, 'adult', { url })])
  await expect(registration(f, 0)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.posts).toEqual([])
})

it('does not claim a canonical slot that post-send readback cannot find and keeps the original key', async () => {
  const f = await fixture({ pages: () => ({ total: 0, rows: [] }) })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, permissiveCoordinator())).toMatchObject({
    canonical_voice_asset_id: null,
    registration_created_asset_id: null, reuse_current: false, shared_slot_verified: false })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, permissiveCoordinator())).toMatchObject({
    replayed: true, canonical_voice_asset_id: null })
  expect(f.requests.filter(request => request.startsWith('POST'))).toHaveLength(1)
})

it('refuses a changed shared period or character under a prior key without another POST', async () => {
  const f = await sharedFixture()
  await registration(f, 0)
  await expect(registration(f, 0, { voice_period_id: 'child' })).rejects.toThrow('different audio registration request')
  await expect(registration(f, 0, { character_id: 'other' })).rejects.toThrow('different audio registration request')
  expect(f.posts).toHaveLength(1)
})


it.each([false, true])('checks a %s conflicting local claim arriving during shared-slot inventory before reuse', async (conflicting) => {
  const f = await fixture({ beforeRead: async (ledger) => {
    await ledger.begin({ idempotencyKey: args.idempotency_key, method: conflicting ? 'asset_remove' : 'asset_register',
      scriptId: 2708, requestSha256: bodyHash({ ...body, assetName: `${args.asset_name} ${slotTag()}` }) })
  }, pages: () => ({ total: 1, rows: [sharedAsset(7)] }) })
  const result = registerAudioAsset(f.client, f.ledger, sharedArgs, limits)
  if (conflicting) await expect(result).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  else expect(await result).toMatchObject({ replayed: true, outcome: 'unknown', canonical_voice_asset_id: 7, reuse_current: true })
  expect(f.requests.some(request => request.startsWith('POST'))).toBe(false)
})

function permissiveCoordinator(): VoiceCoordinator {
  return { async request(request) {
    if (request.action === 'complete') throw new Error('Completion reply lost')
    return readVoiceCoordination({ ...request, state: request.action === 'acquire' ? 'reserved' : 'submitted',
      lease_id: 'a'.repeat(43), owner_operation: true, ...(request.action === 'start' ? { started_now: true } : {}) }, request)
  } }
}

it('retains the actual provider rejection and reconciles the original request without another registration', async () => {
  const f = await fixture({ businessCode: 500, pages: () => ({ total: 0, rows: [] }) })
  for (const replayed of [false, true]) {
    const outcome = await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, permissiveCoordinator())
    expect(outcome).toMatchObject({ replayed, outcome: 'unknown', verified_readback: false, created_asset_id: null,
      provider_http_status: 200, provider_business_code: 500, original_idempotency_key: args.idempotency_key })
  }
  expect(f.requests.filter(line => line.startsWith('POST'))).toEqual(['POST /prod-api/aigc/asset/batchAdd'])
})

it('does not silently register a phased voice when no coordinator is installed', async () => {
  const f = await fixture()
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits)).toMatchObject({ status: 'coordination_unavailable', outcome: 'not_submitted' })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
  expect(await f.ledger.records()).toEqual([])
})

it.each(['acquire', 'start'])('preserves a lost %s response without a new POST on the original key', async (action) => {
  const f = await fixture()
  let submitted = false
  const coordinator: VoiceCoordinator = { async request(request) {
    if (request.action === action) { submitted = request.action === 'start'; throw new Error('Lost response') }
    return readVoiceCoordination({ ...request, state: submitted ? 'submitted' : 'reserved', lease_id: 'a'.repeat(43), owner_operation: true }, request)
  } }
  const first = registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)
  expect(await first).toMatchObject({ status: 'coordination_unavailable', work_can_continue: true,
    submission_attempted: false, retry_registration: false, original_idempotency_key: args.idempotency_key })
  if (action === 'start') {
    expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({
      replayed: true, created_asset_id: null })
  }
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})

it.each(['replayed-start', 'changed-lease'])('does not send after %s permission', async (failure) => {
  const f = await fixture()
  const coordinator: VoiceCoordinator = { async request(request) {
    return readVoiceCoordination({ ...request, state: request.action === 'acquire' ? 'reserved' : 'submitted', owner_operation: true,
      lease_id: failure === 'changed-lease' && request.action === 'start' ? 'b'.repeat(43) : 'a'.repeat(43),
      ...(request.action === 'start' ? { started_now: failure !== 'replayed-start' } : {}) }, request)
  } }
  await expect(registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
  expect(await f.ledger.find(args.idempotency_key)).toMatchObject({ outcome: 'unknown' })
})

it('reconciles a submitted server operation even without a local claim instead of sending', async () => {
  const f = await fixture()
  const coordinator: VoiceCoordinator = { async request(request) {
    return readVoiceCoordination({ ...request, state: 'submitted', owner_operation: true, lease_id: 'a'.repeat(43) }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({ coordination_state: 'submitted', created_asset_id: null })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
  expect(await f.ledger.records()).toEqual([])
})

const readyAsset = { asset_id: 7, script_id: 2708, asset_type: 4, name: `${args.asset_name} ${slotTag()}`, url: args.asset_url,
  character_id: 'zhou', voice_period_id: 'adult', voice_slot_tag: slotTag() }
it('reuses a coordinated ready asset only after an exact provider GET', async () => {
  const f = await fixture({ getAsset: sharedAsset(7, 'adult', { assetName: readyAsset.name }) })
  const coordinator: VoiceCoordinator = { async request(request) {
    return readVoiceCoordination({ ...request, state: 'ready', asset: readyAsset }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({ status: 'reuse_current',
    exclusive_registration: true, canonical_voice_asset_id: 7 })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
  expect(f.requests).toContain('GET /prod-api/aigc/asset/7')
})
it('refuses stale coordination whose provider URL no longer matches', async () => {
  const f = await fixture({ getAsset: sharedAsset(7, 'adult', { assetName: readyAsset.name, url: 'https://media.example/changed.wav' }) })
  const coordinator: VoiceCoordinator = { async request(request) {
    return readVoiceCoordination({ ...request, state: 'ready', asset: readyAsset }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({
    status: 'voice_reference_pending', reason_code: 'asset-identity-changed', reuse_current: false, verified_readback: false })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})
it('returns available coordination as a pending registration without a local claim', async () => {
  const f = await fixture()
  const coordinator: VoiceCoordinator = { async request(request) {
    return readVoiceCoordination({ ...request, state: 'available' }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({ status: 'coordination_pending' })
  expect(await f.ledger.records()).toEqual([])
})
it('does not hide a coordinator scope contradiction', async () => {
  const f = await fixture()
  const coordinator: VoiceCoordinator = { async request() { throw new JubianError('CONTRACT_CHANGED', 'Scope mismatch') } }
  await expect(registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
})
it('keeps a prior local claim read-only when shared coordination is unavailable', async () => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [sharedAsset(7, 'adult', { assetName: readyAsset.name })] }) })
  await f.ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_register', scriptId: 2708,
    requestSha256: bodyHash({ ...body, assetName: readyAsset.name }) })
  const coordinator: VoiceCoordinator = { async request() { throw new Error('Unavailable') } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({
    replayed: true, created_asset_id: 7 })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})
it.each([false, true])('abandons only an unused reserved lease after a late local claim; failure=%s', async (failure) => {
  const f = await fixture(), calls: string[] = []
  const coordinator: VoiceCoordinator = { async request(request) {
    calls.push(request.action)
    if (request.action === 'acquire') {
      await f.ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_register', scriptId: 2708,
        requestSha256: bodyHash({ ...body, assetName: readyAsset.name }) })
      return readVoiceCoordination({ ...request, state: 'reserved', lease_id: 'a'.repeat(43), owner_operation: true }, request)
    }
    if (failure) throw new Error('Abandon reply lost')
    return readVoiceCoordination({ ...request, state: 'available' }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({ replayed: true })
  expect(calls).toEqual(['acquire', 'abandon'])
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})
it('preserves a late ordinary local claim without invoking any coordinator', async () => {
  const f = await fixture()
  const original = f.ledger.beginChecked.bind(f.ledger)
  vi.spyOn(f.ledger, 'beginChecked').mockImplementationOnce(async (key, prepare) => {
    await f.ledger.begin({ idempotencyKey: key, method: 'asset_register', scriptId: 2708, requestSha256: bodyHash(body) })
    return await original(key, prepare)
  })
  expect(await registerAudioAsset(f.client, f.ledger, args, limits)).toMatchObject({ replayed: true })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})
it.each(['not-ready', 'contract', 'unavailable', 'unavailable-read'])('retains the original operation after completion failure %s', async (failure) => {
  const f = await fixture({ pages: read => ({ total: read === 1 ? 0 : 1,
    rows: read === 1 ? [] : [sharedAsset(7, 'adult', { assetName: readyAsset.name })] }) })
  const coordinator: VoiceCoordinator = { async request(request) {
    if (request.action === 'read' && failure === 'unavailable-read') throw new Error('Read unavailable')
    if (request.action === 'complete') {
      if (failure === 'not-ready') return readVoiceCoordination({ ...request, state: 'available' }, request)
      if (failure === 'contract') throw new JubianError('CONTRACT_CHANGED', 'Exact readback failed')
      throw new Error('Response lost')
    }
    return await permissiveCoordinator().request(request)
  } }
  const result = registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)
  if (failure.startsWith('unavailable')) expect(await result).toMatchObject({ created_asset_id: 7, coordination_state: 'submitted' })
  else await expect(result).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.requests.filter(row => row.startsWith('POST'))).toHaveLength(1)
})

it('reads back a replayed voice registration when the completion response was lost', async () => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [sharedAsset(7, 'adult', { assetName: readyAsset.name })] }) })
  await f.ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_register', scriptId: 2708,
    requestSha256: bodyHash({ ...body, assetName: readyAsset.name }) })
  let ready = false
  const request = vi.fn<VoiceCoordinator['request']>(async (call) => {
    if (call.action === 'complete') {
      ready = true
      throw new Error('Response lost after completion')
    }
    return readVoiceCoordination(ready ? { ...call, state: 'ready', asset: readyAsset, owner_operation: true, lease_id: 'a'.repeat(43) }
      : { ...call, state: 'submitted', lease_id: 'a'.repeat(43), owner_operation: true }, call)
  })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, { request })).toMatchObject({
    replayed: true, coordination_state: 'ready', exclusive_registration: true, canonical_voice_asset_id: 7,
  })
  expect(request.mock.calls.map(([call]) => call.action)).toEqual(['read', 'complete', 'read'])
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
  expect(await f.ledger.records()).toHaveLength(1)
})

const differentReadyAsset = { ...readyAsset, asset_id: 8, name: '替代声线 ' + slotTag(), url: 'https://media.example/other.wav' }
it.each([
  { label: 'other operation', owner_operation: undefined, lease_id: undefined, asset: differentReadyAsset },
  { label: 'other lease', owner_operation: true, lease_id: 'b'.repeat(43), asset: readyAsset },
  { label: 'other asset', owner_operation: true, lease_id: 'a'.repeat(43), asset: differentReadyAsset },
  { label: 'changed name', owner_operation: true, lease_id: 'a'.repeat(43), asset: { ...readyAsset, name: differentReadyAsset.name } },
  { label: 'changed URL', owner_operation: true, lease_id: 'a'.repeat(43), asset: { ...readyAsset, url: differentReadyAsset.url } },
])('keeps completion unresolved if the fallback read returns $label', async ({ label: _label, ...receipt }) => {
  const f = await fixture({ pages: (_read, page) => ({ total: 2,
    rows: page === 1 ? [sharedAsset(7, 'adult', { assetName: readyAsset.name })]
      : [sharedAsset(8, 'adult', { assetName: differentReadyAsset.name, url: differentReadyAsset.url })] }) })
  await f.ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_register', scriptId: 2708,
    requestSha256: bodyHash({ ...body, assetName: readyAsset.name }) })
  let completeAttempted = false
  const request = vi.fn<VoiceCoordinator['request']>(async (call) => {
    if (call.action === 'complete') {
      completeAttempted = true
      throw new Error('Completion reply lost')
    }
    return readVoiceCoordination(completeAttempted ? { ...call, state: 'ready', ...receipt }
      : { ...call, state: 'submitted', lease_id: 'a'.repeat(43), owner_operation: true }, call)
  })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, { request })).toMatchObject({
    replayed: true, coordination_state: 'submitted', exclusive_registration: false,
    registration_created_asset_id: 7, canonical_voice_asset_id: 7, shared_slot_verified: true,
  })
  expect(request.mock.calls.map(([call]) => call.action)).toEqual(['read', 'complete', 'read'])
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
  expect(f.requests).not.toContain('GET /aigc/asset/8')
  expect(await f.ledger.records()).toHaveLength(1)
})

it.each(['sign-in-required', 'account-changed', 'not-configured', 'network', 'unavailable'] as const)('keeps %s pending local to registration before a start permission', async (reason) => {
  const f = await fixture()
  const coordinator: VoiceCoordinator = { async request(request) {
    if (request.action === 'acquire') return await permissiveCoordinator().request(request)
    throw new VoiceCoordinationUnavailableError(reason)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({
    status: 'coordination_unavailable', reason_code: reason, work_can_continue: true, failure_scope: 'voice_registration',
    submission_attempted: false, retry_registration: false, original_idempotency_key: args.idempotency_key,
  })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
  expect(await f.ledger.find(args.idempotency_key)).toMatchObject({ outcome: 'unknown' })
})


it('does not reuse or automatically replace a shared slot that the list explicitly marks deleted', async () => {
  const deleted = sharedAsset(13, 'adult', { delFlag: '1' })
  const f = await fixture({ pages: () => ({ total: 1, rows: [deleted] }), getAsset: { ...deleted, delFlag: '0' } })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits)).toMatchObject({ status: 'voice_reference_pending',
    reason_code: 'asset-deleted', pending_asset_id: 13, reuse_current: false, shared_slot_verified: false,
    submission_attempted: false, work_can_continue: true })
  expect(f.requests).toEqual(['GET /prod-api/aigc/asset/list'])
  expect(await f.ledger.records()).toEqual([])
})

it.each([false, true])('requires the gateway and a matching deleted asset before replacement; short name=%s', async (shortName) => {
  const deleted = sharedAsset(13, 'adult', { delFlag: '1', ...(shortName ? { assetName: '原版声线' } : {}) })
  const added = { ...asset, assetName: `${args.asset_name} ${slotTag()}` }
  const f = await fixture({ pages: read => ({ total: read === 1 ? 1 : 2, rows: read === 1 ? [deleted] : [deleted, added] }) })
  const actions: string[] = []
  const coordinator: VoiceCoordinator = { async request(request) {
    actions.push(request.action)
    const ready = request.action === 'complete' || request.action === 'read'
    return readVoiceCoordination({ ...request, state: ready ? 'ready' : request.action === 'acquire' ? 'reserved' : 'submitted',
      owner_operation: true, lease_id: 'a'.repeat(43), replaces_asset_id: 13,
      ...(shortName ? { replaces_registration_sha256: bodyHash({ name: deleted.assetName, url: deleted.url }) } : {}),
      ...(request.action === 'start' ? { started_now: true } : {}),
      ...(ready ? { asset: { asset_id: 7, script_id: 2708, asset_type: 4, name: added.assetName, url: added.url,
        character_id: 'zhou', voice_period_id: 'adult', voice_slot_tag: slotTag() } } : {}) }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, { pageLimit: 1, pageSize: 10 }, coordinator))
    .toMatchObject({ outcome: 'accepted', created_asset_id: 7, canonical_voice_asset_id: 7,
      exclusive_registration: true, shared_slot_verified: true, duplicate_assets: shortName ? [] : [{ asset_id: 13, liveness: 'deleted' }] })
  expect(actions).toEqual(['acquire', 'start', 'complete'])
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, { pageLimit: 1, pageSize: 10 }, coordinator))
    .toMatchObject({ replayed: true, created_asset_id: 7, canonical_voice_asset_id: 7, exclusive_registration: true })
  expect(f.requests.filter(request => request.startsWith('POST'))).toHaveLength(1)
})

it.each([
  { marker: undefined, listed: true }, { marker: 99, listed: true }, { marker: 13, listed: false },
])('abandons a replacement reservation without matching deleted inventory evidence %j', async ({ marker, listed }) => {
  const deleted = sharedAsset(13, 'adult', { delFlag: '1' })
  const f = await fixture({ pages: () => ({ total: listed ? 1 : 0, rows: listed ? [deleted] : [] }) })
  const actions: string[] = []
  const coordinator: VoiceCoordinator = { async request(request) {
    actions.push(request.action)
    return readVoiceCoordination(request.action === 'abandon' ? { ...request, state: 'available' }
      : { ...request, state: 'reserved', lease_id: 'a'.repeat(43), owner_operation: true,
        ...(marker === undefined ? {} : { replaces_asset_id: marker }) }, request)
  } }
  const result = await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)
  expect(result).toMatchObject({ status: 'voice_reference_pending', submission_attempted: false,
    reason_code: marker === undefined ? 'asset-deleted' : 'asset-identity-changed' })
  expect(result.next).toContain(marker === undefined ? '网关未授权' : '客户端未核实')
  expect(f.requests).toEqual(['GET /prod-api/aigc/asset/list', ...(marker === undefined ? [] : [`GET /prod-api/aigc/asset/${marker}`])])
  expect(actions).toEqual(['acquire', 'abandon'])
  expect(await f.ledger.records()).toEqual([])
  expect(f.requests.some(request => request.startsWith('POST'))).toBe(false)
})

const retiredVoice = { ...asset, id: 13, assetName: 'Previous sample', url: 'https://media.invalid/previous.wav', delFlag: '1' }
const retiredGet = 'GET /prod-api/aigc/asset/13'
const replacementPost = 'POST /prod-api/aigc/asset/batchAdd'

async function omittedRetirement(detail: (read: number) => unknown, mode: 'digest' | 'tag' | 'unauthorized' = 'digest') {
  let reads = 0, ready = false
  // The complete list contains only live assets, including the new row after the first POST.
  const f = await fixture({ getAssetById: id => id === retiredVoice.id ? detail(++reads) : id === asset.id ? asset : null })
  const actions: string[] = []
  const coordinator: VoiceCoordinator = { async request(request) {
    actions.push(request.action)
    if (request.action === 'abandon' || mode === 'unauthorized') {
      return readVoiceCoordination({ ...request, state: 'available' }, request)
    }
    if (request.action === 'complete') ready = true
    return readVoiceCoordination({ ...request, state: ready ? 'ready' : request.action === 'acquire' ? 'reserved' : 'submitted',
      owner_operation: true, lease_id: 'a'.repeat(43), replaces_asset_id: retiredVoice.id,
      ...(mode === 'tag' ? {} : { replaces_registration_sha256: bodyHash({ name: retiredVoice.assetName, url: retiredVoice.url }) }),
      ...(request.action === 'start' ? { started_now: true } : {}),
      ...(ready ? { asset: { asset_id: asset.id, script_id: args.script_id, asset_type: 4, name: asset.assetName, url: asset.url,
        registration_sha256: bodyHash({ name: asset.assetName, url: asset.url }), character_id: sharedArgs.character_id,
        voice_period_id: sharedArgs.voice_period_id, voice_slot_tag: slotTag() } } : {}) }, request)
  } }
  return { ...f, actions, run: () => registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator) }
}

it.each(['digest', 'tag'] as const)('rechecks an omitted retirement before and after registration and replays once: %s', async (mode) => {
  const f = await omittedRetirement(() => mode === 'tag' ? { ...retiredVoice, assetName: 'Previous ' + slotTag() }
    : { ...retiredVoice, asset_id: String(retiredVoice.id), script_id: args.script_id, asset_type: 4 }, mode)
  expect(await f.run()).toMatchObject({ outcome: 'accepted', replayed: false, created_asset_id: asset.id,
    canonical_voice_asset_id: asset.id, shared_slot_verified: true, exclusive_registration: true, paid_requests: 0 })
  const post = f.requests.indexOf(replacementPost)
  expect(f.requests.slice(0, post)).toContain(retiredGet)
  expect(f.requests.slice(post + 1)).toContain(retiredGet)
  expect(f.requests).toContain('GET /prod-api/aigc/asset/7')
  expect(f.actions).toEqual(['acquire', 'start', 'complete'])
  expect(await f.run()).toMatchObject({ replayed: true, created_asset_id: asset.id, canonical_voice_asset_id: asset.id,
    shared_slot_verified: true, exclusive_registration: true, paid_requests: 0 })
  expect(f.requests.filter(call => call === retiredGet)).toHaveLength(3)
  expect(f.actions).toEqual(['acquire', 'start', 'complete', 'read'])
  expect(f.requests.filter(call => !call.startsWith('GET'))).toEqual([replacementPost])
  expect(await f.ledger.records()).toHaveLength(1)
})

it('keeps a ready replay pending on a conflicting hidden identity without registering again', async () => {
  const f = await omittedRetirement(read => read === 3 ? { ...retiredVoice, url: asset.url } : retiredVoice)
  expect(await f.run()).toMatchObject({ outcome: 'accepted', shared_slot_verified: true })
  expect(await f.run()).toMatchObject({ status: 'voice_reference_pending', reason_code: 'asset-identity-changed',
    replayed: true, submission_attempted: false, shared_slot_verified: false, retry_registration: false })
  expect(await f.run()).toMatchObject({ replayed: true, shared_slot_verified: true, canonical_voice_asset_id: asset.id })
  expect(f.actions).toEqual(['acquire', 'start', 'complete', 'read', 'read'])
  expect(f.requests.filter(call => !call.startsWith('GET'))).toEqual([replacementPost])
  expect(await f.ledger.records()).toHaveLength(1)
})

it.each([
  { label: 'active', detail: { ...retiredVoice, delFlag: '0' } },
  { label: 'conflicting asset IDs', detail: { ...retiredVoice, asset_id: 12 } },
  { label: 'conflicting project IDs', detail: { ...retiredVoice, script_id: 99 } },
  { label: 'conflicting categories', detail: { ...retiredVoice, asset_type: 1 } },
  { label: 'missing legacy URL', detail: { ...retiredVoice, url: null, assetName: 'Old ' + slotTag() }, tagged: true },
  { label: 'conflicting deletion flags', detail: { ...retiredVoice, deleted: false } },
  { label: 'missing', detail: null },
  { label: 'wrong category', detail: { ...retiredVoice, assetType: 1 } },
  { label: 'wrong project', detail: { ...retiredVoice, scriptId: 99 } },
  { label: 'wrong ID', detail: { ...retiredVoice, id: 14 } },
  { label: 'changed name', detail: { ...retiredVoice, assetName: 'Other' } },
  { label: 'changed source digest', detail: { ...retiredVoice, url: asset.url } },
  { label: 'wrong period', detail: { ...retiredVoice, assetName: 'Other ' + slotTag('child') }, tagged: true },
  { label: 'wrong character', detail: { ...retiredVoice, assetName: 'X ' + encodeVoiceSlot(args.script_id, 'other', 'adult') }, tagged: true },
  { label: 'network', detail: undefined },
])('abandons an omitted retirement without posting on $label', async ({ detail, tagged }) => {
  const f = await omittedRetirement(() => {
    if (detail === undefined) throw new Error('Offline detail failure')
    return detail
  }, tagged ? 'tag' : 'digest')
  expect(await f.run()).toMatchObject({ status: 'voice_reference_pending', pending_asset_id: retiredVoice.id,
    submission_attempted: false, reuse_current: false, shared_slot_verified: false, retry_registration: false })
  expect(f.requests).toEqual(['GET /prod-api/aigc/asset/list', retiredGet])
  expect(f.actions).toEqual(['acquire', 'abandon'])
  expect(await f.ledger.records()).toEqual([])
})

it('does not infer an omitted retirement or create a replacement without gateway permission', async () => {
  const f = await omittedRetirement(() => retiredVoice, 'unauthorized')
  const result = await f.run()
  expect(result).toMatchObject({ status: 'coordination_pending', submission_attempted: false })
  expect(result.next).toContain('网关尚未允许')
  expect(f.actions).toEqual(['acquire'])
  expect(f.requests).toEqual(['GET /prod-api/aigc/asset/list'])
  expect(await f.ledger.records()).toEqual([])
})

it.each(['restored', 'offline'])('reconciles the original key after an omitted retirement becomes %s after POST', async (mode) => {
  const f = await omittedRetirement((read) => {
    if (read !== 2) return retiredVoice
    if (mode === 'offline') throw new Error('Lost second detail read')
    return { ...retiredVoice, delFlag: '0' }
  })
  expect(await f.run()).toMatchObject({ status: 'voice_reference_pending', pending_asset_id: retiredVoice.id,
    original_idempotency_key: args.idempotency_key, outcome: 'accepted', submission_attempted: true, created_asset_id: asset.id,
    shared_slot_verified: false, reuse_current: false, retry_registration: false })
  expect(f.actions).toEqual(['acquire', 'start'])
  expect(f.requests.filter(call => call === retiredGet)).toHaveLength(2)
  expect(await f.run()).toMatchObject({ replayed: true, canonical_voice_asset_id: asset.id,
    exclusive_registration: true, shared_slot_verified: true, paid_requests: 0 })
  expect(f.actions).toEqual(['acquire', 'start', 'read', 'complete'])
  expect(f.requests.filter(call => call === retiredGet)).toHaveLength(3)
  expect(f.requests.filter(call => !call.startsWith('GET'))).toEqual([replacementPost])
  expect(await f.ledger.records()).toHaveLength(1)
})

it.each(['network', 'exception', 'not-available'])('reports a failed unused replacement abandonment without claiming or posting: %s', async (failure) => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [sharedAsset(13, 'adult', { delFlag: '1' })] }) })
  const coordinator: VoiceCoordinator = { async request(request) {
    if (request.action === 'abandon') {
      if (failure === 'network') throw new VoiceCoordinationUnavailableError('network')
      if (failure === 'exception') throw new Error('private remote body')
    }
    return readVoiceCoordination({ ...request, state: 'reserved', lease_id: 'a'.repeat(43), owner_operation: true }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator))
    .toMatchObject({ status: 'coordination_unavailable', reason_code: failure === 'network' ? 'network' : 'unavailable',
      submission_attempted: false, retry_registration: false })
  expect(await f.ledger.records()).toEqual([])
  expect(f.requests.some(request => request.startsWith('POST'))).toBe(false)
})

it('does not POST if replacement permission changes between acquisition and start', async () => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [sharedAsset(13, 'adult', { delFlag: '1' })] }) })
  const coordinator: VoiceCoordinator = { async request(request) {
    return readVoiceCoordination({ ...request, state: request.action === 'acquire' ? 'reserved' : 'submitted',
      lease_id: 'a'.repeat(43), owner_operation: true,
      ...(request.action === 'acquire' ? { replaces_asset_id: 13 } : { started_now: true, replaces_asset_id: 14 }) }, request)
  } }
  await expect(registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(f.requests.some(request => request.startsWith('POST'))).toBe(false)
  expect(await f.ledger.find(args.idempotency_key)).toMatchObject({ method: 'asset_register', outcome: 'unknown' })
})

it('excludes a deleted lower ID and verifies the next active candidate through its exact detail endpoint', async () => {
  const f = await fixture({ pages: (_read, page) => ({ total: 2,
    rows: [page === 1 ? sharedAsset(13, 'adult', { delFlag: 1 }) : sharedAsset(14)] }) })
  const result = await registerAudioAsset(f.client, f.ledger, sharedArgs, limits)
  expect(result).toMatchObject({ canonical_voice_asset_id: 14, shared_slot_verified: true, reuse_current: true,
    canonical_voice_asset: { liveness: 'active' } })
  expect(f.requests).toContain('GET /prod-api/aigc/asset/14')
  expect(f.requests).not.toContain('GET /prod-api/aigc/asset/13')
  expect(f.requests.some(row => row.startsWith('POST'))).toBe(false)
})

const failedDetails: { label: string; detail: unknown; protocol?: boolean; reason?: string }[] = [
  { label: 'missing', detail: null, reason: 'asset-missing' },
  { label: 'deleted', detail: sharedAsset(13, 'adult', { delFlag: '1' }), reason: 'asset-deleted' },
  { label: 'ambiguous flag', detail: sharedAsset(13, 'adult', { delFlag: 'pending' }), reason: 'asset-liveness-unknown' },
  { label: 'null deleted flag', detail: sharedAsset(13, 'adult', { deleted: null }), reason: 'asset-liveness-unknown' },
  { label: 'conflicting deleted flag', detail: sharedAsset(13, 'adult', { deleted: true }), reason: 'asset-liveness-unknown' },
  { label: 'URL drift', detail: sharedAsset(13, 'adult', { url: 'https://media.example/replaced.wav' }), reason: 'asset-identity-changed' },
  { label: 'name drift', detail: sharedAsset(13, 'adult', { assetName: `新的声音 ${slotTag()}` }), reason: 'asset-identity-changed' },
  { label: 'period drift', detail: sharedAsset(13, 'child'), reason: 'asset-identity-changed' },
  { label: 'character drift', detail: sharedAsset(13, 'adult', { assetName: `声音 ${encodeVoiceSlot(2708, 'other', 'adult')}` }),
    reason: 'asset-identity-changed' },
  { label: 'project drift', detail: sharedAsset(13, 'adult', { scriptId: 2709 }), protocol: true },
  { label: 'category drift', detail: sharedAsset(13, 'adult', { assetType: 1 }), protocol: true },
  { label: 'asset ID drift', detail: sharedAsset(14), protocol: true },
]
it.each(failedDetails)('requires exact active detail before existing-slot reuse: $label', async ({ detail, protocol, reason }) => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [sharedAsset(13)] }), getAsset: detail })
  const result = registerAudioAsset(f.client, f.ledger, sharedArgs, limits)
  if (protocol) await expect(result).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  else expect(await result).toMatchObject({ status: 'voice_reference_pending', reason_code: reason, reuse_current: false,
    verified_readback: false, shared_slot_verified: false, submission_attempted: false, retry_registration: false,
    canonical_voice_asset_id: null, work_can_continue: true, failure_scope: 'voice_registration', original_idempotency_key: args.idempotency_key })
  expect(f.requests).toEqual(['GET /prod-api/aigc/asset/list', 'GET /prod-api/aigc/asset/13'])
  expect(await f.ledger.records()).toEqual([])
})

it('recovers an exact same-project slot without a deletion flag and warns about missing evidence', async () => {
  const unknown = sharedAsset(13, 'adult', { delFlag: undefined })
  const f = await fixture({ pages: () => ({ total: 1, rows: [unknown] }) })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits)).toMatchObject({ canonical_voice_asset_id: 13,
    shared_slot_verified: true, warnings: [expect.any(String)] })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})

it('allows unknown list liveness to be resolved by exact affirmative provider detail', async () => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [sharedAsset(13, 'adult', { delFlag: undefined })] }),
    getAsset: sharedAsset(13, 'adult', { delFlag: 0 }) })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits)).toMatchObject({ canonical_voice_asset_id: 13,
    shared_slot_verified: true, verified_readback: true, canonical_voice_asset: { liveness: 'active' } })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})

it.each(['1', 'pending'])('does not adopt a coordinated ready asset whose detail deletion evidence is %s', async (delFlag) => {
  const f = await fixture({ getAsset: sharedAsset(7, 'adult', { assetName: readyAsset.name, delFlag }) })
  const coordinator: VoiceCoordinator = { async request(request) {
    return readVoiceCoordination({ ...request, state: 'ready', asset: readyAsset }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({ status: 'voice_reference_pending',
    reason_code: delFlag === '1' ? 'asset-deleted' : 'asset-liveness-unknown', reuse_current: false, submission_attempted: false })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})


it('keeps acquisition account/network failure scoped without sending registration', async () => {
  const f = await fixture()
  const coordinator: VoiceCoordinator = { async request() { throw new VoiceCoordinationUnavailableError('network') } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({
    status: 'coordination_unavailable', reason_code: 'network', work_can_continue: true, submission_attempted: false })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})

it('reports the deleted slot ID on a coordination outage without creating or reusing a voice', async () => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [sharedAsset(13, 'adult', { delFlag: '1' })] }) })
  const coordinator: VoiceCoordinator = { async request() { throw new VoiceCoordinationUnavailableError('network') } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({
    status: 'voice_reference_pending', reason_code: 'asset-deleted', pending_asset_id: 13, submission_attempted: false })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})

it('retains the created receipt and original key when post-send voice liveness remains unverified', async () => {
  const f = await fixture({
    pages: read => ({ total: read === 1 ? 0 : 1, rows: read === 1 ? [] : [sharedAsset(7, 'adult', { assetName: readyAsset.name })] }),
    getAsset: sharedAsset(7, 'adult', { assetName: readyAsset.name, delFlag: 'ambiguous' }),
  })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, permissiveCoordinator())).toMatchObject({
    status: 'voice_reference_pending', outcome: 'accepted', reason_code: 'asset-liveness-unknown', canonical_voice_asset_id: null,
    registration_created_asset_id: 7, submission_attempted: true, replayed: false, reuse_current: false,
    original_idempotency_key: args.idempotency_key, work_can_continue: true })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, permissiveCoordinator())).toMatchObject({
    status: 'voice_reference_pending', registration_created_asset_id: 7, submission_attempted: false, replayed: true })
  expect(f.requests.filter(row => row.startsWith('POST'))).toHaveLength(1)
})


it('retains the lowest deleted ID for exact reconciliation rather than guessing a replacement', async () => {
  const f = await fixture({ pages: (_read, page) => ({ total: 2, rows: [sharedAsset(page === 1 ? 17 : 13, 'adult', { delFlag: '1' })] }) })
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits)).toMatchObject({ status: 'voice_reference_pending',
    reason_code: 'asset-deleted', pending_asset_id: 13, canonical_voice_asset_id: null, reuse_current: false, submission_attempted: false })
  expect(f.requests.some(row => row.startsWith('POST'))).toBe(false)
})

it('does not publish a newly registered deleted list row as a ready shared voice even if detail claims active', async () => {
  const f = await fixture({ pages: read => ({ total: read === 1 ? 0 : 1,
    rows: read === 1 ? [] : [sharedAsset(7, 'adult', { assetName: readyAsset.name, delFlag: '1' })] }),
  getAsset: sharedAsset(7, 'adult', { assetName: readyAsset.name }) })
  const coordinator = permissiveCoordinator(), calls: string[] = []
  const tracked: VoiceCoordinator = { async request(request) { calls.push(request.action); return await coordinator.request(request) } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, tracked)).toMatchObject({ status: 'voice_reference_pending',
    reason_code: 'asset-deleted', pending_asset_id: 7, registration_created_asset_id: 7, submission_attempted: true })
  expect(calls).not.toContain('complete')
  expect(f.requests.filter(row => row.startsWith('POST'))).toHaveLength(1)
})


it.each([true, false])('does not reuse a retired ready asset even when the submitted name matches=%s', async (sameName) => {
  const f = await fixture({ pages: () => ({ total: 1, rows: [sharedAsset(7, 'adult', { assetName: sameName ? readyAsset.name : 'An older display name', delFlag: '1' })] }),
    getAsset: sharedAsset(7, 'adult', { assetName: readyAsset.name }) })
  await f.ledger.begin({ idempotencyKey: args.idempotency_key, method: 'asset_register', scriptId: 2708,
    requestSha256: bodyHash({ ...body, assetName: readyAsset.name }) })
  const coordinator: VoiceCoordinator = { async request(request) {
    return readVoiceCoordination({ ...request, state: 'ready', asset: readyAsset }, request)
  } }
  expect(await registerAudioAsset(f.client, f.ledger, sharedArgs, limits, coordinator)).toMatchObject({
    status: 'voice_reference_pending', reason_code: 'asset-deleted', pending_asset_id: 7, canonical_voice_asset_id: null,
    reuse_current: false, submission_attempted: false, replayed: true })
  expect(f.requests.filter(row => row.startsWith('POST'))).toEqual([])
})
