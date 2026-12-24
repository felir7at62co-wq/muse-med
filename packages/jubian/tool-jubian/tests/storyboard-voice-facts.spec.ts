import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { storyboardAudioMethod } from '../src/storyboard-audio.ts'
import { encodeVoiceSlot } from '../src/voice-slot.ts'

const script = 2741
const card = 381
const role = 'speaker-a'
const period = 'later'
const url = 'https://media.example.invalid/voice-a.wav'
const prompt = '一人走进房间，声音参照@[原声](voice-ref)。'
const sampleSource = 'offline fixture; not a playable recording'
const sha = 'a'.repeat(64)
const profile = { voice_period_id: period, label: '成年期', reference_audio_asset_id: 71, reference_audio: url,
  reference_audio_sha256: sha, reference_audio_duration_seconds: 2 }
const original = { materialType: 'audio', materialKey: 'voice-ref', materialUrl: url, materialAssetId: 71,
  sortOrder: 1, audioDuration: 2, fileName: '原声' }
const { materialAssetId: _savedId, ...material } = original
const reference = { ...material, audio_asset_id: 71, character_id: role }
const approved = { character_id: role, voice_period_id: period, version: 1, status: 'approved', asset_id: 71,
  url, sha256: sha, duration_seconds: 2, start_seconds: 0, source_path: 'source.txt',
  source_sha256: createHash('sha256').update(sampleSource).digest('hex') }
type Row = Record<string, unknown>

async function fixture() {
  const scratch = join(process.cwd(), '.artifacts')
  await mkdir(scratch, { recursive: true })
  const root = await mkdtemp(join(scratch, 'med92-voice-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const manifest = join(root, 'audio', 'voice-references', 'manifest.json')
  await mkdir(join(root, 'audio', 'voice-references'), { recursive: true })
  await writeFile(join(root, 'source.txt'), sampleSource)
  const json = (path: string, value: unknown) => writeFile(path, JSON.stringify(value))
  const characters = [{ character_id: role, name: '甲', voice_profiles: [profile, {
    voice_period_id: 'early', label: '少年期', reference_audio_asset_id: 72,
    reference_audio: 'https://media.example.invalid/voice-child.wav',
  }] }, { character_id: 'speaker-b', name: '乙' }]
  const project = (value: Row[] = characters) => json(join(root, 'project_config.json'), { jubian_script_id: script,
    project_bible: { characters: value } })
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  await project()
  const approve = (samples: Row[] = [approved], id = script) => json(manifest, { script_id: id, samples })
  await approve()
  const state = {
    board: { id: card, scriptId: script, storyboardName: 'EP08-P1', episodeId: 108, episodeCount: 8,
      modelConfig: { prompt, materialList: [{ ...original }] as Row[] }, storyboardMaterialList: [{ ...original }] as Row[] },
    asset: { id: 71, scriptId: script, assetType: 4, assetName: '原声 ' + encodeVoiceSlot(script, role, period),
      assetUrl: url, delFlag: '0' } as Row,
    afterBoardRead: undefined as (() => void | Promise<void>) | undefined,
  }
  const calls: string[] = []
  const origin = 'https://voice-facts-fixture.invalid'
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const requested = new URL(input instanceof Request ? input.url : input.toString())
    if (requested.origin !== origin) throw new Error('Offline voice fixture does not allow external requests')
    const path = requested.pathname.replace('/prod-api', '')
    calls.push(`${init?.method} ${path}`)
    if (init?.method !== 'GET') throw new Error('This fixture does not accept provider writes')
    if (path === `/aigc/storyboard/${card}`) {
      const board = structuredClone(state.board)
      await state.afterBoardRead?.()
      return Response.json({ code: 200, data: board })
    }
    if (path === '/aigc/asset/71') return Response.json({ code: 200, data: state.asset })
    throw new Error('Unexpected local fixture route')
  }
  const client = new JubianClient({ baseUrl: origin, credential: async () => 'offline-fixture-only', fetch })
  const inspect = (rows: Row[] = [reference], revisedPrompt?: string) => storyboardAudioMethod(client, ledger,
    { method: 'audio_preview', project_dir: root, script_id: script, storyboard_id: card, audio_references: rows,
      ...(revisedPrompt === undefined ? {} : { prompt: revisedPrompt }) })
  return { root, manifest, state, ledger, calls, project, characters, approve, inspect, fetch, origin }
}

it('recovers period only as a verified reference fact, without preparing an apply file', async () => {
  const test = await fixture()
  const before = await readdir(test.root)
  const saved = await readFile(test.manifest, 'utf8')
  const result = await test.inspect()
  expect(result).toMatchObject({ status: 'existing_voice_verified', read_only: true, paid_requests: 0, remote_writes: 0,
    voice_reference: { character_id: role, voice_period_id: period, audio_asset_id: 71, material_key: 'voice-ref' } })
  expect(result).not.toHaveProperty('preview_path')
  expect(result).not.toHaveProperty('fingerprint')
  expect(await readdir(test.root)).toEqual(before)
  expect(await readFile(test.manifest, 'utf8')).toBe(saved)
  expect(await test.ledger.records()).toEqual([])
  expect(test.calls.every(call => call.startsWith('GET '))).toBe(true)
})

it.each([
  'missing column', 'missing column asset ID', 'different column key', 'different column source', 'different project', 'wrong remote slot',
  'deleted', 'unknown deletion', 'no remote tag', 'different source', 'two visible audio rows',
  'other character with the same source', 'duplicate periods', 'candidate sample', 'missing file',
  'changed source bytes', 'different project manifest', 'ambiguous samples', 'model prompt edit', 'deleted locally',
] as const)('rejects unverifiable period recovery: %s', async (mode) => {
  const test = await fixture()
  switch (mode) {
    case 'missing column': test.state.board.modelConfig.materialList = []; break
    case 'missing column asset ID': delete test.state.board.modelConfig.materialList[0]!.materialAssetId; break
    case 'different column key': test.state.board.modelConfig.materialList[0]!.materialKey = 'other-voice'; break
    case 'different column source': test.state.board.modelConfig.materialList[0]!.materialUrl = 'https://media.example.invalid/stale.wav'; break
    case 'different project': test.state.asset.scriptId = script + 1; break
    case 'wrong remote slot': test.state.asset.assetName = '原声 ' + encodeVoiceSlot(script, role, 'early'); break
    case 'deleted': test.state.asset.delFlag = '1'; break
    case 'unknown deletion': delete test.state.asset.delFlag; break
    case 'no remote tag': test.state.asset.assetName = '原声'; break
    case 'different source': test.state.asset.assetUrl = 'https://media.example.invalid/stale.wav'; break
    case 'two visible audio rows': test.state.board.storyboardMaterialList.push({ ...original, materialKey: 'other', sortOrder: 2 }); break
    case 'other character with the same source':
      await test.project([...test.characters.slice(0, 1), { character_id: 'speaker-b', voice_profiles: [profile] }]); break
    case 'duplicate periods': await test.project([{ ...test.characters[0], voice_profiles: [profile, profile] }]); break
    case 'candidate sample': await test.approve([{ ...approved, status: 'candidate' }]); break
    case 'missing file': await test.approve([{ ...approved, source_path: 'not-found.txt' }]); break
    case 'changed source bytes': await writeFile(join(test.root, 'source.txt'), 'modified fixture'); break
    case 'different project manifest': await test.approve([approved], script + 1); break
    case 'ambiguous samples': await test.approve([approved, { ...approved, status: 'candidate', version: 2 }]); break
    case 'deleted locally': await writeFile(join(test.root, '.audio-asset-delete.lock'), 'fixture'); break
  }
  await expect(test.inspect([reference], mode === 'model prompt edit' ? '更改对白' : undefined)).rejects.toThrow()
  expect(test.calls.every(call => call.startsWith('GET '))).toBe(true)
  expect(await readdir(test.root)).not.toContain('video_tasks')
})

it('does not carry an inferred stage from one revision to a changed live card', async () => {
  const test = await fixture()
  test.state.afterBoardRead = () => {
    test.state.board.modelConfig.prompt = '同一张卡的新版本'
  }
  await expect(test.inspect()).rejects.toThrow()
  expect(test.calls.filter(call => call.includes('/aigc/storyboard/'))).toHaveLength(2)
  expect(await readdir(test.root)).not.toContain('video_tasks')
})

it('rejects a source that changes during the final card read', async () => {
  const test = await fixture()
  let reads = 0
  test.state.afterBoardRead = async () => {
    if (++reads === 2) await writeFile(join(test.root, 'source.txt'), 'new bytes')
  }
  await expect(test.inspect()).rejects.toThrow('原样本来源已变化')
  expect(reads).toBe(2)
})

it('does not recover a stage from an expired URL shared by both columns and the project profile', async () => {
  const test = await fixture()
  const expired = url + '?Expires=1&Signature=offline'
  test.state.board.storyboardMaterialList[0]!.materialUrl = expired
  test.state.board.modelConfig.materialList[0]!.materialUrl = expired
  test.state.asset.assetUrl = expired
  await test.project([{ ...test.characters[0], voice_profiles: [{ ...profile, reference_audio: expired }] }])
  await test.approve([{ ...approved, url: expired }])
  await expect(test.inspect([{ ...reference, materialUrl: expired }])).rejects.toThrow('有时效')
  expect(await readdir(test.root)).not.toContain('video_tasks')
})

it('rejects a second speaker even when there is still just one bound audio row', async () => {
  const test = await fixture()
  test.state.board.modelConfig.prompt = '甲（声音参照@[原声](voice-ref)）：“这边。”\n乙：“另一句。”'
  await expect(test.inspect()).rejects.toThrow()
  expect(await readdir(test.root)).not.toContain('video_tasks')
})

async function nativeVoiceFixture() {
  const test = await fixture()
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(test.fetch)
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'native', name: 'cordis:native-executor' }, { id: 'prompt', name: 'cordis:prompt' },
    { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline-fixture-only' } },
    { id: 'provider', name: 'cordis:jubian', config: { baseUrl: test.origin, workspaceSecrets: false,
      ledgerRoot: test.ledger.root, generationWatch: false } },
  ], builtins: { 'native-executor': NativeExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, jubian: Jubian } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return { ctx, test }
}

it('returns the read-only fact through the registered native tool without applying or uploading', async () => {
  const { ctx, test } = await nativeVoiceFixture()
  const result = await executeModelToolFixture(ctx, { name: 'jubian_storyboard', callId: ToolCallId('local-voice-facts'),
    arguments: { method: 'audio_preview', project_dir: test.root, script_id: script, storyboard_id: card,
      audio_references: [reference], prompt }, signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ status: 'existing_voice_verified', voice_reference: { voice_period_id: period },
    remote_writes: 0, local_writes: 0, paid_requests: 0 })
  expect(result.value).not.toHaveProperty('preview_path')
  expect(test.calls).toEqual([`GET /aigc/storyboard/${card}`, 'GET /aigc/asset/71', `GET /aigc/storyboard/${card}`])
  expect(await readdir(test.root)).not.toContain('video_tasks')
})

it('verifies one adopted voice without resending the prompt through the native tool', async () => {
  const { ctx, test } = await nativeVoiceFixture()
  const result = await executeModelToolFixture(ctx, { name: 'jubian_storyboard', callId: ToolCallId('voice-facts-only'),
    arguments: { method: 'audio_preview', project_dir: test.root, script_id: script, storyboard_id: card,
      audio_references: [reference] }, signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ status: 'existing_voice_verified', read_only: true,
    voice_reference: { voice_period_id: period }, remote_writes: 0, local_writes: 0, paid_requests: 0 })
  expect(result.value).not.toHaveProperty('preview_path')
  expect(result.value).not.toHaveProperty('fingerprint')
  expect(test.calls).toEqual([`GET /aigc/storyboard/${card}`, 'GET /aigc/asset/71', `GET /aigc/storyboard/${card}`])
  expect(await readdir(test.root)).not.toContain('video_tasks')
  expect(await test.ledger.records()).toEqual([])
})

it('previews the verified audio label through the native tool without an extra name or a save', async () => {
  const { ctx, test } = await nativeVoiceFixture()
  await test.project([])
  test.state.asset.assetName = original.fileName
  const { fileName: _name, ...unnamed } = material
  const result = await executeModelToolFixture(ctx, { name: 'jubian_storyboard', callId: ToolCallId('voice-label'),
    arguments: { method: 'audio_preview', project_dir: test.root, script_id: script, storyboard_id: card,
      audio_references: [{ ...unnamed, audio_asset_id: 71 }], prompt }, signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ status: 'ready', paid_requests: 0, audio_references: [material] })
  expect(test.calls).toEqual([`GET /aigc/storyboard/${card}`, 'GET /aigc/asset/71'])
  expect(await test.ledger.records()).toEqual([])
})

it('never prepares a promptless audio change when the original reference cannot be recovered', async () => {
  const { ctx, test } = await nativeVoiceFixture()
  test.state.board.storyboardMaterialList = []
  test.state.board.modelConfig.materialList = []
  const result = await executeModelToolFixture(ctx, { name: 'jubian_storyboard', callId: ToolCallId('voice-facts-missing'),
    arguments: { method: 'audio_preview', project_dir: test.root, script_id: script, storyboard_id: card,
      audio_references: [reference] }, signal: new AbortController().signal })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('requires prompt')
  expect(test.calls).toEqual([`GET /aigc/storyboard/${card}`])
  expect(await readdir(test.root)).not.toContain('video_tasks')
  expect(await test.ledger.records()).toEqual([])
})

it('still requires a prompt before reading a card for explicit audio edits', async () => {
  const { ctx, test } = await nativeVoiceFixture()
  const lists = [[], [material], [reference, reference], [{ ...reference, voice_period_id: period }]]
  for (const [index, rows] of lists.entries()) {
    const result = await executeModelToolFixture(ctx, { name: 'jubian_storyboard', callId: ToolCallId(`voice-edit-${index}`),
      arguments: { method: 'audio_preview', project_dir: test.root, script_id: script, storyboard_id: card,
        audio_references: rows }, signal: new AbortController().signal })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('requires prompt')
  }
  expect(test.calls).toEqual([])
  expect(await readdir(test.root)).not.toContain('video_tasks')
})
