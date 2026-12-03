/** A card write is refused when someone changed the card after this conversation read it. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { CardReads, cardContent } from '../src/card-reads.ts'
import { storyboardMethod } from '../src/methods.ts'

type Row = Record<string, unknown>
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(async (root) => { await rm(root, { recursive: true, force: true }) })) })

const CARD: Row = { id: 916953, scriptId: 2708, episodeId: 9, storyboardName: 'EP01-P1', sortOrder: 0, isGenerate: 1,
  updateBy: '小王', updateTime: '2026-12-02 10:00:00',
  modelConfig: JSON.stringify({ prompt: '@[陈山](lead) 走进雨里', modelId: 'doubao-seedance-2-0-260128', duration: 5 }),
  storyboardMaterialList: [{ id: 1, materialKey: 'lead', assetId: 'hs-1', updateTime: 'x' }] }

it('compares only what a person edits, and names the changed fields and who changed them', () => {
  const reads = new CardReads(2)
  expect(reads.changed('a', 1, CARD)).toBeUndefined()
  reads.remember('a', 1, CARD)
  expect(reads.changed('a', 1, { ...CARD, isGenerate: 0, updateTime: 'later', videoSubTaskList: [1],
    storyboardMaterialList: [{ id: 2, materialKey: 'lead', assetId: 'hs-1', updateTime: 'y' }] })).toBeUndefined()
  expect(reads.changed('a', 1, { ...CARD, storyboardName: 'EP01-P9', updateBy: '小李', updateTime: '2026-12-02 10:05:00',
    modelConfig: JSON.stringify({ prompt: '改了', modelId: 'doubao-seedance-2-0-260128', duration: 8, ratio: '9:16' }) }))
    .toEqual({ changed_by: '小李', changed_at: '2026-12-02 10:05:00',
      changed_fields: ['storyboardName', 'modelConfig.duration', 'modelConfig.prompt', 'modelConfig.ratio'] })
  expect(reads.changed('a', 1, { ...CARD, modelConfig: 'not json', updateBy: null, updateTime: null }))
    .toEqual({ changed_by: null, changed_at: null, changed_fields: ['modelConfig'] })
  expect(cardContent({ storyboardMaterialList: ['odd'] })).toMatchObject({ storyboardMaterialList: ['odd'], modelConfig: null })
  expect(cardContent({})).toMatchObject({ storyboardMaterialList: null })
  expect(reads.changed('a', 1, { ...CARD, modelConfig: JSON.stringify({ prompt: '@[陈山](lead) 走进雨里', modelId: 'doubao-seedance-2-0-260128' }) }))
    .toMatchObject({ changed_fields: ['modelConfig.duration'] })
  // Another conversation's read is its own, and the oldest read is forgotten past the limit.
  expect(reads.changed('b', 1, { ...CARD, sortOrder: 3 })).toBeUndefined()
  reads.remember('b', 1, CARD); reads.remember('c', 1, CARD)
  expect(reads.changed('a', 1, { ...CARD, sortOrder: 3 })).toBeUndefined()
  expect(reads.changed('c', 1, { ...CARD, sortOrder: 3 })).toMatchObject({ changed_fields: ['sortOrder'] })
})

function provider() {
  const state: { card: Row | null; puts: number } = { card: structuredClone(CARD), puts: 0 }
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const path = url.pathname.replace('/prod-api', ''), method = init?.method ?? 'GET'
    if (method === 'PUT' && path === '/aigc/storyboard') {
      state.puts += 1
      state.card = { ...state.card, ...(JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Row) }
      return Response.json({ code: 200, data: null })
    }
    if (path === `/aigc/storyboard/${String(CARD.id)}`) return Response.json({ code: 200, data: state.card })
    return Response.json({ code: 200, data: null })
  }
  return { state, client: new JubianClient({ credential: async () => 'token', baseUrl: 'https://jubian.invalid/prod-api', fetch }) }
}

it('refuses a save when another conversation changed the card after this one read it, and lets its own writes through', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-card-reads-')); roots.push(root)
  const ledger = new JubianLedger({ root }), p = provider(), store = new CardReads(100)
  const mine = { cardReads: { store, reader: 'session-a' } }, theirs = { cardReads: { store, reader: 'session-b' } }
  await storyboardMethod(p.client, ledger, { method: 'get', storyboard_id: 916953 }, mine)
  await storyboardMethod(p.client, ledger, { method: 'get', storyboard_id: 916953 }, theirs)
  // Session b saves first; its own later save is not a conflict.
  expect(await storyboardMethod(p.client, ledger, { method: 'save', storyboard_id: 916953, idempotency_key: 'b-1' }, theirs))
    .toMatchObject({ outcome: 'accepted' })
  p.state.card = { ...p.state.card, storyboardName: 'EP01-P2', updateBy: '小李', updateTime: '2026-12-02 10:06:00' }
  store.remember('session-b', 916953, p.state.card)
  expect(await storyboardMethod(p.client, ledger, { method: 'save', storyboard_id: 916953, idempotency_key: 'b-2' }, theirs))
    .toMatchObject({ outcome: 'accepted' })
  const puts = p.state.puts
  const refused = await storyboardMethod(p.client, ledger, { method: 'save', storyboard_id: 916953, idempotency_key: 'a-1' }, mine)
  expect(refused).toMatchObject({ status: 'card_changed', applied: false, paid_requests: 0, storyboard_id: 916953,
    changed_by: '小李', changed_at: '2026-12-02 10:06:00', changed_fields: ['storyboardName'] })
  expect(String(refused.next)).toContain('被小李于 2026-12-02 10:06:00 改过（storyboardName）')
  expect(p.state.puts).toBe(puts)
  await expect(storyboardMethod(p.client, ledger, { method: 'select_assets', storyboard_id: 916953, idempotency_key: 'a-2',
    selections: [{ material_key: 'lead', asset_id: 1 }] }, mine)).resolves.toMatchObject({ status: 'card_changed' })
  // After reading again, the write goes ahead.
  await storyboardMethod(p.client, ledger, { method: 'get', storyboard_id: 916953 }, mine)
  expect(await storyboardMethod(p.client, ledger, { method: 'save', storyboard_id: 916953, idempotency_key: 'a-3' }, mine))
    .toMatchObject({ outcome: 'accepted' })
  p.state.card = { ...p.state.card, sortOrder: 4, updateBy: null, updateTime: null }
  expect(String((await storyboardMethod(p.client, ledger, { method: 'save', storyboard_id: 916953, idempotency_key: 'a-4' }, mine)).next))
    .toContain('被别人改过（sortOrder）')
  // Without a conversation, nothing is checked.
  expect(await storyboardMethod(p.client, ledger, { method: 'save', storyboard_id: 916953, idempotency_key: 'plain' }))
    .toMatchObject({ outcome: 'accepted' })
  // An absent card is reported by get and refuses a checked write.
  p.state.card = null
  expect(await storyboardMethod(p.client, ledger, { method: 'get', storyboard_id: 916953 }, mine)).toMatchObject({ status: 'absent' })
  await expect(storyboardMethod(p.client, ledger, { method: 'save', storyboard_id: 916953, idempotency_key: 'a-5' }, mine))
    .rejects.toThrow('没有读回分镜卡 916953')
})
