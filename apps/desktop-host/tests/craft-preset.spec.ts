/** The lean short-drama preset carries shared craft rules and uses the official Jubian entry. */
import { readFile } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import { expect, it } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as Persona from '@deepseek-ai/dsh-persona'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import Skills from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { configurationFixture } from '../../../packages/settings/settings/tests/configuration-fixture.ts'
import * as Craft from '../src/craft.ts'
import { defaultPresetLayer } from '../src/default-preset.ts'
import { EDITING_ADAPTATION, EDITING_DELIVERY, EDITING_FORMAT } from '../src/editing-policy.ts'
import { SHORT_DRAMA_GUIDANCE } from '../src/short-drama-guidance.ts'

interface Row { id: string; name?: string; config?: Persona.Config & ToolSkill.Config }

async function rows(preset: string): Promise<Row[]> {
  const raw = await readFile(new URL(`../presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8')
  return parseYaml(raw, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ __jsExpr: value }) }] }) as Row[]
}

function prefix(list: Row[]): string {
  const text = list.find(row => row.id === 'persona')?.config?.prefix
  if (typeof text !== 'string') throw new Error('The preset persona is missing')
  return text
}

const compact = (text: string): string => text.replace(/\s+/gu, '')
const sentences = (text: string): string[] => text.split(/(?<=。)/u).map(compact).filter(sentence => sentence.length > 1)

/** Sentences of the resident prompt that the lean preset replaces or drops on purpose. */
const REPLACED = [
  // The lean persona opens with its own identity line.
  '你是muse-med短剧编导Agent。',
  // The lean persona replies in DS Bot's short chat style; the grouped status list is kept for the end of multi-step work.
  '直接面向用户时，先简短说明结论，再按事项分组，区分已完成、进行中和待决定。',
  '突出实际产物与下一步，避免重复堆砌。',
  // The lean persona combines execution, readback, and blocked-work reporting with the file prerequisite.
  compact('用户要求生成或修改内容时，在授权范围内实际操作并按范围继续；不要把计划或“开始做”当作完成，也不要承诺轮次结束后会自行继续。'),
  compact('汇报已保存或已修改的内容应以实际工具结果或回读为依据；确有阻塞时列明已完成项和未完成项。'),
  // The current persona keeps the scope, reuse of goals and progress cadence without prescribing tool order.
  compact('需要跨轮跟进时沿用已有目标，或按任务需要使用 create_goal；目标管理不作为开写或局部编辑的前提，通知唤醒不重复建目标，也不自行增加集数。'),
  compact('汇报多久一次看对方的要求，对方说了偏好就记住照做；没说时，完成或卡住时汇报，超过半小时的长任务每个阶段说一句进度；出错、要用户定、要花钱时马上说。'),
  // The maintained download skill resolves a supplied title itself instead of requiring a separate search first.
  compact('用户要下载整部短剧（给出剧名、红果链接或抖音上看到的短剧）时，先按剧名取得红果 seriesId：用 tool_search 查找 hongguo_search 后检索，或采用用户给出的红果编号；再用 hongguo_download 下载全集或指定集。'),
  // The directory owns method selection and the agent can change methods mid-task.
  compact('只给已有成稿绑定素材时加载 muse-bind-existing-assets。'),
  compact('当前任务结束或取消时用 end_task_skill 结束该阶段；同一任务继续时沿用已选技能。'),
  // The lean persona states the preview and paid-submission rules in its own words.
  '用户只要预览时展示内容后停止。',
  '提交前核对项目与范围，按工具返回的报价确认，提交结果未知时先查原任务。',
  // The lean skills route premise rewrites separately and confine refinement edits to the candidate.
  compact('精修对白先加载 muse-dialogue-polish，检查剧情漏洞、衔接或重复先加载 muse-script-doctor，重新分集先加载 muse-episode-design，换梗、二创先读 screenplay-format 写作品质，再动稿。'),
  // Single-episode instructions now live only in the refinement skill, checked separately below.
  compact('单集精修：用户贴来一集，或说“精修第N集”“单集精修”时，以贴来的这集为当前稿（没贴就以最新保存稿为准），只改这一集，改好直接在对话里给出这一集全文；不写回总稿、不导出Word、不做全剧结构或连贯性审校。'),
  compact('用户说写回正文、同步进总稿或要Word时再补做。'),
  compact('这一集照常按质量标准逐句精修，并查这一集内部的前后照应。'),
  compact('正文只在一处给出，后面的改动说明不超过5行。'),
  compact('改已保存的稿件时，在当前保存的正文上逐处修改并回读，不凭记忆整集重写，也不用脚本对全部分集做不看上下文的批量替换。'),
  // Only the section heading is dropped; the sentence after it opens muse-video-production.
  '##短剧制作：镜头、人物与节奏以下规则用于将剧本制作为视频，不把视频转写或小说改剧本的来源正文强行改成分镜。',
  // muse-episode-delivery restates the render and subtitle rules for the episode_subtitles → jianying_draft flow;
  // drama_render takes the SRT episode_subtitles writes, so the older subtitles → prepare → render wording is not kept.
  compact('短剧需要直出成片时，本地合成采用已确认的媒体和实际时间线，按当前工具 schema 优先使用 drama_render 的 subtitles → prepare → render，而不是沿用历史会话的手写 ASS、FFmpeg 命令或旧脚本；已有同源校订 SRT 可直接复用，不为格式重复转写或覆盖原稿；同一时间线和 prepare 返回的实际字幕候选供成片及可编辑草稿复用，存在源画面字幕覆盖计划时使用对应 resolved SRT 与报告。'),
  compact('Muse 短剧产品对竖版新输出统一正文字幕视觉，旧项目和时间线字幕样式不覆盖该配置；横版及方形沿用现有布局规则。'),
  compact('剪映草稿保留可编辑性，用户可在剪映调整。'),
  compact('查看 render_preview 和实际画面核对字体、大小、位置、单行、标点及片尾，不能把旧命令或 SRT 文本当作继承样式的证据。'),
  compact('长句根据同源词级时间与字形宽度处理，无可靠切点不猜时间。'),
  compact('只需草稿时不额外编码整集；工具确有能力缺口时说明并核验替代产物。'),
  // 2026-11-25 owner standard: wrong clothing and wrong prop style are noted, not failed or redone (muse-visual-review rewrites these two).
  '对照正式资产逐镜检查脸型、发型、服装和年龄特征；服装相似或资产ID正确都不足以确认角色一致。',
  '与正式参考的脸型、发型、衣装、材质或渲染存在影响身份或画风的可见差异时，相关项记失败；证据不足以判断时记待确认。',
]

it('carries every sentence of the resident short-drama prompt into the lean persona or one of its skills', async () => {
  const lean = await rows('short-drama-v2')
  const carried = compact(prefix(lean) + Craft.readCraftSkills().map(skill => skill.content).join('\n'))
  const resident = [prefix(await rows('short-drama')), SHORT_DRAMA_GUIDANCE, EDITING_FORMAT, EDITING_ADAPTATION, EDITING_DELIVERY]
  const missing = resident.flatMap(sentences).filter(sentence => !carried.includes(sentence))
  expect(missing).toEqual(REPLACED)
  expect(carried).toContain(compact('以下规则用于将剧本制作为视频，不把视频转写或小说改剧本的来源正文强行改成分镜。'))
})

it('keeps the whole-drama order and payment safeguards in both presets', async () => {
  const full = compact(prefix(await rows('short-drama')))
  const skill = (name: string): string => {
    const found = Craft.readCraftSkills().find(entry => entry.name === name)
    if (found === undefined) throw new Error(`The craft skill ${name} is missing`)
    return found.content
  }
  const order = skill('muse-multi-episode-split').split('## 整部剧的制作顺序')[1]
  expect(order).toBeDefined()
  expect(sentences(order ?? '').filter(sentence => !full.includes(sentence))).toEqual([])
  for (const text of [full, compact(skill('muse-video-production'))]) {
    expect(text).toContain('单次或累计达到审批额度时仍须通过工具的原生审批')
    expect(text).toContain('本人未确认、拒绝或取消时不提交，受理未知时只查原任务。')
  }
})

// 2026-11-26: a cloud Bot told to read a file in the owner's Mac folder searched only its own disk, never tried ssh,
// built three Feishu groups on a guessed rule and then said the Mac was out of reach.
it('leaves the machine to the probed context and keeps the look-first and try-first habits in the lean persona', async () => {
  const lean = await rows('short-drama-v2')
  const persona = compact(prefix(lean))
  expect(persona.startsWith(compact('你是 Muse 里的短剧创作与制作 Agent。# 工作方式'))).toBe(true)
  expect(persona).not.toContain('用户的电脑上工作')
  expect(persona).toContain(compact('先看用户指的地方。'))
  expect(persona).toContain(compact('用户要求先读的文件仍未读到时，暂停依赖该文件的操作'))
  const machine = lean.find(row => row.id === 'muse-machine-context')
  expect(machine?.name).toBe('@deepseek-ai/dsh-desktop-host/machine-context')
  // The deployment words the note and opts into SSH aliases and volume names; the preset only names the commands worth reporting.
  expect(machine?.config).toEqual({
    note: { __jsExpr: "process.env.MUSE_MACHINE_NOTE || ''" },
    sshHosts: { __jsExpr: "process.env.MUSE_MACHINE_SSH_HOSTS === '1'" },
    volumes: { __jsExpr: "process.env.MUSE_MACHINE_VOLUMES === '1'" },
    tools: ['ssh', 'scp', 'rsync', 'git', 'python3', 'node', 'ffmpeg', 'lark-cli'],
  })
})

it('mounts the craft skills instead of the resident guidance rows and keeps them restorable', async () => {
  const lean = await rows('short-drama-v2')
  const full = await rows('short-drama')
  expect(lean.map(row => row.id)).not.toContain('short-drama-guidance')
  expect(lean.map(row => row.id)).not.toContain('editing-policy')
  expect(lean.find(row => row.id === 'muse-craft')?.name).toBe('@deepseek-ai/dsh-desktop-host/craft')
  const others = (list: Row[]): string[] => list.map(row => row.id).filter(id => !['short-drama-guidance', 'editing-policy', 'muse-craft', 'muse-machine-context'].includes(id))
  expect(others(lean)).toEqual(others(full))
  const names = Craft.readCraftSkills().map(skill => skill.name)
  expect(names).toEqual(expect.arrayContaining(['muse-script-refine', 'muse-retrope']))
  const skills = lean.find(row => row.id === 'tool-skill')?.config
  expect(skills).toMatchObject({ taskSkills: ['*'], taskSkillLimit: 8 })
  // The general DSH loader can enforce prerequisites in other presets. This preset leaves method choice to the agent.
  expect(skills?.toolSkills).toBeUndefined()
  expect(skills?.taskSkillMaxChars).toBe(24_576)
  expect(prefix(lean)).toContain('导出文件、交到剧本库、锁定定稿分别按用户要求执行')
  expect(prefix(lean)).toContain('不自动改走其他收费通道')
  expect(prefix(lean)).toContain('不重发，按原单核对')
  expect(prefix(lean)).toContain('用 production_check 对照最终文件')
  expect(prefix(lean)).not.toMatch(/一直有效|不超过\s*5\s*行|先加载对应的技能/u)
  expect(Math.max(...Craft.readCraftSkills().map(skill => skill.content.length))).toBeLessThan(skills?.taskSkillMaxChars ?? 0)
  expect(full.find(row => row.id === 'tool-skill')?.config?.toolSkills).toBeUndefined()
  expect(prefix(lean).length).toBeLessThan(prefix(full).length * 0.65)
})

it('refuses a craft skill file whose header does not name its directory', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = await mkdtemp(join(tmpdir(), 'muse-craft-'))
  try {
    await mkdir(join(root, 'muse-a'))
    await writeFile(join(root, 'muse-a', 'SKILL.md'), '---\nname: muse-b\ndescription: x\n---\n\nbody\n')
    expect(() => Craft.readCraftSkills(root)).toThrow('muse-a/SKILL.md')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('gives only agents on the lean preset the craft skills, without the resident production section', async () => {
  const lean = await rows('short-drama-v2')
  const persona = lean.find(row => row.id === 'persona')?.config
  if (persona === undefined) throw new Error('The lean persona is missing')
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'skills', name: 'cordis:skills' },
  ], builtins: { prompt: SystemPrompt, tools: Tools, skills: Skills, persona: Persona, craft: Craft, 'skill-tool': ToolSkill } })
  try {
    await ctx.plugin(Llm); await ctx.plugin(Sessions); await ctx.plugin(SessionProjections)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(LocalFs, { cwd: home })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: home }).await()
    await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] }).await()
    await ctx.plugin(AgentPresets, { default: 'lean' })
    const remove = await ctx.agentPresets.register({ id: 'lean', plugins: [
      { name: 'cordis:persona', config: persona }, { name: 'cordis:craft' }, { name: 'cordis:skill-tool', config: lean.find(row => row.id === 'tool-skill')?.config },
    ] })
    ctx.effect(() => remove)
    await ctx.loader.await()
    const adapter = new MockAdapter([
      toolCallResponse('refine', 'skill', { name: 'muse-script-refine' }),
      toolCallResponse('retrope', 'skill', { name: 'muse-retrope' }),
      textResponse('已加载精修和换梗技能。'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('lean-refine'), { provider: 'mock', model: 'mock' }, { cwd: home })
    await ctx.agentPresets.mount(agent.ctx, 'lean')
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '分别说明第2集精修和换梗要怎么做。先不改稿。' }] }))
    await agent.whenIdle()
    const system = adapter.requests[0]!.messages.filter(message => message.role === 'system')
      .flatMap(message => message.content).filter(part => part.type === 'text').map(part => part.text).join('\n')
    expect(system).toContain('从可见的技能简介中按任务选用方法')
    expect(system).toContain('不用同名方法替换')
    expect(system).not.toContain('站位图仅适用于场景固定')
    expect(system).not.toContain('剧本、大纲等文字稿件的文件交付默认使用 Word')
    const loaded = JSON.stringify(adapter.requests[1]!.messages)
    expect(loaded).toMatch(/单集或片段精修.*不写回总稿，不导出 Word.*这一集全文.*不超过 5 行/su)
    expect(loaded).toContain('去 AI 味的第一动作是删，不是换')
    expect(loaded).toContain('清单里的问题逐条改到')
    expect(loaded).toContain('新增、删除或补写的台词，以及新增的短动作')
    expect(loaded).toContain('在不同路径保存精修稿作 candidate')
    expect(loaded).toContain('改过候选稿就按对应范围重新核对')
    const retrope = JSON.stringify(adapter.requests[2]!.messages)
    expect(retrope).toContain('原文章节和起止位置')
    expect(retrope).toContain('若只选「我要改」、改法还不明确或没有收到答复，保留方案，等用户说明后再写分集')
    const ambient = (await ctx.skills.list({ cwd: home })).map(skill => skill.name)
    expect(ambient).not.toContain('muse-script-refine')
    expect(ambient).not.toContain('muse-retrope')
    const options = { cwd: home, scope: agent }
    const offline = await ctx.skills.get('muse-retrope', options)
    expect(offline).toMatchObject({ source: 'bundled', provider: 'runtime' })
    const removeCompany = ctx.skills.registerProvider(() => ({
      name: 'authorized-methods',
      async list() {
        return [{ name: 'muse-retrope', source: 'company', description: 'Company version', provider: 'authorized-methods',
          invocation: { userInvocable: true, modelInvocable: true }, rank: 550, locator: 'reviewed' }]
      },
      async get(candidate) { return { ...candidate, content: 'Reviewed company instructions' } },
    }))
    try {
      expect((await ctx.skills.list(options)).filter(skill => skill.name === 'muse-retrope')).toMatchObject([{ source: 'company' }])
      expect(await ctx.skills.get('muse-retrope', options)).toMatchObject({ source: 'company', content: 'Reviewed company instructions' })
    } finally { removeCompany() }
    expect(await ctx.skills.get('muse-retrope', options)).toEqual(offline)
  } finally { await ctx.fiber.dispose() }
})

it('lets one launch start new sessions on a selectable trial preset and refuses any other id', () => {
  const config = { default: 'short-drama', selectablePresets: ['short-drama', 'short-drama-v2'], allowUserDefault: false }
  expect(defaultPresetLayer(config, undefined)).toBeUndefined()
  expect(defaultPresetLayer(config, '')).toBeUndefined()
  expect(defaultPresetLayer(config, 'short-drama-v2')).toEqual([{ id: 'agent-preset-registry', config: { ...config, default: 'short-drama-v2' } }])
  expect(() => defaultPresetLayer(config, 'creation')).toThrow('MUSE_DEFAULT_PRESET "creation" is not a selectable preset (short-drama, short-drama-v2)')
  expect(() => defaultPresetLayer(undefined, 'short-drama-v2')).toThrow('is not a selectable preset')
})

// 2026-11-27 real script-editing run: refine left transcription bloat alone, and 换梗 had no skill of its own.
it('gives the lean preset a data-first 换梗 skill and a refine skill that cleans transcribed scripts', () => {
  const skills = new Map(Craft.readCraftSkills().map(skill => [skill.name, skill]))
  const retrope = skills.get('muse-retrope')
  expect(retrope?.description).toMatch(/换梗、二创、融梗、仿写/u)
  expect(retrope?.description).toMatch(/用户说「洗稿」也按换梗处理/u)
  expect(retrope?.content).toMatch(/用 tool_search 找能用的数据工具.*`hongguo_rankings`/su)
  expect(retrope?.content).toMatch(/用 `web_search` 搜「剧名 评论」.*每条带链接和发布日期/su)
  expect(retrope?.content).toMatch(/`drama_spend_query` 按剧名查原剧和同题材剧.*不当成没人看/su)
  expect(retrope?.content).toMatch(/用 ask_user_question 在会话里问一次.*「按这个写」「我要改」/su)
  expect(retrope?.content).toMatch(/台词全部按新人物重写.*不沿用原句换几个词/su)
  // 2026-11-30 owner decisions: a self-made drama runs 800–1000 characters an episode and may re-split the original's episodes;
  // long series are outlined first, signature props are replaced, and the finished draft is measured against its base.
  // 2026-11-30 owner: an adaptation keeps the original's audience; swaps stay within what that audience watches.
  // Owner, later the same day: the new audience must contain the original's and may widen; losing it is not allowed.
  expect(retrope?.content).toMatch(/\*\*受众只扩不丢\*\*：先定原剧是谁在看。新剧的受众必须包含原剧的受众.*可以多抓一类观众.*不能丢掉原受众/su)
  expect(retrope?.content).toMatch(/## 2b\. 定受众，写《受众卡》.*投放消耗的渠道占比.*《受众画像库》.*证据不足/su)
  expect(retrope?.content).toMatch(/换法先保住原剧受众.*城里豪门换成县城首富可以，换成只给年轻人看的校园恋爱或修仙宗门不行.*可以多抓一类观众/su)
  expect(retrope?.content).toMatch(/给新剧写一张《受众卡》.*新剧的受众要包含原剧的受众.*退回第 3 步重换.*原剧那类观众不在新剧受众里了/su)
  expect(retrope?.content).toMatch(/扩了受众的，在《换梗说明》里写清：多抓的是哪一类、靠哪些改动抓、会不会冲淡原受众的看点/u)
  expect(retrope?.content).toMatch(/《换梗说明》：新旧两张受众卡/u)
  expect(retrope?.content).toMatch(/先去剧本库找底子：`muse_console_read` 的 `scripts.list`.*正版优先，转写版其次.*`muse_script_fetch`.*`parent` 照它返回的写/su)
  expect(retrope?.content).toMatch(/时间统一写北京时间，工具给的是世界时.*就加 8 小时/su)
  expect(retrope?.content).toMatch(/超过 10 集时先按看点表写《分集大纲》.*约 10 集一份分给子代理/su)
  // 2026-11-30 first team run: every seam fault fell between batches, so each batch hands back a seam comparison and a saved self-check.
  expect(retrope?.content).toMatch(/每批的第一集接着上一批最后一集的结尾往下写，不把上一集收尾的动作或台词再演一遍.*接缝对照/su)
  expect(retrope?.content).toMatch(/`unchanged_lines` 的命中；它默认只计至少 6 个汉字.*更短的行直接和对应底子比对/u)
  expect(retrope?.content).toMatch(/每批的字数、重合比例和接缝对照存进工作区/u)
  expect(retrope?.content).toMatch(/同一个说话人在同一个镜头里连着说的话写成一行，中途切给别人的反应才插 ▲ 行/u)
  expect(retrope?.content).toMatch(/做自制剧时每集 800–1000 个汉字，集界可以和原集不同/u)
  expect(retrope?.content).toMatch(/标志性设定（认亲信物、胎记、标志道具这类）换成新题材里的东西/u)
  expect(retrope?.content).toMatch(/`episode_check` 把新稿和原文比一遍.*`source_paths` 给原文对应范围.*▲行的重合比例明显高于台词.*写进《换梗说明》/su)
  const refine = skills.get('muse-script-refine')
  expect(refine?.description).toMatch(/换梗、二创用 muse-retrope/u)
  expect(refine?.content).toMatch(/## 转写稿先处理这几样.*只留第一次出场或明显变化时的一句.*泛称.*能从本集或前后集认出是谁就写名字.*衣着、配饰前后集不一致：放过，不问/su)
  expect(refine?.content).toMatch(/用户要求“没有问题的地方保持原样”或明确指定保留项时，按其要求保留原文/u)
  expect(refine?.content).toMatch(/无法判断时保留原标记/u)
})

// Owner decision 2026-11-30 20:04: a lead picks the next A-line drama when the group has free capacity, reasoning from the data
// station's marks without hard-coded thresholds. The candidate list is read-only.
it('gives a lead a topic-picking skill driven by free capacity and the station marks', () => {
  const skill = Craft.readCraftSkills().find(entry => entry.name === 'muse-topic-picking')
  expect(skill?.description).toMatch(/主编给自己带的转写组挑下一部红果剧/u)
  expect(skill?.content).toMatch(/有空闲名额.*就选下一部。不按固定数量/su)
  expect(skill?.content).toMatch(/`douyinOverLine`.*`douyinRising`.*线是多少由数据站定，不在这里写死/su)
  expect(skill?.content).toMatch(/每个剧种里按 `score` 从高到低看，不跨剧种比分/u)
  expect(skill?.content).toMatch(/转 B 线.*不转视频/su)
  expect(skill?.content).toMatch(/按本人权限只读 A 线候选.*`tasks.candidates`.*在制清单查重.*推荐理由写一句.*不能据此认定已经开工/su)
  expect(skill?.content).not.toMatch(/100 万|3000 万|14 天/u)
})

it('keeps the episode defaults and separates proposals, card changes and paid generation', () => {
  const skills = new Map(Craft.readCraftSkills().map(skill => [skill.name, skill.content]))
  const production = skills.get('muse-video-production')
  expect(production).toMatch(/480p.*预排上限只供试排.*max_submit_seconds.*duration_budget.*接近上限/su)
  expect(production).toMatch(/相邻短包先试合整包.*只计一次.*后包第一镜.*首次超限.*拆分理由/su)
  expect(production).toMatch(/单视图.*首尾帧.*list_storyboard_materials.*回读/su)
  expect(production).toMatch(/只看方案.*draft.*不保存、不生成.*prepare.*previewId.*写卡后回读实卡.*写卡不授权生成/su)
  expect(production).toMatch(/逐镜写实戏.*默认后期配乐.*每张送拍卡.*全程无背景音乐.*重音.*第一次能反应的时刻.*动作幅度/su)
  const delivery = skills.get('muse-episode-delivery')
  expect(delivery).toMatch(/两段完整、不同的音乐.*−23 LUFS.*增益 1.*实听.*music_stem.*bed_path/su)
  expect(delivery).toMatch(/默认只复用本地.*inspect.*不新建、不补传.*request.*核价并请本人确认.*subtitles_stale.*先核同源回执和授权/su)
  expect(delivery).toMatch(/production_check.*脚本合片也一样.*片尾画面与音效参考/su)
  expect(delivery).toMatch(/朱雀仿宋.*46 px.*23 px.*ending_effect.*ending_audio.*真实尾帧定格 2 秒/su)
})

it('uses the official Jubian entry and verified local files without offering retired boards or actions', () => {
  const skills = new Map(Craft.readCraftSkills().map(skill => [skill.name, skill.content]))
  const assets = skills.get('muse-asset-design')
  const production = skills.get('muse-video-production')
  const delivery = skills.get('muse-episode-delivery')
  for (const text of [assets, production, delivery]) {
    expect(text).toMatch(/本机方法.*已指定或加载公司版.*不改用本机版/su)
    expect(text).toMatch(/jubian_official.*本人官方 MCP Key.*设置 → 剧变.*不在聊天里索取/su)
    expect(text).toMatch(/实扣.*未知/su)
    expect(text).toMatch(/受理不明时只查原单.*不重复提交/su)
    expect(text).not.toMatch(/直连剧变|令牌|\btoken\b|\bjubian_(?!official\b)\w+|\b(?:prepare|submit|reconcile)_video\b/iu)
    expect(text).not.toMatch(/网关|muse_asset_(?:manifest|generate)|allow_text|generation_job/u)
    expect(text).not.toMatch(/\b(?:image_generate(?:_batch)?|video_(?:generate|batch|project|settings|upscale)|subtitle_erase)\b/u)
  }
  for (const text of [assets, production]) {
    expect(text).toMatch(/get_balance.*剧变余额.*项目预算/su)
    expect(text).toMatch(/prepare.*本人.*submit.*previewId.*一次/su)
  }
  expect(assets).toMatch(/GPT Image.*list_assets.*list_materials.*项目权限.*generate_image.*本人费用确认/su)
  expect(assets).toMatch(/query_task_sub_results.*取图.*逐张审看.*present/su)
  expect(production).toMatch(/list_video_standards.*list_charge_standards.*Seedance 2\.5.*用户选定.*选型不含付费授权/su)
  expect(production).toMatch(/逐包核算.*总额.*报价只作预估.*暂停付费提交/su)
  expect(production).toContain('批量生成前在会话里确认一次，已确认范围内不逐包重复询问。')
  expect(production).toMatch(/inspect_video.*generate_video.*query_task_sub_results.*叫停即停.*不下载、不渲染/su)
  expect(production).toMatch(/inspect_episode.*不能证明整集交付.*recover_video.*缺范围、缺包.*完整可播放的成片.*present/su)
  expect(delivery).toMatch(/recover_video.*保留原片.*转高清.*擦除原片字幕.*入口不支持就说明缺口/su)
  expect(delivery).toMatch(/逐句核同步字幕.*起声和收声.*画外音和心声.*实际打开.*可编辑字幕/su)
  expect(delivery).toMatch(/完整观看、试听交付版.*标实际时码.*指定原件优先.*缺件报缺.*3D 成片.*仅正文/su)
  expect(delivery).toMatch(/两段完整、不同的音乐.*story\.evidence.*visual_review.*drama_bgm preview.*compose.*verify/su)
  expect(delivery).toMatch(/−23 LUFS.*增益 1.*audio_preview.*实听.*music_stem/su)
  expect(delivery).toMatch(/46 px.*1\.25 px.*ending_effect\.mp4.*ending_audio\.mp3.*末镜真实尾帧定格 2 秒/su)
  expect(skills.get('muse-episode-delivery')).toMatch(/ask_user_question.*已确认的选择.*decisions/su)
  expect(skills.get('muse-manuscript-delivery')).toMatch(/present.*muse_script_hand_in.*scripts.list/su)
  expect([...skills.values()].join('\n')).not.toMatch(/muse_\w+_card|show_view|transcribe_release|assets\.library|tasks\.(?:list|create|candidates\.)|付款卡|审批卡|资产卡|剪辑卡片/u)
})

// 2026-12-02 experience test of stage 1: a user's free-form topic request came back with ad spend as heat and no
// episode length. Every candidate now names where its heat comes from, where to watch the original, the platform and
// per-episode time, and the rights.
it('lets any user ask for a topic and get candidates they can check', () => {
  const skill = Craft.readCraftSkills().find(entry => entry.name === 'muse-topic-picking')
  expect(skill?.description).toMatch(/用户让你从最近火的剧或小说里挑一个来做新短剧/u)
  expect(skill?.content).toMatch(/哪个平台、哪个榜单第几名.*以及是哪天的数。.*投放消耗是花了多少钱，不是有多少人看/su)
  expect(skill?.content).toMatch(/剧名、平台和数据站编号/u)
  // 2026-12-02 rounds 3–14: only a 番茄 IP gets 45 seconds; a 七猫 adaptation for 红果 was wrongly given it.
  expect(skill?.content).toMatch(/每集至少 45 秒只给番茄小说的 IP 改编，它只上红果，每集 600–800 字；七猫、起点等其他小说的改编，以及所有不是番茄 IP 的剧，不管上哪个平台、包括红果，每集都是 1 分钟以上/u)
  expect(skill?.content).toMatch(/不在榜上的就直说，例如「无榜位，只有 11\/26 公开页读数」/u)
  expect(skill?.content).toMatch(/给链接就给到这部剧或这本书自己的页面.*不拿平台首页充数/u)
  expect(skill?.content).toMatch(/百分比和比值自己算一遍再写.*总集数要等于各段集数之和.*ask_user_question 的首选项与推荐一致/u)
  expect(skill?.content).toMatch(/一次搜索没搜到，写「没查到」，不写「没有」；点击、留存、分享这类没有数据的判断，写明是推测/u)
  expect(skill?.content).toMatch(/查不到就写「版权未知」/u)
})

// 2026-12-02 owner: 「选题如果用户要求完全让他自己决定还会跳出来问」. A user who hands the choice over gets a sourced pick and
// the work carries on; the 换梗 plan card is skipped the same way.
it('picks the topic itself and carries on when the user hands the choice over', () => {
  const skills = Craft.readCraftSkills()
  const topic = skills.find(entry => entry.name === 'muse-topic-picking')
  expect(topic?.content).toMatch(/「你来定」「完全交给你」「你决定就行」这类话，题材就由你定：自己挑最合适的一个/u)
  expect(topic?.content).toMatch(/上线平台和这个平台每集最短时长，然后接着往下做，不再追问/u)
  expect(topic?.content).toMatch(/只有用户没交给你、又确有几个都合适的候选时，才列出来让用户挑/u)
  const retrope = skills.find(entry => entry.name === 'muse-retrope')
  expect(retrope?.content).toMatch(/「直接写」「按现有数据换」「你来定」「完全交给你」这类话，就不问：把受众卡和方案摘要写进回复，接着写/u)
})

// Owner decision 2026-11-28 (「听得懂但不自己用」): a user's 「洗稿」 still selects 换梗, but Muse's own words are 换梗, 二创 or 改编.
it('names 洗稿 only as the user word that selects the 换梗 skill', async () => {
  const skills = Craft.readCraftSkills()
  const mentions = skills.flatMap(skill => [skill.description, skill.content].filter(text => text.includes('洗稿'))
    .map(text => `${skill.name}: ${text === skill.description ? 'description' : 'content'}`))
  expect(mentions).toEqual(['muse-retrope: description'])
  expect(skills.find(skill => skill.name === 'muse-retrope')?.content).toMatch(/只用「换梗」「二创」「改编」/u)
  for (const path of ['../presets/short-drama/agent.cordis.yml', '../presets/short-drama-v2/agent.cordis.yml',
    '../skills/screenplay-format/references/writing-quality.md']) {
    expect(await readFile(new URL(path, import.meta.url), 'utf8')).not.toContain('洗稿')
  }
})
