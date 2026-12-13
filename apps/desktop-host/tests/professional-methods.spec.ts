/** Company methods remain deferred and scoped in the standard short-drama composition. */
import { readFile } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import { expect, it, vi } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as Persona from '@deepseek-ai/dsh-persona'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import Skills, { BUNDLED_SKILL_RANK, type SkillCandidate } from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { configurationFixture } from '../../../packages/settings/settings/tests/configuration-fixture.ts'
import * as Craft from '../src/craft.ts'

it('offers a company method by purpose and logs its selected body in the following native request', async () => {
  const rows = parseYaml(await readFile(new URL('../presets/short-drama-v2/agent.cordis.yml', import.meta.url), 'utf8'), {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ __jsExpr: value }) }],
  }) as { id: string; config?: Persona.Config & ToolSkill.Config }[]
  const persona = rows.find(row => row.id === 'persona')?.config
  const skillTool = rows.find(row => row.id === 'tool-skill')?.config
  if (persona === undefined || skillTool === undefined) throw Error('Standard short-drama composition is incomplete')
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'skills', name: 'cordis:skills' },
  ], builtins: { prompt: SystemPrompt, tools: Tools, skills: Skills, persona: Persona, craft: Craft, 'skill-tool': ToolSkill } })
  try {
    await ctx.plugin(Llm); await ctx.plugin(Sessions); await ctx.plugin(SessionProjections)
    await ctx.plugin(NativeToolExecutor); await ctx.plugin(LocalFs, { cwd: home })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: home }).await()
    await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] }).await()
    await ctx.plugin(AgentPresets, { default: 'lean' })
    const remove = await ctx.agentPresets.register({ id: 'lean', plugins: [
      { name: 'cordis:persona', config: persona }, { name: 'cordis:craft' }, { name: 'cordis:skill-tool', config: skillTool },
    ] })
    ctx.effect(() => remove)
    const body = 'SYNTHETIC_METHOD_BODY: compare the authorized passage and preserve the chosen result; no scene answer.'
    const readScopes: unknown[] = []
    ctx.skills.registerProvider(() => ({
      name: 'fixture-company',
      async list() {
        const candidate: SkillCandidate = { name: 'company-generic-editing', description: '修改现有剧本或局部镜头时，定位问题、保留作者选择并核对受影响内容。',
          source: 'company', provider: 'fixture-company', rank: BUNDLED_SKILL_RANK, locator: 'synthetic-v1',
          invocation: { modelInvocable: true, userInvocable: true }, metadata: { knowledge: { id: 'doc-synthetic', sha256: '1'.repeat(64) } } }
        return { candidates: [candidate], complete: true }
      },
      async get(candidate) {
        readScopes.push(ctx.agents.currentInitiator())
        return { ...candidate, content: body }
      },
    }))
    const registryReads = vi.spyOn(ctx.skills, 'get')
    await ctx.loader.await()
    const adapter = new MockAdapter([
      toolCallResponse('method', 'skill', { name: 'company-generic-editing' }),
      toolCallResponse('writing', 'skill', { name: 'muse-manuscript-writing' }), textResponse('Synthetic delivery only.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('professional-methods'), { provider: 'mock', model: 'mock' }, { cwd: home })
    await ctx.agentPresets.mount(agent.ctx, 'lean')
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '只修这一处动作，保留原来的结尾。' }] }))
    await agent.whenIdle()
    expect(adapter.requests).toHaveLength(3)
    const first = adapter.requests[0]!
    const catalog = first.messages.flatMap(message => message.source?.kind === 'skill-catalog' ? message.source.entries : [])
    expect(catalog.find(row => row.name === 'company-generic-editing')?.description).toContain('局部镜头')
    expect(JSON.stringify(first.messages)).not.toContain(body)
    const next = JSON.stringify(adapter.requests[1]!.messages)
    expect(next).toContain(body)
    expect(JSON.stringify(agent.session.snapshotEvents())).toContain(body)
    expect(readScopes.length).toBeGreaterThan(0)
    expect(readScopes.every(scope => scope === agent)).toBe(true)
    const selectedReads = registryReads.mock.calls.filter(([name]) => name === 'company-generic-editing')
    expect(selectedReads.length).toBeGreaterThan(0)
    expect(selectedReads.every(([, view]) => view?.scope === agent && view.cwd === home)).toBe(true)
    expect(JSON.stringify(first.messages)).toContain('目录摘要只用于选材')
    expect(JSON.stringify(first.messages)).toContain('只处理用户指定的集数、章节和修改部位')
    expect(JSON.stringify(first.messages)).not.toContain('在收到请求的这一轮调用 create_goal')
    const writing = JSON.stringify(adapter.requests[2]!.messages)
    expect(writing).toContain('本轮明确点名的修订按最新范围落实')
    expect(writing).toContain('已点名要改的地方不因它曾由用户写过就拒改')
    expect(writing).not.toContain('保留还是改回由你判断')
    expect(writing).not.toContain('用户改过的字不动，和别处有矛盾先问用户')
    const guidance = first.messages.flatMap(message => message.content).flatMap(part => part.type === 'text' ? part.text.split('\n') : [])
      .find(line => line.startsWith('专业写作方法从'))
    await expect(JSON.stringify({
      guidance,
      directory: catalog.filter(row => row.name === 'company-generic-editing'),
      bodyBeforeSelection: JSON.stringify(first.messages).includes(body),
      selectedBodyInFollowingRequest: next.includes(body),
      selectedBodyLogged: JSON.stringify(agent.session.snapshotEvents()).includes(body),
      explicitCurrentRevisionRuleLoaded: writing.includes('本轮明确点名的修订按最新范围落实'),
    }, null, 2) + '\n').toMatchFileSnapshot('./expected/professional-methods.json')
  } finally { await ctx.fiber.dispose() }
})
