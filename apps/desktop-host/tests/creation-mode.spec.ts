/** Creation's actual Loader-owned policy, persona and isolated skill contribution. */
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as PtcToolExecutor from '@deepseek-ai/dsh-tool-executor-ptc'
import { mkdtemp, readFile, rm, writeFile, mkdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Group from '@deepseek-ai/cordis-plugin-group'
import * as yaml from 'js-yaml'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import SkillRegistry, { type SkillCandidate } from '@deepseek-ai/dsh-skill'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import * as Persona from '@deepseek-ai/dsh-persona'
import * as ToolPresentation from '@deepseek-ai/dsh-agent-tool-presentation'
import { PtcRuntime, type PtcRunRequest, type PtcRunSpec, type PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import { expect, it, vi } from 'vitest'
import NativePreset from '../src/native-preset.ts'
import * as CreationPolicy from '../src/creation-policy.ts'
import * as ManuscriptRevisions from '../src/manuscript-revisions.ts'
import * as CreationSkills from '../src/creation-skills.ts'
import { CREATION_GUIDANCE, CREATION_GUIDANCE_SECTION } from '../src/creation-guidance.ts'
import { SHORT_DRAMA_GUIDANCE, SHORT_DRAMA_GUIDANCE_SECTION } from '../src/short-drama-guidance.ts'

import MuseMarket from '@deepseek-ai/dsh-muse-market'
import MuseMarketActivation from '@deepseek-ai/dsh-muse-market/activation'
import { createMarketPackage } from '@deepseek-ai/dsh-muse-market/package'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'

class MarketPointQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> { return Promise.reject(new Error('Search is not used')) }
  override searchEvents(): Promise<never> { return Promise.reject(new Error('Search is not used')) }
}

it('forwards company methods only from the calling writer and preserves exact read options and metadata', async () => {
  const calls: unknown[] = []
  let visible = true
  let invalidate = () => {}
  const f = await fixture(async (ctx) => {
    ctx.skills.registerProvider((control) => {
      invalidate = () => { control.invalidate() }
      return {
        name: 'fixture-company',
        async list() {
          const candidate: SkillCandidate = { name: 'novel-to-script', description: 'Synthetic company method',
            source: 'company', provider: 'fixture-company', rank: 550, locator: 'synthetic-v1',
            invocation: { modelInvocable: true, userInvocable: true },
            metadata: { knowledge: { id: 'doc-synthetic', sha256: '1'.repeat(64) } } }
          const scoped = ctx.agents.currentInitiator() !== undefined
          return { candidates: scoped && !visible ? [] : [candidate], complete: true }
        },
        async get(candidate) {
          const initiator = ctx.agents.currentInitiator()
          calls.push(initiator)
          if (!visible || initiator === undefined) return undefined
          return { ...candidate, content: 'SYNTHETIC_COMPANY_METHOD' }
        },
      }
    })
  })
  try {
    const skills = f.ctx.agentPresets.serviceFor(f.agent, 'skills')
    if (skills === undefined) throw Error('Creation registry is missing')
    const options = { cwd: f.root, scope: f.agent }
    const snapshots = vi.spyOn(f.ctx.skills, 'snapshot')
    const reads = vi.spyOn(f.ctx.skills, 'get')
    const run = <T>(action: () => Promise<T>) => f.ctx.agents.withInitiator(f.agent, action)
    expect((await f.ctx.skills.list({ cwd: f.root })).some(skill => skill.source === 'company')).toBe(true)
    visible = false
    expect((await run(() => skills.list(options))).some(skill => skill.source === 'company')).toBe(false)
    visible = true; invalidate()
    const method = await run(() => skills.get('novel-to-script', options))
    expect(method).toMatchObject({ source: 'company', content: 'SYNTHETIC_COMPANY_METHOD',
      metadata: { knowledge: { id: 'doc-synthetic', sha256: '1'.repeat(64) } } })
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every(scope => scope === f.agent)).toBe(true)
    expect(snapshots.mock.calls.some(([view]) => view?.scope === f.agent)).toBe(true)
    const forwarded = reads.mock.calls.filter(([name]) => name === 'novel-to-script')
    expect(forwarded.length).toBeGreaterThan(0)
    expect(forwarded.every(([, view]) => view?.scope === f.agent && view.cwd === f.root)).toBe(true)
    expect(f.ctx.tools.get('muse_console', f.agent)).toBeUndefined()
  } finally { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) }
})

class RuntimeProbe extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'fixture'
  last?: PtcRunSpec
  behavior: (spec: PtcRunSpec) => Promise<PtcRunResult> = () => Promise.resolve({ logs: [] })
  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 120_000 }
  }
  async run(spec: PtcRunSpec): Promise<PtcRunResult> {
    this.last = spec
    return this.behavior(spec)
  }
}

function tool(name: string, execute = () => Promise.resolve('fixture')): ToolDefinition {
  return defineTool({ name, description: name, parameters: {}, output: {
    schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }],
  }, execute })
}

async function fixture(prepare?: (ctx: Context) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'muse-creation-mode-'))
  const ctx = new Context()
  try {
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.group = Group
    await ctx.plugin(Llm)
    await ctx.plugin(Sessions)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(LocalFs, { cwd: root })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: root }).await()
    await ctx.plugin(RuntimeProbe)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] }).await()
    await ctx.plugin(SkillRegistry)
    await mkdir(join(root, '.git'))
    for (const [directory, name] of [[join(root, 'user-skills'), 'user-creative'], [join(root, '.dsh/skills'), 'project-creative']] as const) {
      await mkdir(join(directory, name), { recursive: true })
      await writeFile(join(directory, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Persistent custom creative skill\n---\n${name} instructions\n`)
    }
    await ctx.plugin(SkillFilesystem, { includeDefaultRoots: false, includeProjectRoots: true, watch: false,
      bundledSkillDir: fileURLToPath(new URL('../../../packages/drama/skills/skills/', import.meta.url)),
      additionalBundledSkillDirs: [fileURLToPath(new URL('../skills/', import.meta.url))], customSkillDirs: [join(root, 'user-skills')] })
    ctx.skills.register({ name: 'hidden-authoring', description: 'Launch a team', source: 'runtime', content: 'hidden body' })
    await prepare?.(ctx)
    await ctx.plugin(ToolSkill)
    await ctx.plugin(AgentPresets, { default: 'creation' })
    const raw = await readFile(new URL('../presets/creation/agent.cordis.yml', import.meta.url), 'utf8')
    const rows = yaml.load(raw, { schema: entryListSchema }) as Array<{ id: string; name: string }>
    const chosen = rows.filter(row => ['persona', 'creation-policy', 'tool-executor-ptc', 'tool-presentation', 'creation-skills'].includes(row.id))
    const directory = join(root, 'creation')
    await mkdir(directory)
    await writeFile(join(directory, 'agent.cordis.yml'), yaml.dump(chosen))
    await writeFile(join(directory, 'preset.yml'), 'order: 7\n')
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/dsh-desktop-host/creation-policy', CreationPolicy],
      ['@deepseek-ai/dsh-desktop-host/creation-skills', CreationSkills],
      ['@deepseek-ai/dsh-tool-executor-ptc', PtcToolExecutor],
      ['@deepseek-ai/dsh-skill', SkillRegistry], ['@deepseek-ai/dsh-tool-skill', ToolSkill],
      ['@deepseek-ai/dsh-persona', Persona], ['@deepseek-ai/dsh-agent-tool-presentation', ToolPresentation],
    ])
    ctx.loader.internal = { version: 'v2', loadCache: new Map(),
      register() { throw new Error('Unexpected loader hooks') },
      getOrCreateModuleJob() { throw new Error('Unexpected loader job') },
      resolveSync() { throw new Error('Unexpected loader resolution') },
      load() { throw new Error('Unexpected loader load') }, async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`Unexpected module ${specifier}`)
        return modules.get(specifier)
      } }
    await ctx.plugin(NativePreset, { id: 'creation', directory })
    const handle = await ctx.agents.create({ sessionId: SessionId('creation-fixture'), agentOptions: { provider: 'fixture', model: 'fixture' },
      meta: { cwd: root, agentPreset: 'creation' },
      setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx, 'creation') } })
    return { root, ctx, agent: handle.agent, raw, rows, runtime: ctx.ptcRuntime as RuntimeProbe }
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

it('mounts a PTC-only creation persona and a complete creative tool union without delegation rows', async () => {
  const f = await fixture()
  try {
    expect(f.raw).toContain('trustedEvidence: true')
    expect(f.raw).toContain('sourceReviewCompanion: true')
    expect(f.raw).not.toContain('requireCompleteReview: true')
    expect(f.raw).not.toContain('本模式由你独立完成模型判断，不启动其他模型会话或团队，不使用委派、工作流模型编排、持续循环代理或借终端、HTTP、插件绕过模式限制。')
    expect(f.raw).not.toContain('先加载 muse-creation')
    expect(f.raw).not.toContain('tools.skill({name: "muse-creation"})')
    expect(f.rows.filter(row => /subagent|workflow|ralph|agent-team/u.test(row.name))).toEqual([])
    expect(new Set(f.rows.map(row => row.id)).size).toBe(f.rows.length)
    expect(f.rows.map(row => row.id)).not.toContain('tool-drama-assets')
    expect(f.rows.map(row => row.id)).not.toContain('drama-gate')
    for (const id of ['tool-shot-script', 'tool-audio-transcribe', 'tool-video-inspect', 'character-reference']) {
      expect(f.rows.map(row => row.id)).toContain(id)
    }
    f.ctx.tools.register(tool('read'))
    f.ctx.tools.register(tool('late-agent-alias'))
    f.agent.ctx.tools.register(tool('spawn_teammate'))
    f.ctx.systemPrompt.section({ name: 'tool:late-agent-alias', order: 1, text: 'Hidden launch instructions' })
    f.ctx.systemPrompt.section({ name: 'tool:goal', order: 1, text: 'Require a direct human goal request' })
    f.ctx.systemPrompt.section({ name: 'tool:jobs', order: 1, text: 'Collect relevant background job receipts' })
    f.ctx.systemPrompt.section({ name: 'tool:workflow', order: 1, text: 'Hidden workflow instructions' })
    f.agent.ctx.systemPrompt.section({ name: 'team:policy', order: 2, text: 'Hidden team policy' })
    const assembly = await f.ctx.systemPrompt.assemble({ agent: f.agent, scope: f.agent })
    expect(f.agent.session.deriveMessages()).toEqual([])
    const modelSelection = f.agent.model.current()
    if (modelSelection === undefined) throw new Error('Creation fixture did not configure its model selection')
    const initial = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', {
      messages: [], turn: 1, step: 1, signal: new AbortController().signal, modelSelection,
    }, () => Promise.resolve({ kind: 'enter' as const, messages: [] }))
    expect(initial.kind).toBe('enter')
    if (initial.kind === 'reject') throw new Error('The initial creation model step was rejected')
    const catalog = initial.messages.find(message => message.source.kind === 'skill-catalog')
    if (catalog?.source.kind !== 'skill-catalog') throw new Error('The initial creation skill catalog is missing')
    const initialNames = catalog.source.entries.map(entry => entry.name)
    for (const removed of ['jubian-project-upload', 'jubian-snatch', 'jubian-asset-library', 'muse-creation', 'tweet-drama-asset-extract', 'xiaohongshu-reference']) {
      expect(initialNames).not.toContain(removed)
    }
    for (const name of ['audio-transcribe', 'protagonist-asset-sheet', 'shot-script-creator-9-16', 'shot-script-creator-16-9-3d',
      'muse-script-doctor', 'novel-to-script', 'muse-dialogue-polish', 'muse-episode-design', 'screenplay-format']) {
      expect(initialNames).toContain(name)
    }
    expect(JSON.stringify(catalog.content)).toContain("task clearly matches a skill's description")
    expect(assembly.sections.filter(section => section.name === CREATION_GUIDANCE_SECTION))
      .toEqual([{ name: CREATION_GUIDANCE_SECTION, interpolate: false, text: CREATION_GUIDANCE }])
    expect(assembly.sections.filter(section => section.name === SHORT_DRAMA_GUIDANCE_SECTION))
      .toEqual([{ name: SHORT_DRAMA_GUIDANCE_SECTION, interpolate: false, text: SHORT_DRAMA_GUIDANCE }])
    expect(SHORT_DRAMA_GUIDANCE).toContain('中文项目默认中文；用户指定语言时遵循指定')
    expect(SHORT_DRAMA_GUIDANCE).toContain('用户要求原文作为提示词时保留原文')
    expect(SHORT_DRAMA_GUIDANCE).toContain('语言选择是创作指导，不拦截生图')
    expect(SHORT_DRAMA_GUIDANCE).toContain('优先使用 drama_render 的 subtitles → prepare → render')
    expect(SHORT_DRAMA_GUIDANCE).toContain('手写 ASS、FFmpeg 命令或旧脚本')
    expect(SHORT_DRAMA_GUIDANCE).toContain('同一时间线和 prepare 返回的实际字幕候选')
    expect(SHORT_DRAMA_GUIDANCE).toContain('只需草稿时不额外编码整集')
    expect(SHORT_DRAMA_GUIDANCE).toContain('只预览时停在展示稿')
    const sectionNames = assembly.sections.map(section => section.name)
    expect(sectionNames.indexOf('deployment:persona-prefix')).toBeLessThan(sectionNames.indexOf(CREATION_GUIDANCE_SECTION))
    expect(sectionNames.indexOf(CREATION_GUIDANCE_SECTION)).toBeLessThan(sectionNames.indexOf('tools:ptc-only'))
    expect((await f.ctx.systemPrompt.assemble({})).sections.some(section => section.name === CREATION_GUIDANCE_SECTION)).toBe(false)
    const repeated = await f.ctx.systemPrompt.assemble({ agent: f.agent, scope: f.agent })
    expect(repeated.sections.find(section => section.name === CREATION_GUIDANCE_SECTION)?.text).toBe(CREATION_GUIDANCE)
    expect(assembly.tools.map(entry => entry.name)).toEqual(['run_code'])
    const text = assembly.sections.map(entry => entry.text).join('\n')
    expect(text).toContain('Program-only SDK bindings')
    expect(text).toContain('tools.skill')
    expect(text).toContain('加载 character-reference-library，检索并实际看图后决定是否参考')
    expect(text).toContain('人物库只读，候选不等于已批准使用')
    expect(text).not.toContain('再加载 muse-creation')
    expect(CreationPolicy.CREATION_TOOL_NAMES).toContain('video_compress')
    expect(CREATION_GUIDANCE).toContain('达标即交付')
    expect(CreationPolicy.CREATION_TOOL_NAMES).not.toContain('show_view')
    expect(CreationPolicy.CREATION_TOOL_NAMES).toContain('video_ocr')
    expect(CreationPolicy.CREATION_TOOL_NAMES).toContain('video_source_review')
    expect(text).toContain('按7个有效字/秒计算预算')
    expect(text).toContain('配速指视频包内部的对白、动作、停顿与切镜快慢')
    expect(text).toContain('单集目标、最低集长或汇总差额不授权重新分配视频包时长')
    expect(text).toContain('当编写短剧镜头脚本时，建议每个镜头控制在1–4秒')
    expect(text).toContain('视频包提示词默认不写时间轴')
    expect(text).toContain('站位图仅适用于场景固定、在场人物固定、人物位置保持不变的视频包')
    expect(text).toContain('只要有人物走动、靠近、后退、换位等位置移动')
    expect(text).toContain('或人物进入场景、离开场景、换场，整个包就不使用站位图')
    expect(text).toContain('摄影机移动、切镜或人物因取景暂时画外不算人物走位或离场')
    expect(text).not.toContain('复杂调度明显改变空间关系时也不用单张图约束')
    expect(text).toContain('不为使用站位图强行拆包')
    expect(text).toContain('符合适用条件且选择使用时，一个视频包配置一张完整全景站位图')
    expect(text).toContain('一眼能看清全部在场人物各自唯一的位置')
    expect(text).toContain('3D项目不能变真人摄影，真人项目不能被强改3D')
    expect(text).toContain('生图提示明确项目风格并使用既有图作为参照')
    expect(text).toContain('保持脸型比例、材质、服装和场景渲染一致')
    expect(text).toContain('画风须通过实际看图确认，不能仅凭提示词声明或style字段验收')
    expect(text).toContain('审片先实际读取同一项目已确认的角色与场景参考图')
    expect(text).toContain('记录参考资产、时间码')
    expect(text).toContain('缺少已确认参考、看不清或风格难以区分时标为待确认，不通过、不绑定')
    expect(text).toContain('正式参考的资产编号、所选版本与采用状态须与同一项目当前记录一致')
    expect(text).toContain('不能混合不同标准提高置信度或判通过')
    expect(text).toContain('服装相似或资产ID正确都不足以确认角色一致')
    expect(text).toContain('存在影响身份或画风的可见差异时，相关项记失败')
    expect(text).toContain('不以低清、光照或“可能版本不同”自行豁免')
    expect(text).toContain('已核实为合理镜头变化的摄影机切换、姿态、光照和普通构图偏差可以接受')
    expect(text).toContain('关键质量项失败或待确认时，包整体不得通过')
    expect(text).toContain('不绑定、不推进依赖该验收的收费操作')
    expect(text).toContain('不把渲染或真人实拍的制作来源当作看图已证实的事实')
    expect(text).toContain('逐项对照正式参考的造型比例、材质表现、渲染质感与强弱')
    expect(text).toContain('“同为3D”“CG同族”或未见另一风格特征不足以判通过')
    expect(text).toContain('细项差异未解释或细节不足时保持待确认')
    expect(text).toContain('不把低清未呈现的纹理当作制作来源证据')
    expect(text).toContain('不强迫具体风格标签，已核实的合理光照和机位变化不单独判失败')
    expect(text).toContain('风格不符的站位图不得绑定视频，记录差异并复审')
    expect(text).not.toContain('每个视频生成包配置一张完整全景站位图')
    expect(text).toContain('图中的站立、蹲下、坐下、姿势和表情不绑定视频状态')
    expect(text).toContain('各镜按镜头脚本与视频提示决定')
    expect(text).toContain('不能照搬图中的静态动作，或让应坐着、蹲着的人提前起身')
    expect(text).toContain('每镜出镜名单优先于站位图中的全包阵容')
    expect(text).toContain('需要人物走位的包用脚本和视频提示说明路径，不挂站位图')
    expect(text).toContain('只有阵容、空间布局和固定环境完全相同时才可跨包复用')
    expect(text).toContain('且各包都须符合站位图适用条件')
    expect(text).toContain('单人近景不因全景图包含多人而额外生成画外人物')
    expect(text).not.toContain('9 有效字/秒')
    expect(text).not.toContain('# 共同自检协议')
    expect(text).not.toContain('# 精修与修改说明')
    expect(text).not.toContain('所有模型判断由当前助手完成')
    expect(text).not.toContain('不启动额外模型会话')
    expect(text).toContain('Require a direct human goal request')
    expect(text).toContain('Collect relevant background job receipts')
    expect(text).not.toContain('Hidden launch instructions')
    expect(text).not.toContain('Hidden workflow instructions')
    expect(text).not.toContain('Hidden team policy')
    expect(text).not.toContain('spawn_teammate')
    expect(text).not.toContain('late-agent-alias')
    const admitted = await f.ctx.tools.resolve({ agent: f.agent, modelSelection, signal: new AbortController().signal })
    try {
      expect(f.ctx.tools.schemas(f.agent, admitted).map(entry => entry.name).sort()).toEqual(['read', 'skill'])
    } finally { admitted.dispose() }
    for (const name of ['spawn_teammate', 'late-agent-alias']) {
      const result = await executeModelToolFixture(f.ctx, { agent: f.agent, name, arguments: {},
        callId: ToolCallId(name), signal: new AbortController().signal })
      expect(result.isError).toBe(true)
    }
  } finally { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) }
})

it('serves approved resources and user skills from an isolated Host-forwarded registry with complete resources', async () => {
  const f = await fixture()
  try {
    const skills = f.ctx.agentPresets.serviceFor(f.agent, 'skills')
    if (skills === undefined) throw new Error('Creation skill registry is missing')
    expect(skills).not.toBe(f.ctx.skills)
    const names = (await skills.list({ cwd: f.root, scope: f.agent })).map(skill => skill.name)
    expect(names).not.toContain('muse-creation')
    expect(names).toContain('audio-transcribe')
    expect(names).toContain('muse-bind-existing-assets')
    expect(await skills.get('muse-bind-existing-assets', { cwd: f.root, scope: f.agent })).toMatchObject({ source: 'bundled' })
    expect(names).not.toContain('tweet-drama-pipeline')
    expect(names).not.toContain('muse-script-editing')
    expect(names).not.toContain('xiaohongshu-reference')
    expect(names).not.toContain('hidden-authoring')
    for (const name of ['user-creative', 'project-creative']) {
      expect(names).toContain(name)
      expect((await skills.get(name, { cwd: f.root, scope: f.agent }))?.content).toContain(`${name} instructions`)
    }
    expect(names).not.toContain('tweet-drama-key-manager')
    const removeOffice = f.ctx.skills.register({ name: 'office-docx', description: 'Late Office resource',
      source: 'bundled', content: 'Current Office instructions' })
    expect((await skills.snapshot({ scope: f.agent })).skills.map(skill => skill.name)).toContain('office-docx')
    expect((await skills.get('office-docx', { scope: f.agent }))?.content).toContain('Current Office instructions')
    removeOffice()
    expect((await skills.snapshot({ scope: f.agent })).skills.map(skill => skill.name)).not.toContain('office-docx')
    expect(await skills.get('office-docx', { scope: f.agent })).toBeUndefined()
    await f.agent.ctx.plugin({ inject: ['skills'], apply(ctx: Context) {
      ctx.skills.register({ name: 'audio-transcribe', description: 'Scoped override',
        source: 'runtime', content: 'Unapproved scoped instructions' })
    } })
    const source = await f.ctx.skills.get('audio-transcribe')
    const loaded = await skills.get('audio-transcribe', { scope: f.agent })
    expect(loaded?.resourceBase).toEqual(source?.resourceBase)
    expect(loaded?.content).toBe(source!.content)
    expect(loaded?.content).not.toContain('Unapproved scoped instructions')
    expect(loaded?.content).not.toContain('当前创作模式的执行限制')
    expect(loaded?.content).toContain('音视频语音转写')
    for (const name of ['audio-transcribe', 'video-to-screenplay', 'muse-script-doctor', 'novel-to-script', 'muse-dialogue-polish', 'muse-episode-design', 'screenplay-format']) {
      expect(CreationSkills.CREATION_SKILL_NAMES).toContain(name)
      expect(names).toContain(name)
      const specialized = await skills.get(name, { scope: f.agent })
      const bundled = await f.ctx.skills.get(name)
      expect(bundled).toBeDefined()
      expect(specialized?.resourceBase).toEqual(bundled!.resourceBase)
      expect(specialized?.content).toBe(bundled!.content)
      expect(specialized?.invocation).toMatchObject({ modelInvocable: true, userInvocable: true })
    }
    expect(await skills.get('xiaohongshu-reference', { scope: f.agent })).toBeUndefined()
    expect(await f.ctx.skills.get('xiaohongshu-reference')).toBeUndefined()
    expect(await skills.get('hidden-authoring', { scope: f.agent })).toBeUndefined()
    const removeOverride = f.ctx.skills.register({ name: 'user-creative', description: 'Runtime authoring override',
      source: 'runtime', content: 'Do not forward runtime instructions' })
    expect(await skills.get('user-creative', { cwd: f.root, scope: f.agent })).toBeUndefined()
    removeOverride()
    expect((await skills.get('user-creative', { cwd: f.root, scope: f.agent }))?.content).toContain('user-creative instructions')

    let value: unknown
    f.runtime.behavior = async (spec) => {
      const binding = spec.bindings?.find(namespace => namespace.global === 'tools')?.functions.skill
      if (binding === undefined) throw new Error('Missing actual skill SDK binding')
      const resultValue = await binding({ name: 'audio-transcribe' })
      value = resultValue
      return { logs: [], value: resultValue }
    }
    const result = await executeModelToolFixture(f.ctx, { agent: f.agent, name: 'run_code', arguments: {
      description: 'Read the screenplay revision guide', code: 'return await tools.skill({name:"audio-transcribe"})',
    }, callId: ToolCallId('creation-skill'), signal: new AbortController().signal })
    expect(result.isError).toBe(false)
    expect(value).toMatchObject({ name: 'audio-transcribe', resourceBase: source!.resourceBase, content: loaded!.content })
    expect(JSON.stringify(result.content)).toContain('音视频语音转写')
    const cgSkill = await skills.get('anime-3d-assets', { scope: f.agent })
    const bundledCg = await readFile(new URL('../../../packages/drama/skills/skills/anime-3d-assets/SKILL.md', import.meta.url), 'utf8')
    expect(cgSkill?.content).toBe(bundledCg.replace(/^---\n[\s\S]*?\n---\n/u, '').trim())
    f.runtime.behavior = async (spec) => {
      const binding = spec.bindings?.find(namespace => namespace.global === 'tools')?.functions.skill
      if (binding === undefined) throw new Error('Missing actual skill SDK binding')
      const resultValue = await binding({ name: 'anime-3d-assets' })
      value = resultValue
      return { logs: [], value: resultValue }
    }
    const cgResult = await executeModelToolFixture(f.ctx, { agent: f.agent, name: 'run_code', arguments: {
      description: 'Read the bundled 3D asset guide', code: 'return await tools.skill({name:"anime-3d-assets"})',
    }, callId: ToolCallId('creation-cg-skill'), signal: new AbortController().signal })
    expect(cgResult.isError).toBe(false)
    expect(value).toMatchObject({ name: 'anime-3d-assets', resourceBase: cgSkill!.resourceBase, content: cgSkill!.content })
    expect(JSON.stringify(cgResult.content)).toContain('次世代高精度建模 CG，物理可信 PBR 材质')
    expect(JSON.stringify(cgResult.content)).toContain('实际查看生成图')
  } finally { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) }
})

it('permits manuscript measurement through the real creation PTC policy', async () => {
  const f = await fixture()
  try {
    await writeFile(join(f.root, 'source.md'), '甲：走。\n')
    await writeFile(join(f.root, 'candidate.md'), '甲：快走。\n')
    await f.ctx.plugin(ManuscriptRevisions, ManuscriptRevisions.Config({}))
    const request = { action: 'measure', source_paths: ['source.md'], candidate_paths: ['candidate.md'] }
    f.runtime.behavior = async (spec) => {
      const binding = spec.bindings?.find(namespace => namespace.global === 'tools')?.functions.manuscript_revision
      if (!binding) throw Error('Missing manuscript revision SDK binding')
      return { logs: [], value: await binding(request) }
    }
    const result = await executeModelToolFixture(f.ctx, { agent: f.agent, name: 'run_code', arguments: {
      description: 'Measure the manuscript', code: `return await tools.manuscript_revision(${JSON.stringify(request)})`,
    }, callId: ToolCallId('creation-manuscript'), signal: new AbortController().signal })
    expect(result.isError).toBe(false)
    expect(JSON.stringify(result.content)).toContain('candidate.md')
  } finally { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) }
})

it.each(['dsh_im_return_file', 'muse_media_data', 'muse_media_download', 'muse_media_task', 'muse_media_import',
  'drama_character_reference_project', 'drama_character_reference_view', 'drama_character_references'])(
  'permits the scoped %s binding through the real creation PTC policy', async (name) => {
    const f = await fixture()
    try {
      expect(CreationPolicy.CREATION_TOOL_NAMES).toContain(name)
      expect(f.ctx.tools.schemas(f.agent).some(entry => entry.name === name)).toBe(false)
      let deliveries = 0
      f.agent.ctx.tools.register(tool(name, () => {
        deliveries++
        return Promise.resolve('queued')
      }))
      f.agent.ctx.tools.register(tool('unreviewed_im_upload'))
      f.runtime.behavior = async (spec) => {
        const bindings = spec.bindings?.find(namespace => namespace.global === 'tools')?.functions
        expect(bindings?.unreviewed_im_upload).toBeUndefined()
        const approved = bindings?.[name]
        if (approved === undefined) throw new Error('Missing approved tool SDK binding')
        return { logs: [], value: await approved({}) }
      }
      const result = await executeModelToolFixture(f.ctx, { agent: f.agent, name: 'run_code', arguments: {
        description: 'Use an approved scoped tool', code: `return await tools[${JSON.stringify(name)}]({})`,
      }, callId: ToolCallId('creation-im-file'), signal: new AbortController().signal })
      expect(result.isError).toBe(false)
      expect(deliveries).toBe(1)
      expect(JSON.stringify(result.content)).toContain('queued')
    } finally { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) }
  })

it('creation forwards exact per-Agent market releases and retains user-directory and disposal rules', async () => {
  const f = await fixture()
  try {
    const originalPath = join(f.root, 'user-skills', 'market-review', 'SKILL.md')
    await mkdir(join(originalPath, '..'), { recursive: true })
    await writeFile(originalPath, '---\nname: market-review\ndescription: Mutable original review.\n---\nOriginal mutable body.\n')
    expect((await f.ctx.skills.get('market-review', { cwd: f.root }))?.source).toBe('custom')
    const limits = { archiveBytes: 1024 * 1024, expandedBytes: 2 * 1024 * 1024, fileCount: 64, recordBytes: 1024 * 1024 }
    await f.ctx.plugin(MarketPointQuery).await()
    await f.ctx.plugin(MuseMarket, { root: join(f.root, 'market'), ...limits }).await()
    const activation = f.ctx.plugin(MuseMarketActivation); await activation.await()
    const manifest = { name: 'market-review-release', title: 'Market review', description: 'Review test scenes.',
      version: '1.0.0', license: 'MIT', category: 'writing', examples: [], requirements: [],
      formatVersion: 1 as const, kind: 'skill' as const,
      skills: [{ name: 'market-review', path: 'skills/market-review/SKILL.md' }] }
    const pack = (version: string) => Buffer.from(createMarketPackage({ ...manifest, version }, {
      'skills/market-review/SKILL.md': Buffer.from(`---\nname: market-review\ndescription: Review test scenes.\n---\nBody version ${version}.\n`),
    }, limits)).toString('base64')
    const first = await f.ctx.museMarket.importPackage(pack('1.0.0'))
    const second = await f.ctx.museMarket.importPackage(pack('2.0.0'))
    await f.ctx.museMarketActivation.setDefault({ skillName: 'market-review', expected: null, target: first.release.id })
    const create = (name: string) => f.ctx.agents.create({ sessionId: SessionId(name),
      agentOptions: { provider: 'fixture', model: 'fixture' }, meta: { cwd: f.root, agentPreset: 'creation' },
      setup: async (agentCtx) => { await f.ctx.agentPresets.mount(agentCtx, 'creation') } })
    const old = await create('creation-market-v1')
    const selected = await f.ctx.museMarketActivation.binding({ sessionId: old.agent.id })
    old.agent.session.append('muse-market/bound', { releases: selected.releases })
    await f.ctx.museMarketActivation.setDefault({ skillName: 'market-review', expected: first.release.id, target: second.release.id })
    const fresh = await create('creation-market-v2')
    const oldSkills = f.ctx.agentPresets.serviceFor(old.agent, 'skills')
    const newSkills = f.ctx.agentPresets.serviceFor(fresh.agent, 'skills')
    if (oldSkills === undefined || newSkills === undefined) throw new Error('Missing actual creation registry')
    expect((await oldSkills.get('market-review', { cwd: f.root, scope: old.agent }))?.content).toContain('Body version 1.0.0.')
    expect((await newSkills.get('market-review', { cwd: f.root, scope: fresh.agent }))?.content).toContain('Body version 2.0.0.')
    await writeFile(originalPath, '---\nname: market-review\ndescription: Mutable original review.\n---\nChanged mutable original.\n')
    expect((await f.ctx.skills.get('market-review', { cwd: f.root }))?.content).toContain('Changed mutable original.')
    expect((await oldSkills.get('market-review', { cwd: f.root, scope: old.agent }))?.content).toContain('Body version 1.0.0.')
    expect((await oldSkills.get('user-creative', { cwd: f.root, scope: old.agent }))?.content).toContain('user-creative instructions')
    expect(await oldSkills.get('hidden-authoring', { cwd: f.root, scope: old.agent })).toBeUndefined()
    await rename(join(f.root, 'market', 'packages', first.release.id), join(f.root, 'missing-market-cache'))
    expect((await oldSkills.list({ cwd: f.root, scope: old.agent })).some(skill => skill.name === 'market-review')).toBe(true)
    await expect(oldSkills.get('market-review', { cwd: f.root, scope: old.agent })).rejects.toMatchObject({ code: 'ENOENT' })
    await activation.dispose()
    expect((await oldSkills.get('market-review', { cwd: f.root, scope: old.agent }))?.content).toContain('Changed mutable original.')
    expect((await oldSkills.get('user-creative', { cwd: f.root, scope: old.agent }))?.content).toContain('user-creative instructions')
  } finally { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) }
})
