/** The real Loader, Agent, SDK and decoder share one official channel. Only the login, model and HTTP replies are fixtures. */
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { MEDIA_ALLOWED_ORIGINS } from '@deepseek-ai/dsh-jubian-api'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { offlineClip } from './fixtures/official-clip.ts'

const endpoint = 'https://mcp.jubianai.net/api/open/mcp'
const key = 'offline-only-fixture'
const link = MEDIA_ALLOWED_ORIGINS[0] + '/offline.mp4?signature=never-log-ticket'
const ids = { scriptId: 11, storyboardId: 22, taskId: 33 }
const refined = { source: 'official', ...ids, episodeId: 77, subTaskId: 44, resultId: '9223372036854775811' }
const result = { subTaskId: 44, resultId: refined.resultId, resultStatus: 'succeeded' }
const history = { scriptId: 11, storyboardId: 22, taskCount: 1, resultCount: 1,
  videos: [{ taskId: 33, taskStatus: 'succeeded', resultStatus: 'succeeded', resultVideoUrl: link }] }
const shot = {
  scriptId: 11, episodeId: 77, storyboardId: 22, modelId: 'model-1.2', standardId: 7, videoStandardId: 27,
  resolution: '720p', ratio: '9:16', genType: 1, duration: 4, genNum: 1, prompt: 'local shot', assetMaterialIds: [5],
}
const preview = { name: 'generate_video', args: { scriptId: 11, storyboardIds: [22] } }
const rpcSchema = z.object({ method: z.string(), id: z.number().optional(), params: z.unknown().optional() })
const payload = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) })

function offlineWire(clip: Buffer<ArrayBuffer>) {
  const calls: z.infer<typeof payload>[] = []
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    requests.push(String(url))
    const headers = new Headers(init.headers)
    expect(headers.has('authorization')).toBe(false)
    if (String(url) === link) {
      expect(headers.has('x-api-key')).toBe(false)
      return new Response(clip, { headers: { 'content-length': String(clip.length) } })
    }
    expect(String(url)).toBe(endpoint)
    expect(headers.get('x-api-key')).toBe(key)
    if (typeof init.body !== 'string') throw new Error('Missing RPC body')
    const rpc = rpcSchema.parse(JSON.parse(init.body))
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id: rpc.id, result })
    if (rpc.method === 'initialize') return reply({
      protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'offline', version: '1' },
    })
    if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (rpc.method === 'tools/list') return reply({ tools: [
      { name: 'get_balance', inputSchema: { type: 'object', properties: {} } },
      { name: 'never-log-provider-field', inputSchema: { type: 'object' } },
    ] })
    expect(rpc.method).toBe('tools/call')
    const call = payload.parse(rpc.params)
    calls.push(call)
    const reads: Record<string, object> = {
      get_balance: { remainingAmount: '4.50', raw: 'never-log-provider-field' },
      list_storyboard_generated_videos: history,
      get_script_detail: { scriptId: 11 },
      list_episodes: { scriptId: 11, pageSize: 10, pages: 1, pageNum: 1, total: 1, episodes: [{ episodeId: 77 }] },
      query_task: call.arguments.taskId === undefined
        ? { total: 1, pageNum: 1, pages: 1, pageSize: 50, tasks: [{ taskId: 33, taskType: 1, taskStatus: 'succeeded' }] }
        : { total: 1, pageNum: 1, pages: 1, pageSize: 10, tasks: [{
          taskId: 33, taskType: 1, taskStatus: 'succeeded', scriptId: 11, realCost: '0.3200',
          results: [{ ...result, resultUrl: link }],
        }] },
      query_task_sub_results: { taskId: 33, total: 1, subTasks: [{
        storyboardId: 22, subTaskId: 44, taskType: 1, taskStatus: 'succeeded', results: [{ ...result, tosVideoUrl: link }],
      }] },
      list_storyboards: { total: 1, storyboards: [{
        scriptId: 11, episodeId: 77, storyboardId: 22, materials: [{ assetId: 4 }], modelConfig: shot,
      }] },
      list_storyboard_materials: { scriptId: 11, storyboardId: 22, total: 1, materials: [{
        materialType: 'image', assetId: 4, assetMaterialId: 5, storyboardMaterialId: 6, sortOrder: 1, url: 'never-log-ticket',
      }] },
      list_charge_standards: { total: 1, models: [{
        modelId: shot.modelId, standardId: 7, unitPrice: '2.0', unit: 1, unitDivisor: 2,
      }] },
      list_video_standards: { total: 1, standards: [{
        modelId: shot.modelId, videoStandardId: 27, ratio: '9:16', resolution: '720p',
      }] },
    }
    const data = reads[call.name]
    expect(data).toBeDefined()
    return reply({ structuredContent: { code: 200, data } })
  })
  return { calls, requests }
}

afterEach(() => { vi.unstubAllGlobals() })

it('uses the saved official key for a read and a verified original, then blocks both fallback and use after removal', async () => {
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'executor', name: 'cordis:executor' }, { id: 'prompt', name: 'cordis:prompt' },
    { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'legacy-fixture' } },
  ], builtins: { executor: Native, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, jubian: Jubian } })
  try {
    await ctx.plugin(SubprocessLocal)
    const executable = process.env.MUSE_RECOVERY_TEST_FFMPEG ?? process.env.DSH_FFMPEG_PATH ?? 'ffmpeg'
    const ffmpegPath = await ctx.subprocess.resolveExecutable(executable)
    const root = await realpath(home)
    const clip = await offlineClip(ctx, root, {
      subprocess: ctx.subprocess, ffmpegPath, timeoutMs: 5000, graceMs: 100, maxOutputBytes: 4096,
    })
    const { calls, requests } = offlineWire(clip)
    const identity = vi.fn(async () => ({
      id: 'user1', username: 'employee', origin: 'https://muse.example', login: 'offline-login',
    }))
    ctx.provide('museAccount', {
      verifiedLoginOwner: identity,
      loginIdentity: async () => 'offline-login',
    })
    ctx.provide('jubianOfficialWorkspace', async () => root)
    await ctx.loader.create({ name: 'cordis:jubian', config: {
      ledgerRoot: root, workspaceSecrets: false, officialMcp: true, videoRecoveryFfmpegPath: ffmpegPath,
    } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    const { owner } = await ctx.jubianToken.officialStatus()
    if (!owner) throw new Error('Expected a local account')
    expect(ctx.tools.schemas().filter(item => item.name.startsWith('jubian_')).map(item => item.name)).toEqual(['jubian_official'])
    expect(ctx.get('jubianGenerationStatus')).toBeDefined()
    expect(ctx.get('jubianVideoRecovery')).toBeUndefined()
    expect(ctx.get('jubianAssetSync')).toBeUndefined()
    await expect(ctx.jubianToken.describe()).rejects.toMatchObject({ code: 'jubian-token/retired' })
    const legacy = vi.spyOn(ctx.credentials, 'resolve')
    const adapter = new MockAdapter([
      toolCallResponse('before-save', 'jubian_official', { method: 'get_balance' }),
      textResponse('No key.'),
      toolCallResponse('inspect', 'jubian_official', { method: 'describe', params: { name: 'list_storyboards' } }),
      toolCallResponse('balance', 'jubian_official', { method: 'get_balance' }),
      toolCallResponse('recover', 'jubian_official', { method: 'recover_video', params: { source: 'official', ...ids } }),
      textResponse('Inspected the original.'),
      toolCallResponse('draft-info', 'jubian_official', { method: 'describe', params: { name: 'draft' } }),
      toolCallResponse('draft-fields', 'jubian_official', { method: 'describe', params: { name: 'generate_video' } }),
      toolCallResponse('preview-only', 'jubian_official', { method: 'draft', params: preview }),
      textResponse('No work submitted.'),
      toolCallResponse('compare-tools', 'jubian_official', { method: 'capabilities' }),
      toolCallResponse('compare-shot', 'jubian_official', { method: 'inspect_video', params: shot }),
      textResponse('No charges.'),
      toolCallResponse('discover-receipt', 'jubian_official', { method: 'discover_episode', params: {
        scriptId: 11, episodeId: 77, storyboardIds: [22],
      } }),
      textResponse('Candidates.'),
      toolCallResponse('file-fields', 'jubian_official', { method: 'describe', params: { name: 'recover_video' } }),
      toolCallResponse('receipt', 'jubian_official', { method: 'inspect_episode', params: {
        scriptId: 11, episodeId: 77, packages: [{ storyboardId: 22, taskId: 33 }],
      } }),
      toolCallResponse('exact', 'jubian_official', { method: 'recover_video', params: refined }),
      textResponse('Checked.'),
      toolCallResponse('mismatch', 'jubian_official', { method: 'recover_video', params: { ...refined, resultId: 48 } }),
      textResponse('No match.'),
      toolCallResponse('revoked', 'jubian_official', { method: 'inspect_video', params: shot }),
      textResponse('Stopped.'),
      toolCallResponse('after-unset', 'jubian_official', { method: 'get_balance' }),
      textResponse('No connection.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('offline-official'), { provider: 'mock', model: 'mock' }, { cwd: root })
    async function ask(text: string) {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
      expect(agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
    }
    const allResults = () => agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.data] : [])
    await ask('Check before saving a key.')
    expect(allResults().map(data => data.error?.code)).toEqual(['JUBIAN_MCP_MISSING_KEY'])
    expect(requests).toEqual([])
    expect(legacy).not.toHaveBeenCalled()
    await expect(ctx.jubianToken.officialSet(key, owner)).resolves.toMatchObject({ state: 'configured', selected: true })
    const results = () => allResults().slice(1)
    await ask('Inspect my balance and recover the existing official receipt.')
    expect(results()).toHaveLength(3)
    const description = JSON.stringify(results()[0]?.message.content)
    expect(description).toContain('list_storyboards')
    expect(description).toContain('scriptId')
    expect(description).toContain('localOnly')
    expect(JSON.stringify(results()[1]?.message.content)).toContain('4.50')
    expect(calls).toEqual([{ name: 'get_balance', arguments: {} },
      { name: 'list_storyboard_generated_videos', arguments: { scriptId: 11, storyboardId: 22 } }])
    expect(requests).toEqual([...Array<string>(6).fill(endpoint), link])
    const receipt = z.object({ officialVideo: z.looseObject({ path: z.string() }) })
    const body = z.object({ [TOOL_BODY_META_KEY]: receipt }).parse(results()[2]?.meta)[TOOL_BODY_META_KEY]
    expect(body.officialVideo).toMatchObject({
      channel: 'jubian-official', method: 'recover_video', settlement: 'unverified',
      scriptId: '11', storyboardId: '22', taskId: '33', playback: 'decoded', audio: 'decoded',
      bytes: clip.length, sha256: 'sha256:' + createHash('sha256').update(clip).digest('hex'),
    })
    expect(await readFile(join(root, body.officialVideo.path))).toEqual(clip)
    identity.mockClear()
    await ask('Preview only, without connecting.')
    expect(results()).toHaveLength(6)
    expect(JSON.stringify(results()[3]?.message.content)).toContain('create_storyboards')
    expect(JSON.stringify(results()[4]?.message.content)).toContain('storyboardIds')
    expect(JSON.stringify(results()[5]?.message.content)).toContain('requestDigest')
    expect(identity).not.toHaveBeenCalled()
    expect(requests).toHaveLength(7)
    await ask('Read the directory and check what is saved.')
    expect(results()).toHaveLength(8)
    expect(JSON.stringify(results()[6]?.message.content)).toContain('catalog_input_schema_only')
    expect(JSON.stringify(results()[7]?.message.content)).toContain('compared_fields_match')
    expect(calls.slice(2)).toEqual([
      { name: 'list_storyboards', arguments: { scriptId: 11, storyboardId: 22 } },
      { name: 'list_storyboard_materials', arguments: { storyboardId: 22 } },
      { name: 'list_charge_standards', arguments: { modelId: shot.modelId, modelType: 1 } },
      { name: 'list_video_standards', arguments: { standardId: 7, ratio: '9:16', resolution: '720p' } },
    ])
    expect(requests).toHaveLength(22)
    expect(identity).toHaveBeenCalledTimes(7)
    const checkNames = ['get_script_detail', 'list_episodes', 'list_storyboards', 'query_task', 'query_task_sub_results']
    await ask('Find the existing video order for this episode without resubmitting.')
    expect(JSON.stringify(results()[8]?.message.content)).toContain('candidates_only')
    expect(JSON.stringify(results()[8]?.message.content)).toContain(refined.resultId)
    expect(calls.slice(6).map(call => call.name)).toEqual(checkNames)
    expect(requests.slice(22)).toEqual(Array<string>(15).fill(endpoint))
    await ask('Inspect the episode, then recover only the confirmed original.')
    expect(results().slice(9).map(data => data.error?.code)).toEqual([undefined, undefined, undefined])
    expect(JSON.stringify(results()[9]?.message.content)).toContain('exactPackage')
    expect(JSON.stringify(results()[10]?.message.content)).toContain('receipts_match')
    expect(calls.slice(11).map(call => call.name)).toEqual([...checkNames, ...checkNames])
    expect(requests.slice(37)).toEqual([...Array<string>(30).fill(endpoint), link])
    const exact = z.object({ [TOOL_BODY_META_KEY]: receipt }).parse(results()[11]?.meta)[TOOL_BODY_META_KEY]
    expect(exact.officialVideo).toMatchObject({
      ...body.officialVideo, reused: true, episodeId: '77', subTaskId: '44', resultId: refined.resultId,
    })
    expect(await readFile(join(root, exact.officialVideo.path))).toEqual(clip)
    await ask('Only recover the result if that ID is correct.')
    expect(results()[12]?.error?.code).toBe('JUBIAN_MCP_FILE_RECEIPT')
    expect(calls.slice(21).map(call => call.name)).toEqual(checkNames)
    expect(requests.slice(68)).toEqual(Array<string>(15).fill(endpoint))
    identity.mockClear()
    identity.mockImplementationOnce(identity.getMockImplementation()!).mockRejectedValueOnce(new Error('never-log-ticket'))
    await ask('Inspect after a change to my account.')
    expect(results()[13]?.error?.code).toBe('JUBIAN_MCP_UNAVAILABLE')
    expect(identity).toHaveBeenCalledTimes(2)
    expect(calls.slice(26).map(({ name }) => name)).toEqual(['list_storyboards'])
    await expect(ctx.jubianToken.officialUnset(owner)).resolves.toMatchObject({ state: 'missing', selected: true })
    await ask('Check once more.')
    expect(results().slice(14).map(data => data.error?.code)).toEqual(['JUBIAN_MCP_MISSING_KEY'])
    expect(ctx.tools.get('jubian_catalog')).toBeUndefined()
    expect(legacy).not.toHaveBeenCalled()
    expect(requests).toHaveLength(86)
    expect(JSON.stringify([agent.session.snapshotEvents(), adapter.requests])).not.toMatch(
      /offline-only-fixture|legacy-fixture|never-log-ticket|never-log-provider-field/u,
    )
  } finally {
    await ctx.fiber.dispose()
  }
})
