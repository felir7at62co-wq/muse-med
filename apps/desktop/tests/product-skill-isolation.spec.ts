import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include, { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Group from '@deepseek-ai/cordis-plugin-group'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import AgentRegistry, { agentEvents, assembleContextFor, type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import Skills from '@deepseek-ai/dsh-skill'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import * as yaml from 'js-yaml'
import { expect, it, vi } from 'vitest'
import NativePreset from '../../desktop-host/src/native-preset.ts'
import * as CreationSkills from '../../desktop-host/src/creation-skills.ts'
import { prepareDesktopSmokeSkills } from '../scripts/smoke-runtime.ts'
import { desktopSkillDirectories } from '../../desktop-host/src/bundled-skills.ts'
import { installUnattendedDeliveryStandards } from '../../desktop-host/src/unattended-delivery-standards.ts'

const preset = fileURLToPath(new URL('../../desktop-host/presets/short-drama/agent.cordis.yml', import.meta.url))
const patch = fileURLToPath(new URL('../../desktop-host/config/desktop.cordis.patch.yml', import.meta.url))
const deliveryStandards = 'tweet-drama-delivery-standards'

function proposeStep(ctx: Context, agent: Agent, messages: UserMessage[]) {
  return agentEvents(ctx, agent).waterfall('agent/pre-step', {
    modelSelection: { provider: 'mock', model: 'mock' }, messages, turn: 1, step: 1, signal: new AbortController().signal,
  }, async () => ({ kind: 'enter' as const, messages }))
}

it.each(['literal', 'item-expression', 'array-expression', 'config-expression', 'context-expression', 'context-config-expression'])('an actual Agent retains %s custom roots without shared environment roots shadowing them', async (mode) => {
  const root = await mkdtemp(join(tmpdir(), 'muse-skill-isolation-'))
  const ctx = new Context()
  try {
    const bundled = join(root, 'bundled')
    const legacy = join(root, 'legacy')
    const inherited = join(root, 'inherited-bundle')
    const home = join(root, 'muse')
    const layout = prepareDesktopSmokeSkills(home)
    const workspace = layout.cwd
    const user = join(home, 'skills')
    const product = join(root, 'product')
    const custom = join(root, 'custom')
    ctx.provide('dirs', [custom])
    await mkdir(product, { recursive: true })
    const standardFile = join(bundled, deliveryStandards, 'SKILL.md')
    await mkdir(join(bundled, deliveryStandards), { recursive: true })
    await copyFile(new URL('../../../packages/drama/skills/skills/tweet-drama-delivery-standards/SKILL.md', import.meta.url), standardFile)
    for (const [directory, name] of [[user, 'user-creative'], [custom, 'custom-creative'],
      [join(workspace, '.muse/skills'), 'project-muse'], [join(workspace, '.dsh/skills'), 'project-dsh'],
      [join(workspace, '.agents/skills'), 'project-agents']] as const) {
      await mkdir(join(directory, name), { recursive: true })
      await writeFile(join(directory, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Persistent creative skill\n---\n${name} body\n`)
    }
    for (const [directory, label] of [[bundled, 'product'], [join(legacy, 'skills'), 'legacy'], [inherited, 'inherited']] as const) {
      await mkdir(join(directory, 'shared-skill'), { recursive: true })
      await writeFile(join(directory, 'shared-skill', 'SKILL.md'), `---\nname: shared-skill\ndescription: ${label}\n---\n${label} body\n`)
      if (label !== 'product') {
        await mkdir(join(directory, `${label}-only`), { recursive: true })
        await writeFile(join(directory, `${label}-only`, 'SKILL.md'), `---\nname: ${label}-only\ndescription: old\n---\nold body\n`)
      }
    }
    vi.stubEnv('DSH_AGENTS_HOME', legacy)
    vi.stubEnv('DSH_HOME', legacy)
    vi.stubEnv('DSH_BUNDLED_SKILL_DIR', inherited)
    const hostProvider = loadOverlayPatches('muse-med', patch).find(row => row.id === 'skill-filesystem')
    expect(hostProvider).toMatchObject({ disabled: false, config: { includeDefaultRoots: false, includeProjectRoots: true } })
    const profileConfig = mode === 'config-expression' ? { __jsExpr: JSON.stringify({ customSkillDirs: [custom] }) }
      : mode === 'context-config-expression' ? { __jsExpr: '({ customSkillDirs: dirs })' }
        : { customSkillDirs: mode === 'context-expression' ? { __jsExpr: 'dirs' }
          : mode === 'array-expression' ? { __jsExpr: JSON.stringify([custom]) }
            : mode === 'item-expression' ? [{ __jsExpr: JSON.stringify(custom) }] : [custom] }
    const profileRows = [{ insert: [{ id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem', config: profileConfig }] }]
    const configuredSkillProvider = composeEntries([profileRows]).find(row => row.id === 'skill-filesystem')
    const protectedRows = composeEntries([profileRows, hostProvider === undefined ? [] : [hostProvider]])
    const hostConfig: unknown = protectedRows.find(row => row.id === 'skill-filesystem')?.config
    expect(hostConfig).not.toHaveProperty('customSkillDirs')
    if (hostConfig === null || typeof hostConfig !== 'object' || Array.isArray(hostConfig)) {
      throw new Error('The product filesystem skill provider must declare an object config')
    }
    const rows = yaml.load(await readFile(preset, 'utf8'), { schema: entryListSchema }) as Array<{ name: string }>
    // This fixture mounts the actual product's entire skill contribution, not its shell/model/media rows.
    const skillRows = rows.filter(row => ['@deepseek-ai/dsh-skill-filesystem', '@deepseek-ai/dsh-tool-skill'].includes(row.name))
    expect(skillRows.map(row => row.name)).toEqual(['@deepseek-ai/dsh-tool-skill'])
    const presetRoot = join(root, 'presets')
    await mkdir(join(presetRoot, 'product-skills'), { recursive: true })
    await writeFile(join(presetRoot, 'product-skills', 'agent.cordis.yml'), yaml.dump(skillRows))
    const creationRows = yaml.load(await readFile(new URL('../../desktop-host/presets/creation/agent.cordis.yml', import.meta.url), 'utf8'),
      { schema: entryListSchema }) as Array<{ id: string }>
    const creationSkillRows = creationRows.filter(row => row.id === 'creation-skills')
    expect(creationSkillRows).toHaveLength(1)
    await mkdir(join(presetRoot, 'creation-skills'), { recursive: true })
    await writeFile(join(presetRoot, 'creation-skills', 'agent.cordis.yml'), yaml.dump(creationSkillRows))
    await symlink(fileURLToPath(new URL('../../../packages/bundle/base/node_modules', import.meta.url)),
      join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
    const config = join(root, 'cordis.yml')
    await writeFile(config, yaml.dump([
      ...['llm', 'sessions', 'projections', 'prompt', 'tools', 'executor', 'fs', 'working-directory', 'agents', 'loop', 'skills'].map(id => ({
        id, name: `test:${id}`, ...(id === 'loop' ? { config: { agents: [] } } : id === 'working-directory' ? { config: { defaultDirectory: workspace } } : {}),
      })),
      { ...hostProvider, name: '@deepseek-ai/dsh-skill-filesystem', config: { ...hostConfig, bundledSkillDir: bundled, watch: false,
        customSkillDirs: desktopSkillDirectories(product, user, configuredSkillProvider?.config) } },
      { id: 'presets', name: 'test:presets', config: { default: 'product-skills' } },
      { id: 'preset-product-skills', name: 'test:native', config: { id: 'product-skills', directory: join(presetRoot, 'product-skills') } },
      { id: 'preset-creation-skills', name: 'test:native', config: { id: 'creation-skills', directory: join(presetRoot, 'creation-skills') } },
    ]))
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.builtins.group = Group
    const modules = new Map<string, unknown>([
      ['test:llm', Llm], ['test:sessions', Sessions], ['test:projections', SessionProjections],
      ['test:prompt', SystemPrompt], ['test:tools', Tools], ['test:agents', AgentRegistry],
      ['test:loop', AgentLoop], ['test:skills', Skills], ['test:presets', AgentPresets],
      ['test:native', NativePreset], ['test:executor', NativeExecutor], ['test:fs', LocalFs], ['test:working-directory', WorkingDirectory],
      ['@deepseek-ai/dsh-skill', Skills],
      ['@deepseek-ai/dsh-desktop-host/creation-skills', CreationSkills],
      ['@deepseek-ai/dsh-skill-filesystem', SkillFilesystem], ['@deepseek-ai/dsh-tool-skill', ToolSkill],
    ])
    ctx.loader.internal = { version: 'v2', loadCache: new Map(),
      register() { throw new Error('Unexpected loader hooks') },
      getOrCreateModuleJob() { throw new Error('Unexpected loader job') },
      resolveSync() { throw new Error('Unexpected loader resolution') },
      load() { throw new Error('Unexpected loader load') }, async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`Unexpected module ${specifier}`)
        return modules.get(specifier)
      } }
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    let activeUnattended: Agent | undefined
    let reservedStep: { agent: Agent; input: UserMessage } | undefined
    ctx.provide('sessionCoordinator', {
      isUnattendedProduction: (agent: Agent) => agent === activeUnattended,
      isUnattendedProductionStep: (agent: Agent, messages: readonly UserMessage[]) => reservedStep?.agent === agent
        && messages.includes(reservedStep.input),
    } as never)
    installUnattendedDeliveryStandards(ctx)
    const expectedNames = ['custom-creative', 'project-agents', 'project-dsh', 'project-muse', 'shared-skill', 'user-creative',
      deliveryStandards, ...layout.selected.map(skill => skill.name)].sort()
    for (const id of ['product-skills', 'creation-skills']) {
      const handle = await ctx.agents.create({ sessionId: SessionId('product-skill-scope-' + id), meta: { cwd: workspace, agentPreset: id },
        setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx, id) } })
      try {
        const registry = id === 'creation-skills' ? ctx.agentPresets.serviceFor(handle.agent, 'skills') : ctx.skills
        if (registry === undefined) throw new Error('The actual creation skill registry is missing')
        const options = { scope: scopeOf(handle.agent.ctx), cwd: workspace }
        expect((await registry.list(options)).map(skill => skill.name)).toEqual(id === 'creation-skills'
          ? expectedNames.filter(name => name !== 'shared-skill') : expectedNames)
        const standards = await registry.get(deliveryStandards, options)
        expect(standards).toMatchObject({ source: 'bundled', invocation: { userInvocable: true, modelInvocable: false } })
        const currentPrompt = () => ctx.systemPrompt.assemble(assembleContextFor(handle.agent))
        expect((await currentPrompt()).sections.some(section => section.name === deliveryStandards)).toBe(false)
        const human = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
        const injected = async (messages: UserMessage[]) => {
          const decision = await proposeStep(ctx, handle.agent, messages)
          return decision.kind === 'enter' ? decision.messages.filter(message =>
            message.source.kind === 'skill-invocation' && message.source.name === deliveryStandards) : []
        }
        for (const text of ['做第44集，用项目原字体', '检查字幕和交付第44集', '我想问问“按无人自动化交付标准检查第44集”是什么意思']) {
          expect(await injected([human(text)])).toHaveLength(0)
        }
        const ordinaryOptIn = await injected([human('请按无人自动化交付标准检查第44集，沿用我的项目字体')])
        const manualOptIn = await injected([human('/' + deliveryStandards + ' 检查第44集')])
        expect(ordinaryOptIn).toHaveLength(1)
        expect(manualOptIn).toHaveLength(1)
        expect(ordinaryOptIn[0]?.content).toEqual(manualOptIn[0]?.content)
        expect(await injected([human('按无人自动化交付标准验收第44集'), human('先暂停')])).toHaveLength(0)
        const firstRequest = human('无人值守制作第44集')
        expect(await injected([firstRequest])).toHaveLength(0)
        reservedStep = { agent: handle.agent, input: firstRequest }
        expect(await injected([firstRequest])).toHaveLength(1)
        reservedStep = undefined
        activeUnattended = handle.agent
        const active = (await currentPrompt()).sections.find(section => section.name === deliveryStandards)
        expect(active?.text).toContain(standards?.content)
        activeUnattended = undefined
        expect((await currentPrompt()).sections.some(section => section.name === deliveryStandards)).toBe(false)
        if (id === 'creation-skills') expect(await registry.get('shared-skill', options)).toBeUndefined()
        else {
          const loaded = await registry.get('shared-skill', options)
          expect(loaded?.source).toBe('bundled')
          expect(loaded?.content).toContain('product body')
        }
        for (const skill of layout.selected) {
          const loaded = await registry.get(skill.name, options)
          expect(loaded?.source).toBe(skill.source)
          expect(loaded?.content).toContain('# ' + skill.name)
          expect(await realpath(loaded!.path!)).toBe(await realpath(skill.path))
        }
        expect(await registry.get('desktop-shared-only', options)).toBeUndefined()
        // Using the product home as cwd activates its shared-looking folders as project roots.
        const wrongCwd = { ...options, cwd: home }
        expect((await registry.list(wrongCwd)).some(skill => skill.name === 'desktop-shared-only')).toBe(true)
        expect(await realpath((await registry.get('desktop-user-skill', wrongCwd))!.path!))
          .not.toBe(await realpath(layout.selected[0]!.path))
        const remove = ctx.skills.register({ name: 'unreviewed-authoring', description: 'Runtime-only authoring',
          source: 'runtime', content: 'Runtime authoring instructions' })
        try {
          const runtimeSkill = await registry.get('unreviewed-authoring', options)
          if (id === 'creation-skills') expect(runtimeSkill).toBeUndefined()
          else expect(runtimeSkill).toMatchObject({ source: 'runtime', content: 'Runtime authoring instructions' })
        } finally { remove() }
      } finally { await handle.dispose() }
    }
    const preserved = await readFile(join(custom, 'custom-creative', 'SKILL.md'), 'utf8')
    await ctx.fiber.dispose()
    const restarted = new Context()
    try {
      await restarted.plugin(Skills)
      await restarted.plugin(SkillFilesystem, { ...hostConfig, bundledSkillDir: bundled, watch: false,
        customSkillDirs: [product, user, custom] })
      expect((await restarted.skills.list({ cwd: workspace })).map(skill => skill.name)).toEqual(expectedNames)
      expect(await readFile(join(custom, 'custom-creative', 'SKILL.md'), 'utf8')).toBe(preserved)
    } finally { await restarted.fiber.dispose() }

  } finally {
    vi.unstubAllEnvs()
    try {
      await ctx.fiber.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})
