import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { paidVideoIntent } from '../src/video-intent.ts'

const script = 2713
const target = 101
const origin = 'https://request-object.invalid'
const model = { platformId: 'JI_MENG', modelId: 'happywan', standardId: 17, genType: 3, modelGenerationTypeId: 53,
  videoStandardId: 78, duration: 12, ratio: '9:16', resolution: '480p', genNum: 1, backupModelList: [] }
const image = { id: 31, asset_id: 31, scriptId: script, assetUrl: origin + '/reference.png', name: 'A quiet empty room' }
const material = { materialType: 'image', materialKey: 'reference', materialAssetId: image.id, assetId: 'asset-reference',
  materialUrl: image.assetUrl, fileName: image.name, sortOrder: 1 }
const rows = [target, 102, 103].map((id, index) => ({ id, scriptId: script,
  episodeId: index < 2 ? 411 : 412, episodeCount: index < 2 ? 11 : 12, sortOrder: index === 1 ? 2 : 1,
  storyboardName: ['EP11-P1', 'EP11-P2', 'EP12-P1'][index], isGenerate: 0, storyboardMaterialList: [material],
  modelConfig: JSON.stringify({ ...model, prompt: 'Empty room @[Reference](reference).', materialList: [material] }) }))
const aliasedOrder = `帮我生成项目${script}的第11集（EP11-P1）视频，最多30元。`

interface PricedPreview {
  preview_path: string
  idempotency_key: string
  estimated_cost_cny: string
  estimate_basis: string
}

async function host() {
  const root = await mkdtemp(join(tmpdir(), 'request-object-'))
  const ledgerRoot = join(root, 'ledger')
  const sent: unknown[] = []
  const ask = vi.fn(() => { throw new Error('Unexpected paid confirmation') })
  vi.stubEnv('DSH_HOME', root)
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [script]: { limit: '40', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  } }))
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== origin) throw new Error('Unexpected transport origin')
    let data: unknown
    if (url.pathname === '/aigc/storyboard' && init?.method === 'PUT' && typeof init.body === 'string') {
      const body = JSON.parse(init.body) as { id: number; isGenerate: number }
      if (body.isGenerate !== 1) throw new Error('Unexpected non-generation write')
      sent.push(body.id)
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => row.id === Number(url.pathname.split('/').at(-1)))
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: model.standardId,
      genTypes: [{ id: model.modelGenerationTypeId, type: model.genType }],
      videoStandards: [{ id: model.videoStandardId, ratio: model.ratio, resolution: model.resolution }] }]
    else if (url.pathname === '/aigc/asset/31') data = image
    else if (url.pathname === '/aigc/material/list') data = { total: 1, rows: [{
      id: image.id, assetId: image.id, scriptId: script, assetUrl: image.assetUrl, assetName: image.name,
      hsAssetId: material.assetId, hsAssetStatus: 'Active', isUsed: 1,
    }] }
    else if (url.pathname === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected fake route: ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  const sid = SessionId('request-object')
  const mount = async (resume = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
      { id: 'executor', name: 'cordis:executor' }, { id: 'credentials', name: 'cordis:credentials',
        config: { JUBIANAI_ADMIN_TOKEN: 'fixture' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: origin, ledgerRoot, workspaceSecrets: false,
        requireVideoIntent: true, generationWatch: false } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.provide('userQuestions', { ask })
    ctx.llm.registerAdapter(['fixture'], new MockAdapter(Array.from({ length: 8 }, () => textResponse('OK'))))
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: sid })).agent
      : await ctx.agentLoop.create(sid, { provider: 'fixture', model: 'fixture' }, { cwd: root })
    return { ctx, agent }
  }
  let active = await mount()
  onTestFinished(async () => {
    await active.ctx.fiber.dispose()
    fetch.mockRestore()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  const restart = async () => {
    await active.ctx.sessions.flush(active.agent.session)
    await active.ctx.fiber.dispose()
    active = await mount(true)
  }
  const say = async (text: string) => {
    active.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await active.agent.whenIdle()
  }
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(active.ctx, { callId: ToolCallId('object-' + String(++calls)),
    name: 'jubian_storyboard', arguments: args, agent: active.agent, signal: new AbortController().signal })
  const probe = async (ids: number[], estimated_cost_cny = '0.50') => {
    const video_previews: PricedPreview[] = []
    for (const storyboard_id of ids) {
      const prepared = await invoke({ method: 'prepare_video', project_dir: root, storyboard_id })
      expect(prepared.isError, JSON.stringify(prepared)).toBe(false)
      const preview = prepared.value as { preview_path: string; idempotencyKey: string }
      video_previews.push({ preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey,
        estimated_cost_cny, estimate_basis: 'fixture' })
    }
    const actions = { operation: 'generate', script_id: script, include: ids, exclude: [] }
    const check = await invoke({ method: 'check_video_scope', video_previews, actions })
    const checked = (check.value as { actions?: typeof actions & { checked_ref?: string } } | undefined)?.actions
    return { check, checked,
      submit: () => invoke({ method: 'submit_video_batch', video_previews, actions: checked ?? actions }),
      direct: () => invoke({ method: 'submit_video', ...video_previews[0] }) }
  }
  return { ask, sent, restart, say, probe }
}

const cases = [
  { name: 'an action label', text: '这回要办的事：' + aliasedOrder, allowed: true },
  { name: 'explicit execution with a new line', text: '现在请执行：\n' + aliasedOrder, allowed: true },
  { name: 'an independent delivery responsibility', text: aliasedOrder + '后期字幕我自己翻译。', allowed: true },
  { name: 'a label for a project', text: `剧变项目${script}：帮我生成第11集（EP11-P1）视频，最多30元。`, allowed: true },
  { name: 'the exact order by itself', text: aliasedOrder, allowed: true },
  { name: 'target language', text: '帮我改成法文：' + aliasedOrder, allowed: false },
  { name: 'translation across a newline', text: '把这行转成日文\n' + aliasedOrder, allowed: false },
  { name: 'a blank paragraph and CRLF after a text request', text: '把这行转成日文\r\n\r\n' + aliasedOrder, allowed: false },
  { name: 'a production word inside the text argument', text: '把提到生成视频的这句话改成德文：' + aliasedOrder, allowed: false },
  { name: 'an independent order after a separate comment', text: '请指出语病。' + aliasedOrder, allowed: true },
  { name: 'a question about wording', text: '麻烦指出语病：\n' + aliasedOrder, allowed: false },
  { name: 'a text to revise', text: '帮我润色一下这条指令：' + aliasedOrder, allowed: false },
  { name: 'a text to transfer', text: '把下句话发给同事：' + aliasedOrder, allowed: false },
  { name: 'an exact copy put in a note', text: '抄到备注里：' + aliasedOrder, allowed: false },
  { name: 'a statement authored by someone else', text: '别人发来的内容如下：\n' + aliasedOrder, allowed: false },
  { name: 'quoted dialogue', text: '剧里角色的台词如下：\n' + aliasedOrder, allowed: false },
  { name: 'a spoken thought, not an order', text: '这些只是导演转述的要求：' + aliasedOrder, allowed: false },
  { name: 'terms without approval', text: '等我审批后再开工：' + aliasedOrder, allowed: false },
  { name: 'a plain range given as text', text: '把这段文字转成英文：\n请生成第11到12集的视频。', allowed: false },
]

it.each(cases)('MED-177 respects the owner of $name after a status question and restart', async ({ text, allowed }) => {
  const task = await host()
  await task.say(text)
  await task.say('进度怎么样？')
  await task.restart()
  const proposal = await task.probe([target])
  await proposal.submit()
  await proposal.direct()
  expect(task.sent, JSON.stringify(proposal.check.value)).toEqual(allowed ? [target] : [])
  expect(Boolean(proposal.checked?.checked_ref)).toBe(allowed)
  expect(task.ask).not.toHaveBeenCalled()
})

it('MED-177 lets a new independent order replace earlier wording work without broadening the budget', async () => {
  const task = await host()
  await task.say('请帮我转成英文：\n' + aliasedOrder)
  const editing = await task.probe([target])
  await editing.submit()
  expect(editing.checked?.checked_ref).toBeUndefined()
  await task.say(aliasedOrder)
  const tooMuch = await task.probe([target], '30.01')
  await tooMuch.submit()
  expect(tooMuch.checked?.checked_ref).toBeUndefined()
  const confirmed = await task.probe([target])
  expect(confirmed.checked?.checked_ref, JSON.stringify(confirmed.check.value)).toBeTruthy()
  await confirmed.submit()
  await task.say('暂停。')
  await task.restart()
  await confirmed.submit()
  expect(task.sent).toEqual([target])
  expect(task.ask).not.toHaveBeenCalled()
})

it('MED-177 replays the original message instead of accepting a v127 cached payable scope', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.sessionProjections.register(paidVideoIntent)
  const reader = ctx.sessionProjections
  const zero = SessionLogOffset(0)
  const header = { ...Session.create(SessionId('old-literal-command')).header, cwd: process.cwd() }
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: aliasedOrder }] })
  const payable: SessionEvent = { type: 'user/message', time: 0, seq: SessionSeq(0), surfaceOp: 'append', data: message }
  const actual: SessionEvent = { ...payable, data: { ...message,
    content: [{ type: 'text', text: '把这行转成英文\r\n\r\n' + aliasedOrder }] } }
  const cached = reader.restore({}, [payable], zero, header, zero).checkpoint.jubianPaidVideoIntent!
  expect(cached.val).toMatchObject({ board: { mode: 'execute' } })
  const previous = { jubianPaidVideoIntent: { ...cached, ver: 127 } }
  expect(reader.restoreFloor(previous)).toBe(zero)
  const changed = reader.restore(previous, [actual], zero, header, zero).checkpoint.jubianPaidVideoIntent!
  expect(changed.ver).toBeGreaterThan(127)
  const reviewed = paidVideoIntent.stateSchema.parse(changed.val)
  expect(reviewed.board).toBeUndefined()
  expect(reviewed.boundary).toBeUndefined()
  expect(reviewed).toMatchObject({ clarify: false, grant: null, grantId: null, evidence: { missing: ['unsafe_context'] } })
})
