import { createHash } from 'node:crypto'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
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

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

type Row = Record<string, unknown>
const scriptId = 522
const role = 'courier'
const period = 'adult'
const media = 'https://voice.invalid/courier.wav'
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const source = 'recording with a selected excerpt'
const sample = { script_id: scriptId, character_id: role, voice_period_id: period, status: 'approved',
  asset_id: 87, url: media, duration_seconds: 3, sha256: sha('excerpt'),
  source_path: 'take.wav', source_sha256: sha(source), start_seconds: 0 }
const profile = { voice_period_id: period, reference_audio_asset_id: sample.asset_id, reference_audio: media,
  reference_audio_sha256: sample.sha256, reference_audio_duration_seconds: sample.duration_seconds }
const reference = { materialKey: 'take', materialType: 'audio', materialUrl: media, fileName: '信使原声',
  audioDuration: sample.duration_seconds, sortOrder: 1 }
const dialogue = '对白：林青@[信使原声](take)：「请签收。」'
const originalRead = 'GET /aigc/storyboard/204'
const verifiedReads = [originalRead, 'GET /aigc/asset/87', originalRead]

async function adoption(options: {
  unassigned?: boolean
  profile?: Row
  otherPeriod?: Row
  legacy?: Row
  saved?: Row
  model?: Row
  request?: Row
  prompt?: string
} = {}) {
  const root = await files.realpath(await files.mkdtemp(join(tmpdir(), 'voice-evidence-')))
  onTestFinished(() => files.rm(root, { force: true, recursive: true }))
  const project = join(root, 'project')
  const folder = join(project, 'audio', 'voice-references')
  const manifest = join(folder, 'manifest.json')
  await files.mkdir(folder, { recursive: true })
  const recording = join(project, sample.source_path)
  await files.writeFile(recording, source)
  const publish = (samples: Row[]) => files.writeFile(manifest, JSON.stringify({ script_id: scriptId, samples }))
  await publish([sample])
  const phases = [{ ...profile, ...options.profile }]
  const characters = options.unassigned ? [] : [
    { character_id: role, asset_id: 73, name: '林青', voice_profiles: options.otherPeriod ? [...phases, options.otherPeriod] : phases },
    { character_id: 'clerk', name: '杜明', voice_profile: options.legacy },
  ]
  const config = JSON.stringify({ jubian_script_id: scriptId, project_bible: { characters } })
  await files.writeFile(join(project, 'project_config.json'), config)
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const saved = { ...reference, materialAssetId: sample.asset_id }
  const board = { id: 204, scriptId, storyboardMaterialList: [{ ...saved, ...options.saved }],
    modelConfig: { prompt: options.prompt ?? dialogue, materialList: [{ ...saved, ...options.model }] } }
  const calls: string[] = []
  let duringRead: (() => Promise<void>) | undefined
  const baseUrl = 'https://provider.invalid'
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('Unexpected voice provider')
    const route = String(init?.method) + ' ' + url.pathname
    calls.push(route)
    if (route === originalRead) return Response.json({ code: 200, data: board })
    if (route !== 'GET /aigc/asset/87') throw new Error('Unexpected voice operation: ' + route)
    await duringRead?.()
    return Response.json({ code: 200, data: { id: sample.asset_id, scriptId, assetType: 4, delFlag: '0',
      assetName: options.unassigned ? reference.fileName : '信使原声 ' + encodeVoiceSlot(scriptId, role, period), assetUrl: media } })
  }
  const client = new JubianClient({ baseUrl, credential: async () => 'fixture', fetch })
  const inspect = (change?: () => Promise<void>) => {
    duringRead = change
    return storyboardAudioMethod(client, ledger, { method: 'audio_preview', project_dir: project, script_id: scriptId,
      storyboard_id: board.id,
      audio_references: [{ ...reference, audio_asset_id: sample.asset_id, character_id: role, ...options.request }] })
  }
  const unchanged = async (reads: string[]) => {
    expect(calls).toEqual(reads)
    expect(await ledger.records()).toEqual([])
    expect(await files.readdir(project)).not.toContain('video_tasks')
    expect(await files.readFile(join(project, 'project_config.json'), 'utf8')).toBe(config)
  }
  const reject = async (reason: string, change?: () => Promise<void>) => {
    await expect(inspect(change)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED',
      detail: '只读声线核对未通过：' + reason + '。未保存分镜；只核对当前卡的声线和实际使用时期，不需要手填内部 ID' })
    await unchanged(change ? verifiedReads : [originalRead])
  }
  return { root, project, manifest, recording, publish, inspect, reject, unchanged, ledger, baseUrl, fetch }
}

it.each([
  { label: 'omitted', fields: {}, identity: {}, reads: [], reason: 'requires prompt' },
  { label: 'null', fields: { prompt: null }, identity: {}, reads: [], reason: 'must be a string' },
  { label: 'omitted for an unadopted character', fields: {}, identity: { character_id: role },
    reads: [originalRead], reason: 'requires prompt' },
  { label: 'empty', fields: { prompt: '' }, identity: {},
    reads: [originalRead, 'GET /aigc/asset/87'], reason: 'nonempty fileName or materialName' },
])('does not borrow the saved audio label when the prompt is $label', async ({ fields, identity, reads, reason }) => {
  const test = await adoption({ unassigned: true })
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(test.fetch)
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'executor', name: 'cordis:executor' }, { id: 'prompt', name: 'cordis:prompt' },
    { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: test.baseUrl, generationWatch: false,
      workspaceSecrets: false, ledgerRoot: test.ledger.root } },
  ], builtins: { executor: NativeExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, jubian: Jubian } })
  const { fileName: _name, ...unnamed } = reference
  const result = await executeModelToolFixture(ctx, { name: 'jubian_storyboard', callId: ToolCallId('unnamed-edit'),
    signal: new AbortController().signal, arguments: { method: 'audio_preview', script_id: scriptId, storyboard_id: 204,
      project_dir: test.project, audio_references: [{ ...unnamed, audio_asset_id: sample.asset_id, ...identity }], ...fields } })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain(reason)
  expect(result.value).toBeUndefined()
  await test.unchanged(reads)
})

it.each([3, 15])('verifies only the speaking face beside a silent legacy role for a %i second sample', async (duration) => {
  const timing = { audioDuration: duration }
  const test = await adoption({ legacy: { reference_audio_asset_id: 88, reference_audio: 'https://voice.invalid/clerk.wav' },
    profile: { reference_audio_duration_seconds: duration }, saved: timing, model: timing, request: timing,
    prompt: '动作：杜明接过文件。\n' + dialogue })
  await test.publish([{ ...sample, character_id: 'clerk', asset_id: 88, url: 'https://voice.invalid/clerk.wav' },
    { ...sample, duration_seconds: duration }])
  const before = await files.readFile(test.manifest)
  const facts = await test.inspect()
  expect(facts).toMatchObject({ status: 'existing_voice_verified', read_only: true, remote_writes: 0, local_writes: 0,
    script_id: scriptId, storyboard_id: 204, paid_requests: 0, voice_reference: { character_id: role,
      voice_period_id: period, audio_asset_id: 87, material_key: 'take' } })
  expect(facts).not.toHaveProperty('preview_path')
  expect(facts).not.toHaveProperty('fingerprint')
  expect(await files.readFile(test.manifest)).toEqual(before)
  await test.unchanged(verifiedReads)
})

const wrongCue = '本卡有多个说话人或未核实的对白角色；请确认该段对白由哪个角色、哪个时期发声'
const wrongDuration = '已采用音频的来源时长不一致'
it.each([
  { label: 'another legacy character claims this audio', options: { legacy: profile }, reason: '音频无法唯一对应到当前角色已采用的时期' },
  { label: 'distinct assets share a period ID', options: { otherPeriod: { ...profile, reference_audio_asset_id: 98,
    reference_audio: 'https://voice.invalid/other.wav' } }, reason: '角色配置中有多个相同的时期' },
  { label: 'a colleague speaks with the courier reference', options: { prompt: dialogue.replace('林青', '杜明') }, reason: wrongCue },
  { label: 'unattributed extra dialogue', options: { prompt: dialogue + '\n对白：「我代签。」' }, reason: wrongCue },
  { label: 'non-numeric adoption', options: { profile: { reference_audio_duration_seconds: '3' } }, reason: wrongDuration },
  { label: 'empty adoption', options: { profile: { reference_audio_duration_seconds: 0 } }, reason: wrongDuration },
  { label: 'overlong adoption', options: { profile: { reference_audio_duration_seconds: 15.01 } }, reason: wrongDuration },
  { label: 'saved duration', options: { saved: { audioDuration: 4 } }, reason: wrongDuration },
  { label: 'model duration', options: { model: { audioDuration: 4 } }, reason: wrongDuration },
  { label: 'requested duration', options: { request: { audioDuration: 4 } }, reason: wrongDuration },
])('stops period recovery before asset lookup: $label', async ({ options, reason }) => {
  await (await adoption(options)).reject(reason)
})

it.each([
  { label: 'truncated manifest', raw: '{"samples":[', reason: '正式样本记录无效' },
  { label: 'missing sample array', raw: '{"samples":{}}', reason: '正式样本清单不可核实' },
])('leaves the original adoption untouched for a $label', async ({ raw, reason }) => {
  const test = await adoption()
  await files.writeFile(test.manifest, raw)
  await test.reject(reason)
  expect(await files.readFile(test.manifest, 'utf8')).toBe(raw)
})

const conflict = '原卡时期、正式采用样本或音频版本不一致，或仍有多个候选'
const missingSource = '正式样本缺少原录音来源或裁切位置'
it.each([
  { label: 'foreign project inside a local manifest', patch: { script_id: 523 }, reason: conflict },
  { label: 'same URL with a new asset ID', patch: { asset_id: 88 }, reason: conflict },
  { label: 'same ID with another recording', patch: { url: 'https://voice.invalid/replaced.wav' }, reason: conflict },
  { label: 'another speaker', patch: { character_id: 'clerk' }, reason: conflict },
  { label: 'another period', patch: { voice_period_id: 'child' }, reason: conflict },
  { label: 'changed cut length', patch: { duration_seconds: 4 }, reason: conflict },
  { label: 'changed clip digest', patch: { sha256: sha('other cut') }, reason: conflict },
  { label: 'absent path', patch: { source_path: undefined }, reason: missingSource },
  { label: 'blank path', patch: { source_path: ' ' }, reason: missingSource },
  { label: 'missing digest', patch: { source_sha256: undefined }, reason: missingSource },
  { label: 'malformed digest', patch: { source_sha256: 'bad' }, reason: missingSource },
  { label: 'missing start', patch: { start_seconds: undefined }, reason: missingSource },
  { label: 'negative start', patch: { start_seconds: -0.01 }, reason: missingSource },
  { label: 'project directory', patch: { source_path: '.' }, reason: '原样本不在同一项目' },
  { label: 'local directory', patch: { source_path: 'audio' }, reason: '原样本来源不是项目内的普通文件' },
])('requires the original approved sample: $label', async ({ patch, reason }) => {
  const test = await adoption()
  await test.publish([{ ...sample, ...patch }])
  await test.reject(reason)
})

it('does not follow a recording path into a sibling project even for identical bytes', async () => {
  const test = await adoption()
  await files.writeFile(join(test.root, 'sibling.wav'), source)
  await test.publish([{ ...sample, source_path: '../sibling.wav' }])
  await test.reject('原样本不在同一项目')
})

it.each([
  { step: 'resolve', reason: '无法读取项目内的原样本文件' },
  { step: 'stat', reason: '无法读取项目的正式样本记录' },
])('fails closed if the manifest disappears immediately after $step', async ({ step, reason }) => {
  const test = await adoption()
  const { realpath, stat } = files
  const race = step === 'resolve'
    ? vi.spyOn(files, 'realpath').mockImplementation(async (path) => {
      const result = await realpath(path)
      if (result === test.manifest) await files.unlink(test.manifest)
      return result
    })
    : vi.spyOn(files, 'stat').mockImplementation(async (...args) => {
      const result = await stat(...args)
      if (args[0] === test.manifest) await files.unlink(test.manifest)
      return result
    })
  try {
    await test.reject(reason)
    await expect(files.stat(test.manifest)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    race.mockRestore()
  }
})

it('cannot trust the prior file check if the original recording disappears during asset verification', async () => {
  const test = await adoption()
  await test.reject('无法核对原样本的来源文件', () => files.unlink(test.recording))
})

it('rejects a revoked approval on recheck even with an unchanged recording and remote card', async () => {
  const test = await adoption()
  const revoked = { ...sample, status: 'withdrawn' }
  await test.reject('原样本记录在核对时有变更', () => test.publish([revoked]))
  expect(JSON.parse(await files.readFile(test.manifest, 'utf8'))).toEqual({ script_id: scriptId, samples: [revoked] })
})
