/** Current video-to-screenplay guidance is available from both product Skill registries. */
import { access, readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { expect, it } from 'vitest'
import * as CreationSkills from '../src/creation-skills.ts'
import { parseTeamFrameRecord } from '../src/team-frame-records.ts'

const productRoot = fileURLToPath(new URL('../skills/', import.meta.url))

it('forwards the maintained bundled video guide and its actual resources into creation', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFilesystem, { includeDefaultRoots: false, bundledSkillDir: productRoot, watch: false })
    const creation = ctx.isolate('skills')
    await creation.plugin(SkillRegistry)
    await creation.plugin(CreationSkills)
    expect(creation.skills).not.toBe(ctx.skills)
    const directory = join(productRoot, 'video-to-screenplay')
    const original = await ctx.skills.get('video-to-screenplay')
    expect(original).toBeDefined()
    expect(original?.source).toBe('bundled')
    expect(original?.resourceBase).toEqual({ kind: 'directory', path: directory })
    expect(original?.invocation).toMatchObject({ modelInvocable: true, userInvocable: true })
    expect((await ctx.skills.list()).filter(skill => skill.name === 'video-to-screenplay')).toHaveLength(1)
    expect((await creation.skills.list()).filter(skill => skill.name === 'video-to-screenplay')).toHaveLength(1)
    const forwarded = await creation.skills.get('video-to-screenplay')
    expect(forwarded).toMatchObject({ name: 'video-to-screenplay', provider: 'muse-creation', source: 'bundled',
      content: original!.content, path: original!.path, resourceBase: original!.resourceBase })
    for (const registry of [ctx.skills, creation.skills]) {
      expect(await registry.get('transcript-to-script')).toBeUndefined()
    }
    ctx.effect(() => ctx.skills.register({ name: 'unlisted-video-route', description: 'Unapproved bundled writing guide',
      source: 'bundled', content: 'Do not forward this bundled instruction.' }))
    expect(await ctx.skills.get('unlisted-video-route')).toBeDefined()
    expect(await creation.skills.get('unlisted-video-route')).toBeUndefined()
    const files = await readdir(directory, { recursive: true, withFileTypes: true })
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.md')) continue
      const path = join(file.parentPath, file.name)
      const content = await readFile(path, 'utf8')
      expect(content.trim(), path).not.toBe('')
      for (const link of content.matchAll(/\]\(([^)]+)\)/gu)) {
        const target = link[1]
        if (target === undefined || /^(?:https?:|#)/u.test(target)) continue
        await expect(access(resolve(dirname(path), target.split('#')[0]!)), `${path}: ${target}`).resolves.toBeUndefined()
      }
    }
  } finally { await ctx.fiber.dispose() }
})

it('keeps tool parameters and compatible records without treating a sample interval as an action or cut', async () => {
  const directory = join(productRoot, 'video-to-screenplay')
  const entry = await readFile(join(directory, 'SKILL.md'), 'utf8')
  const workflow = await readFile(join(directory, 'references', 'video-workflow.md'), 'utf8')
  expect(entry).toContain('当前可见的公司方法')
  expect(entry).not.toMatch(/两边不一样以字幕为准|同时保持约 8–10 个|开工只读：/u)
  const steps = workflow.slice(workflow.indexOf('## 视频工具与观察记录'), workflow.indexOf('## 多集整剧转写'))
  expect(steps).toMatch(/frame_interval_seconds: 0\.25.*一种起始配置/su)
  expect(steps).toContain('采样间隔不是切点或动作长度')
  expect(steps).toContain('没有独立原音观察通道')
  const example = /```text\n(# 第3集 逐帧记录[\s\S]*?)```/u.exec(steps)?.[1]
  expect(example).toBeDefined()
  expect(parseTeamFrameRecord(example!)).toMatchObject({ source: '0003.mp4', duration: 115.2, times: [0, 3, 6] })
  for (const preset of ['short-drama', 'short-drama-v2']) {
    const config = await readFile(new URL(`../presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8')
    expect(config).toMatch(/requireCompleteReview: true\n(?:\s*#.*\n)*\s*reviewContactSheets: true/u)
    expect(config).not.toContain('在收到请求的这一轮调用 create_goal')
  }
})

// 2026-12-11: the GLM comparison found one person under two names across episodes, episode 3 scenes numbered 1-x and
// a change of place without a scene line.
it('keeps one name per person across episodes, numbers scenes by their episode and opens a scene at each change of place', async () => {
  const entry = await readFile(join(productRoot, 'video-to-screenplay', 'SKILL.md'), 'utf8')
  const workflow = await readFile(join(productRoot, 'video-to-screenplay', 'references', 'video-workflow.md'), 'utf8')
  expect(entry).toMatch(/名字照画面上的字（人名卡、字幕、招牌）和剧中称呼定，不照语音识别的读音列/u)
  expect(entry).toMatch(/同一个人全剧只用一个名字：「张母」「他娘」这类称呼只留在台词里，人物行、▲行和对白署名都用表里的名字/u)
  expect(entry).toMatch(/画面上的字和表里不同，或出现表外人物，写明集号和秒数报主控，由主控改表并通知各写手，写手不自起名字/u)
  expect(entry).toMatch(/场次行的第一个数是本集集号：第 3 集写 `3-1`、`3-2`/u)
  expect(entry).toMatch(/换了地点或日夜就另起一场写场次行；同一个地点里切镜头不算换场/u)
  expect(workflow).toMatch(/先只知道称呼、后面集数露出名字的人，主控改表后通知各写手，已写的集回改/u)
  expect(workflow).toMatch(/各集场次行的第一个数是该集集号/u)
})

it('keeps transcription bounded to the requested range and treats ASR and OCR differences as evidence to check', async () => {
  const directory = join(productRoot, 'video-to-screenplay')
  const entry = await readFile(join(directory, 'SKILL.md'), 'utf8')
  const workflow = await readFile(join(directory, 'references', 'video-workflow.md'), 'utf8')
  expect(entry).toContain('按用户指定的集数和来源范围安排工作，完成该范围后停止')
  expect(entry).toContain('需要跨轮跟进时沿用已有目标')
  expect(entry).toContain('不因加载本技能或收到下载通知就建目标、扩展集数')
  expect(entry).toContain('VIDEO_MODEL_NO_IMAGES')
  expect(entry).toContain('准备中不等于已经核对字幕')
  expect(entry).toContain('ASR、OCR、字幕与可听原声分别提供线索')
  expect(entry).toContain('嘴未动或人不在画面不能单独证明心声')
  expect(workflow).toContain('不能限定到本轮范围时不为局部任务调用它')
  expect(workflow).toContain('不能按“字幕总优先”或字形相近就自动改稿')
  expect(workflow).toContain('speaker_id 只是声学分组')
  expect(workflow).toContain('不得用原著补出原片未见事件')
  expect(workflow).toContain('不规定固定并发数或一集必须一位写手')
  expect(workflow).not.toMatch(/默认约 8–10 个|正文照写人物表里最可能|以清晰字幕为准/u)
  const ocrTool = await readFile(fileURLToPath(new URL('../../../packages/perception/tool-video-inspect/src/ocr.ts', import.meta.url)), 'utf8')
  for (const field of ['next_start_seconds', 'raw_json_path', 'merged_text_path', 'scan_status', 'persistent_text_candidate']) {
    expect(ocrTool).toContain(field)
  }
})

it('gives video transcription its own length figure and keeps one appearance mention per character in the shared writing method', async () => {
  const quality = await readFile(join(productRoot, 'screenplay-format', 'references', 'writing-quality.md'), 'utf8')
  // The shared method still refuses to invent length targets for other work, but video transcription has the owner's figure.
  expect(quality).toMatch(/视频转写未另行约定时成稿约每分钟 600 个汉字（含对白和▲行，见 `video-to-screenplay`）。/u)
  expect(quality).toMatch(/其余任务未要求字数或时长时按情节节奏安排，不自行建立长度指标或字数表/u)
  // 2026-11-30 owner standard, with the 12-01 timing: a 番茄 IP drama for 红果 runs at least 45 seconds and 600–800 characters an
  // episode, everything else at least one minute, a self-made drama 800–1000 characters; a transcript keeps its own figure.
  expect(quality).toMatch(/番茄小说 IP 剧只上红果，每集不少于 45 秒、600–800 字；其他一律每集 1 分钟以上，自制剧各平台都上，每集 800–1000 字/u)
  // 2026-12-01 owner standard: some camera sense where the emotion is, the opposite of AI-sounding lines, and what a hook is.
  expect(quality).toMatch(/要有一点镜头感，但不是通篇。短剧靠画面表达情绪/u)
  expect(quality).toMatch(/「AI 味」的反面就是这样的句子：看得到画面，同时带情绪、有看点，比如擦边的、冲突的、戏剧性的。忠实转写不在此列/u)
  expect(quality).toMatch(/集尾钩子要吸引人：可以是高潮、悬念，或下一个冲突来临的节点/u)
  expect(quality).toMatch(/平台口径用于小说转剧本、换梗和改编的成稿，不用于忠实转写：转写稿照原片分集照实写紧/u)
  expect(quality).toMatch(/同一人物的长相、衣着只在首次出场或发生变化时写一次，不随镜头切换重复/u)
})

it('keeps screenplay paragraphs distinct from ASR, subtitle and shot boundaries', async () => {
  const format = await readFile(join(productRoot, 'screenplay-format', 'SKILL.md'), 'utf8')
  const quality = await readFile(join(productRoot, 'screenplay-format', 'references', 'writing-quality.md'), 'utf8')
  expect(format).toContain('不按 ASR 断点、字幕段或每次切镜机械拆行')
  expect(format).toContain('▲动作段、镜头与生成片段不是同一单位')
  expect(format).toContain('不把最可能的人名写成已经确认的人物')
  expect(format).not.toMatch(/所有剧本都按这一条|视频转写直接写人名|白清枚/u)
  expect(quality).toContain('不把动作段、镜头和生成片段画等号')
})

it('keeps confirmed lyrics and spoken previews out of the episode script during coverage review', async () => {
  const entry = await readFile(join(productRoot, 'video-to-screenplay', 'SKILL.md'), 'utf8')
  const format = await readFile(join(productRoot, 'screenplay-format', 'SKILL.md'), 'utf8')
  const workflow = await readFile(join(productRoot, 'video-to-screenplay', 'references', 'video-workflow.md'), 'utf8')
  expect(entry).toContain('正文止于本集正片最后的台词或动作')
  expect(format).toContain('已确认的集尾下集预告连同画面、声音和字幕只记在该集核对单')
  expect(workflow).toContain('已确认的插曲歌词和下集预告字幕留在核对单')
  expect(workflow).toContain('歌声和角色对白重叠时保留可核实的角色对白')
  expect(workflow).toContain('与核对单中已确认的歌词或预告时段相符的未写入项，注明取舍缘由，正文仍保留已核实的正片对白')
})
