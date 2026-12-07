import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as DramaSettings from '@deepseek-ai/dsh-drama-settings'
import { JubianLedger, readProjectBudget } from '@deepseek-ai/dsh-jubian'
import Llm, { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

it.each([
  { text: '每集预算100元', approved: false },
  { text: '项目2708预算100元用于第11集', approved: false },
  { text: '项目2708总预算100元，制作第11至15集', approved: true },
  { text: '项目2708总预算100元，每集预算20元', approved: true },
])('keeps episode allocations out of the real project budget tool: $text', async ({ text, approved }) => {
  const project = await mkdtemp(join(tmpdir(), 'jubian-episode-budget-'))
  onTestFinished(() => rm(project, { recursive: true, force: true }))
  const ledgerRoot = join(project, 'ledger')
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  const noNetwork = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network in budget authorization test'))
  onTestFinished(() => {
    noNetwork.mockRestore()
  })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'tool-executor-native', name: 'cordis:native-executor' },
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'test-token' } },
    { id: 'drama-settings', name: 'cordis:drama' },
    { id: 'jubian', name: 'cordis:jubian', config: { ledgerRoot, workspaceSecrets: false } },
  ], builtins: { 'native-executor': NativeToolExecutor,
    prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, drama: DramaSettings, jubian: Jubian } })
  await ctx.plugin(Llm); await ctx.plugin(SessionStore); await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] })
  const ledger = new JubianLedger({ root: ledgerRoot })
  const before = await readProjectBudget(ledger, 2708)
  try {
    const adapter = new MockAdapter([
      toolCallResponse('read-budget', 'jubian_budget', { action: 'read', script_id: 2708 }),
      (options) => {
        const block = options.messages.findLast(message => message.role === 'tool')?.content[0]
        if (block?.type !== 'text') throw new Error('Missing logged budget read')
        const value = JSON.parse(block.text) as { revision: string }
        return toolCallResponse('update-budget', 'jubian_budget', { action: 'update', script_id: 2708,
          project_dir: project, limit_cny: '100', expected_revision: value.revision })
      },
      toolCallResponse('read-after', 'jubian_budget', { action: 'read', script_id: 2708 }),
      textResponse('Budget verification complete.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('budget-owner'), { provider: 'mock', model: 'mock' }, { cwd: project })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
    const result = agent.session.snapshotEvents().find(event => event.type === 'tool/result'
      && event.data.message.toolCallId === ToolCallId('update-budget'))
    expect(result?.type === 'tool/result' && result.data.message.isError, JSON.stringify(result?.data)).toBe(!approved)
    const after = await readProjectBudget(ledger, 2708)
    if (approved) expect(after).toMatchObject({ source: 'project', limit_cents: 10000,
      settled_cents: 0, reserved_cents: 0, remaining_cents: 10000 })
    else expect(after).toEqual(before)
    expect(await ledger.records()).toEqual([])
    expect(noNetwork).not.toHaveBeenCalled()
  } finally { noNetwork.mockRestore() }
})
