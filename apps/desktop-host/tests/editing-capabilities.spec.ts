import { readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { createScope } from '@deepseek-ai/dsh-scope'
import * as Persona from '@deepseek-ai/dsh-persona'
import Tools from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as EditingPolicy from '../src/editing-policy.ts'

interface PresetRow {
  readonly id: string
  readonly name: string
  readonly config?: unknown
  readonly disabled?: unknown
  readonly group?: boolean
  readonly isolate?: unknown
}

function rows(id: string): readonly PresetRow[] {
  return parseYaml(readFileSync(new URL(`../presets/${id}/agent.cordis.yml`, import.meta.url), 'utf8'), {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ __jsExpr: value }) }],
  }) as PresetRow[]
}

it('combines editing delivery guidance with the short-drama production tools', () => {
  const combined = rows('short-drama')
  expect(combined.find(row => row.id === 'tool-skill')?.config).toEqual({ scopedCatalogOwner: true })
  for (const id of ['editing-policy', 'tool-drama-assets', 'tool-bgm-compose', 'tool-episode-render',
    'tool-fs', 'tool-skill', 'tool-audio-transcribe', 'tool-video-inspect', 'present']) {
    expect(combined.some(row => row.id === id), id).toBe(true)
  }
})

it('describes the local Muse UI without claiming the user is chatting through it', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin({ apply: EditingPolicy.registerEditingRuntimeSections, inject: ['systemPrompt'] })
    const prompt = renderPrompt(await ctx.systemPrompt.assemble())
    expect(prompt).toContain(`Muse 界面服务在你所在的这台机器上，地址为 http://127.0.0.1:${ctx.webServer.port}。`)
    expect(prompt).not.toContain('用户通过 Muse 界面和你对话')
  } finally {
    await ctx.fiber.dispose()
  }
})

it('keeps general guidance and runtime facts without restricting inherited or later tools', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt, { personaPrefix: 'Global instructions.' })
    await ctx.plugin(Tools)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    let model = 'deepseek-flash'
    ctx.systemPrompt.variable('model', () => model)
    ctx.systemPrompt.variable('cwd', () => '/editing-workspace')
    ctx.systemPrompt.section({ name: 'tool:guidance', order: 100, text: 'Load skills first.' })
    ctx.systemPrompt.context({ name: 'runtime:guidance', order: 1, text: 'Runtime instructions.' })
    const key = { preset: 'editing' }
    const scope = createScope(ctx, key)
    const config = rows('short-drama').find(row => row.id === 'persona')?.config as Persona.Config
    await scope.ctx.plugin(Persona, Persona.Config(config))
    scope.ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
      assembly.sections.push({ name: 'late:guidance', text: 'Late instructions.' })
      return next()
    })
    ctx.tools.register(defineContentToolFixture({ name: 'read', description: 'Read a file', parameters: {}, execute: async () => [] }))
    const inheritedNames = ['subagent', 'send_message', 'workflow', 'screenplay_project']
    for (const name of inheritedNames) {
      ctx.tools.register(defineContentToolFixture({ name, description: name, parameters: {}, execute: async () => [] }))
      ctx.systemPrompt.section({ name: `tool:${name}`, order: 100, text: `Inherited ${name}` })
    }
    ctx.systemPrompt.section({ name: 'team:policy', order: 100, text: 'Team rules.' })
    ctx.systemPrompt.context({ name: 'subagent:policy', order: 100, text: 'Subagent rules.' })
    const policy = await scope.ctx.plugin(EditingPolicy)
    await scope.ctx.plugin(Object.assign((inner: Context) => {
      inner.tools.register(defineContentToolFixture({ name: 'subagent', description: 'Late local tool', parameters: {}, execute: async () => [] }))
    }, { inject: ['tools'] }))
    ctx.tools.register(defineContentToolFixture({ name: 'subagent_fork', description: 'Late inherited tool', parameters: {}, execute: async () => [] }))
    const first = await ctx.systemPrompt.assemble({ scope: key })
    const prompt = renderPrompt(first)
    expect(prompt).toContain(config.prefix)
    expect(prompt).toContain('你是 muse-med 短剧编导 Agent。')
    expect(config.prefix).not.toContain('deepseek-flash')
    expect(prompt).toMatch(/整部或多集剧本的转写、改编或洗稿时，在收到请求的这一轮调用 create_goal/u)
    expect(prompt).toContain('不因提示词长、镜头多、固定秒数或已有空卡数量机械拆包')
    expect(prompt).toContain('先决定内容、时长和包数，再填写已有视频卡')
    expect(prompt).toContain('多余空卡不用，卡不足才新增，不为少建卡强行合包')
    expect(prompt).toContain('后续镜头再次提及同一资产时继续内联引用')
    expect(prompt).toContain('不能只在包首集中列一排素材代替正文引用')
    expect(prompt).toContain('不为补齐引用而新增、补生成资产或站位图')
    expect(prompt).toContain('站位图展示各主体唯一位置、相对距离、遮挡、视线和固定环境锚点')
    expect(prompt).toContain('视频包固定自检清单')
    expect(prompt).toContain('最终回复提供可核对证据')
    expect(prompt).toContain('引用与选材绑定一致，不编造key')
    expect(prompt).toContain('不是视频包时长上限，也不限制每包镜头数量')
    expect(prompt).toContain('不省略原台词、必要表演或参考素材')
    expect(prompt).toContain('Load skills first.')
    expect(prompt).toContain('Late instructions.')
    expect(prompt).toContain('FS_STALE_VERSION')
    expect(prompt).toContain('文件交付默认使用 Word（.docx）')
    expect(prompt).toContain('用户明确指定其他格式时按其要求')
    expect(prompt).toContain('screenplay_export_docx')
    expect(prompt).toContain('不重新转写视频或重写剧本')
    expect(prompt).toContain('忠实转写按原声和实际事件记录')
    expect(prompt).toContain('后续围绕改编方向调整非关键桥段')
    expect(prompt).toContain('100%—110%为提示目标')
    expect(prompt).toContain('不拿纯ASR对白量冒充含动作正文的原稿字数')
    expect(prompt).toContain(`Muse 界面服务在你所在的这台机器上，地址为 http://127.0.0.1:${ctx.webServer.port}。`)
    expect(prompt).toContain('你没有隐式读取到 DOM、路由或截图')
    expect(prompt).toContain('不启动替代服务器')
    expect(prompt).toContain('短剧工作间是当前工作目录中的 short-drama/。')
    expect(prompt).toContain('Inherited screenplay_project')
    expect(prompt).toContain('Team rules.')
    expect(first.contexts.map(context => context.text)).toEqual(['Runtime instructions.', 'Subagent rules.'])
    expect(first.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['read', ...inheritedNames, 'subagent_fork']))
    for (const name of inheritedNames) expect(ctx.tools.get(name, key)).toBeDefined()
    expect(ctx.tools.get('subagent', key)?.description).toBe('Late local tool')
    expect(ctx.tools.get('subagent_fork', key)?.description).toBe('Late inherited tool')
    expect(ctx.tools.get('subagent')).toBeDefined()
    model = 'glm-5.3-flashx'
    expect(renderPrompt(await ctx.systemPrompt.assemble({ scope: key })))
      .toContain('你是 muse-med 短剧编导 Agent。')
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain('Global instructions.')
    expect(renderPrompt(await ctx.systemPrompt.assemble())).not.toContain('Muse 界面服务在')
    expect(renderPrompt(await ctx.systemPrompt.assemble())).not.toContain('文件交付默认使用 Word')
    await policy.dispose()
    expect(ctx.tools.get('subagent', key)?.description).toBe('Late local tool')
    expect(renderPrompt(await ctx.systemPrompt.assemble({ scope: key }))).toContain('Inherited screenplay_project')
    expect(renderPrompt(await ctx.systemPrompt.assemble({ scope: key }))).not.toContain('FS_STALE_VERSION')
  } finally {
    await ctx.fiber.dispose()
  }
})
