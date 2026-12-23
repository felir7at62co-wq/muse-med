import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

interface Preview {
  edits: { storyboard_id: number; changes: Record<string, unknown> }[]
  targets: { storyboard_id: number; after: { prompt: string } }[]
  preview_path: string
  fingerprint: string
}

function result(request: GenerateOptions) {
  const block = request.messages.filter(message => message.role === 'tool').at(-1)?.content[0]
  if (block?.type !== 'text') throw new Error('Missing visible preview')
  return block.text
}

it.each(['single', 'batch', 'reordered'])('keeps the full edit plan and one visible result per %s preview', async (mode) => {
  const tool = 'jubian_storyboard'
  const prompt = '标记' + '灯'.repeat(335) + '😀\r\ne\u0301\t  !'
  expect(Buffer.byteLength(prompt)).toBe(1024)
  const first = { storyboard_id: 1, changes: { name: 'one', prompt, sort_order: 1 } }
  const second = { storyboard_id: 2, changes: { prompt: '景'.repeat(341) } }
  const last = { storyboard_id: 3, changes: { prompt: prompt + ' ' } }
  const rows = [first, second, last]
  const boards = new Map(rows.map(({ storyboard_id: id }) => [id, { id, scriptId: 91, storyboardName: 'old',
    episodeCount: 1, modelConfig: JSON.stringify({ prompt: '原文' }), isGenerate: 0, storyboardMaterialList: [] }]))
  const writes: number[] = []
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'executor', name: 'cordis:executor' }, { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'fixture' } },
  ], builtins: { executor: NativeToolExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, jubian: Jubian } })
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
    if (init?.method === 'PUT' && path.endsWith('/aigc/storyboard') && typeof init.body === 'string') {
      const body = JSON.parse(init.body) as NonNullable<ReturnType<typeof boards.get>>
      expect(body.isGenerate).toBe(0)
      boards.set(body.id, body)
      writes.push(body.id)
      return new Response(JSON.stringify({ code: 200, data: null }))
    }
    const board = boards.get(Number(path.split('/').at(-1)))
    if (init?.method !== 'GET' || !path.includes('/aigc/storyboard/') || !board) throw new Error('Unexpected request')
    return new Response(JSON.stringify({ code: 200, data: board }))
  })
  try {
    await ctx.loader.create({ name: 'cordis:jubian', config: { ledgerRoot: join(home, 'ledger'), baseUrl: 'https://fixture.invalid',
      workspaceSecrets: false, generationWatch: false, promptRiskReview: { terms: ['标记'], contextChars: 8 } } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    await ctx.plugin(Llm); await ctx.plugin(Sessions); await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] })
    await writeFile(join(home, 'project_config.json'), JSON.stringify({ jubian_script_id: 91 }))
    const base = { script_id: 91, project_dir: home }
    const args = mode === 'single' ? { ...base, method: 'edit_preview', ...first }
      : { ...base, method: 'edit_batch_preview', edits: mode === 'batch' ? rows : rows.toReversed() }
    const adapter = new MockAdapter([
      toolCallResponse('ordinary', tool, args),
      toolCallResponse('compact', tool, { ...args, compact_preview: true }),
      (request) => {
        if (request.messages.some(message => message.role === 'tool' && message.isError)) return textResponse('未执行。')
        const { fingerprint, preview_path } = JSON.parse(result(request)) as Preview
        return toolCallResponse('apply', tool, { ...base, method: 'edit_apply', preview_path, idempotency_key: fingerprint })
      }, textResponse('已回读。'),
    ])
    ctx.llm.registerAdapter(['fixture'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('compact-' + mode), { provider: 'fixture', model: 'fixture' }, { cwd: home })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先核对预览再原位保存，不生成。' }] }))
    await agent.whenIdle()
    const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    for (const event of results) {
      expect(event.surfaceOp).toBe('append')
      expect(event.data.message.isError, JSON.stringify(event.data.message.content)).toBe(false)
    }
    expect(results).toHaveLength(3)
    expect(adapter.requests[0]!.tools?.find(entry => entry.name === tool)?.parameters).toMatchObject({
      properties: { compact_preview: { type: 'boolean',
        description: '改卡预览默认完整；长提示词可选去重，见同卡 after.prompt。' } },
    })
    const original = result(adapter.requests[1]!)
    const visible = result(adapter.requests[2]!)
    const full = JSON.parse(original) as Preview
    expect(full.edits).toEqual(mode === 'single' ? [first] : rows)
    expect(full).toMatchObject({ paid_requests: 0, prompt_risk_review: { total_matches: mode === 'single' ? 1 : 2 } })
    const expected = full.edits.map((edit, index) => {
      const { prompt: text, ...other_changes } = edit.changes
      if (mode === 'reordered' || index === 1) return edit
      expect(full.targets[index]).toMatchObject({ storyboard_id: edit.storyboard_id, after: { prompt: text } })
      return { storyboard_id: edit.storyboard_id, changed_fields: Object.keys(edit.changes),
        prompt_from: { field: `targets[${index}].after.prompt` }, other_changes }
    })
    expect(visible).toBe(JSON.stringify({ ...full, edits: expected }, null, 2))
    if (mode !== 'reordered') {
      const { edits } = JSON.parse(visible) as { edits: { prompt_from: { field: string } }[] }
      expect(validateJsonSchemaValue(ctx.tools.get(tool)!.parameters,
        { ...base, method: 'edit_preview', storyboard_id: 1, changes: { prompt: edits[0]!.prompt_from } }, '')).not.toEqual([])
    }
    expect(JSON.parse(await readFile(full.preview_path, 'utf8'))).toMatchObject({
      fingerprint: full.fingerprint, edits: full.edits, targets: full.targets,
    })
    expect(JSON.parse(result(adapter.requests[3]!))).toMatchObject({ paid_requests: 0,
      items: full.edits.map(edit => ({ storyboard_id: edit.storyboard_id, verified_readback: true })) })
    expect(writes.sort((left, right) => left - right)).toEqual(full.edits.map(edit => edit.storyboard_id))
    for (const edit of full.edits) {
      expect(JSON.parse(boards.get(edit.storyboard_id)!.modelConfig)).toMatchObject({ prompt: edit.changes.prompt })
    }
  } finally { try { await ctx.fiber.dispose() } finally { transport.mockRestore() } }
})
