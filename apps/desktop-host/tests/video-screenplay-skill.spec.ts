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

// 2026-12-11 owner decision: the tested way of watching an episode replaces per-frame review in transcription.
it('has each episode watched as continuous three-second strips, names read off the picture, then dialogue, then writing', async () => {
  const directory = join(productRoot, 'video-to-screenplay')
  const entry = await readFile(join(directory, 'SKILL.md'), 'utf8')
  expect(entry).toMatch(/1\. 人名、招牌以画面上的字为准。\n2\. 台词一字不落，说话人对。\n3\. 动作按先后顺序写，打脸、反转、笑点一个不能漏。\n4\. 穿着、环境第一次出场写一行就够。/u)
  expect(entry).toMatch(/动作描写没有字数上限，也没有下限/u)
  expect(entry).toMatch(/`video_contact_sheet` 排成每秒 4 格的连续画面条.*边看边记逐帧记录.*认名字放在对台词之前.*两边不一样以字幕为准.*回去看那 3 秒的画面条；看不清就写看得见的部分，不猜/su)
  expect(entry).not.toMatch(/`observe` 逐帧记录|`status` 显示 `complete`/u)

  const workflow = await readFile(join(directory, 'references', 'video-workflow.md'), 'utf8')
  const steps = workflow.slice(workflow.indexOf('## 每集四步'), workflow.indexOf('## 多集整剧转写'))
  // Six columns and two rows at four frames a second make a page of three seconds; six seconds a call stay under the
  // tool's 32-frame limit.
  expect(steps).toMatch(/`columns: 6`、`rows: 2`、`frame_interval_seconds: 0\.25`.*`end_seconds` 比它大 6 秒、不超过片长/su)
  expect(steps).toMatch(/一页 12 格正好 3 秒.*`next_start_seconds`/su)
  expect(steps).toContain('不能用隔一两秒抽一张代替')
  expect(steps).toMatch(/`timestamps_seconds: \[秒数\]`、`columns: 1`、`rows: 1`、`tile_width: 1280`/u)
  expect(steps).toMatch(/语音识别给的是读音，同音字.*不能拿它定名字.*认名字这一步放在对台词之前做/su)
  expect(steps).toMatch(/补的是推动剧情的遗漏，不按记录逐条补 ▲/u)

  // The record the skill shows is one delivery accepts as an episode's frame evidence.
  const example = /```text\n(# 第3集 逐帧记录[\s\S]*?)```/u.exec(steps)?.[1]
  expect(example).toBeDefined()
  expect(parseTeamFrameRecord(example!)).toMatchObject({ source: '0003.mp4', duration: 115.2, times: [0, 3, 6] })
  expect(steps).toMatch(/`frames\/第N集-逐帧记录\.md`.*抬头写原片文件名和片长，表格每页画面条一行，首列是这一页的原片时间/su)

  for (const preset of ['short-drama', 'short-drama-v2']) {
    const config = await readFile(new URL(`../presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8')
    expect(config).toMatch(/requireCompleteReview: true\n(?:\s*#.*\n)*\s*reviewContactSheets: true/u)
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

it('keeps whole-series transcription on a goal with subtitle OCR aligned to ASR', async () => {
  const directory = join(productRoot, 'video-to-screenplay')
  const entry = await readFile(join(directory, 'SKILL.md'), 'utf8')
  expect(entry).toMatch(/整部或多集转写.*这一轮调用 `create_goal`.*每轮集数.*唤醒的轮次不能再建目标/su)
  expect(entry).toMatch(/待定问题写进每批汇报后继续/u)
  expect(entry).toMatch(/`tool_search` 搜 `video_ocr`.*按时间与 ASR 对齐/su)
  expect(entry).toMatch(/先对第 1 集开头 6 秒调一次 `video_contact_sheet`：返回 `VIDEO_MODEL_NO_IMAGES`.*换好前不派分集代理/su)
  // 2026-11-26 owner standard: about 600 characters per minute as a reference, no copying of frame notes into ▲ lines,
  // appearance written once.
  expect(entry).toMatch(/▲行写推动剧情的可见动作、反应和关键道具，每集都要有；逐帧记录是写稿的依据和核对材料，不照搬进正文/u)
  expect(entry).toMatch(/原片里真有的切走.*可以直接写“特写”，只写原片真有的，不为好看加“镜头切到”“近景”这类镜头词/su)
  expect(entry).toMatch(/长相、衣着只在第一次出场或有变化时写一次，之后只写动作和神态/u)
  expect(entry).toMatch(/成稿约每分钟 600 个汉字（含对白和▲行）只作参照，不为凑字数或压字数删改该写的动作和台词/u)
  // 2026-11-30 owner decision: transcripts stay faithful; a self-made drama is re-split at the adaptation step.
  expect(entry).toMatch(/转写稿照原片分集照实写紧，留作底子.*在改编或换梗那一步.*重新分集，不在转写里改/su)
  expect(entry).toMatch(/简报写明原片、ASR、OCR 和人物表的路径、逐帧记录和稿件写到哪个文件、上一集实际结尾、发现稿件被别人改过就停下报主控而不覆盖/u)
  expect(entry).toMatch(/派出去就用 `wait_agent` 等交回，中间不查进度/u)
  expect(entry).toMatch(/不补写原片没有的台词、动作或钩子/u)
  expect(entry).toMatch(/不用脚本把 ASR 批量套进模板/u)
  expect(entry).toMatch(/`source_mode: "video"`.*`video_dir`.*`screenplay_export_docx` 按集顺序导出 Word/su)
  expect(entry).toMatch(/用 `tool_search` 搜出来再调用.*不要自己写脚本替代或模拟这些工具.*程序会列出仍缺的整剧 Word/su)
  expect(entry).toMatch(/没跑 `video_ocr` 的集不称已按字幕校正/u)
  // 2026-11-28 owner decision: assigning a drama prepares later episodes in the background, and a preparing answer is not a failure.
  expect(entry).toMatch(/先调一次 `drama_prep`.*按集号提前准备后面最多 12 集.*不调模型、不花钱/su)
  expect(entry).toMatch(/`scan_status=preparing` 时先做语音和看画面条，只读已好的区间.*不连续重试等待/su)
  expect(entry).toMatch(/交回前做分集自查.*`transcript_coverage`.*`characters_path`.*说话人与音色分组冲突.*回看对应几秒的画面条/su)
  expect(entry).toMatch(/多集时是主控派发前建好的 JSON 文件.*能核实的人物记认人锚点.*确认说话人的 ASR 台词.*只有画面和 ASR 时标原音未核.*单段短片可不建表/u)

  const workflow = await readFile(join(directory, 'references', 'video-workflow.md'), 'utf8')
  expect(workflow).toMatch(/`video_ocr`.*`next_start_seconds`.*`merged_text_path`.*`transcript\/ocr\/`/su)
  expect(workflow).toMatch(/按时间重叠把 OCR 字幕段对应到 ASR 段.*以清晰字幕为准.*说话人分组看 ASR/su)
  expect(workflow).toMatch(/`persistent_text_candidate`.*不当台词/su)
  expect(workflow).toMatch(/派给转写代理时先调一次 `drama_prep`.*只列这一层里的普通视频文件.*第 1 集先做.*提前 12 集.*不调模型、不花钱/su)
  expect(workflow).toMatch(/`scan_status=preparing` 表示这一集还没准备好.*按已好的区间读字幕.*不连续重试/su)
  expect(workflow).toMatch(/`output_json` 各段的 `start`、`end`、`speaker_id` 和 `text`.*字卡/su)
  expect(workflow).not.toContain('首次出场集')
  expect(workflow).toMatch(/`speaker_voice_conflicts`.*回看那一秒所在的 3 秒画面条.*`timestamps_seconds`.*不按分组直接改人/su)
  expect(workflow).toMatch(/`on_screen_text_differs`.*同音不同字.*按清晰字幕改正.*读音不同、只是繁简体或字形相近.*保留正文/su)

  const series = workflow.slice(workflow.indexOf('## 多集整剧转写'), workflow.indexOf('## 从来源写成场景'))
  expect(series).toMatch(/同一轮调用 `create_goal`.*唤醒的轮次不能再创建目标/su)
  expect(series).toContain('不写每集必须补集尾钩子')
  expect(series).toMatch(/待定问题写进当批汇报.*不以只提问的回复结束/su)
  expect(series).toMatch(/返回 `silent` 时按可疑结果处理.*`video_ocr` 扫全集/su)
  expect(series).toMatch(/人物表与分段协作.*每批写完用 `grep`.*已交付的集另存新版本/su)
  expect(series).toMatch(/`【下集钩子】` 只标在本集已有的悬念前.*不新增没有画面依据的 ▲/su)
  expect(series).toMatch(/每批汇报只写实际做过的核对.*`scan_status`.*`silent`/su)
  expect(series).toMatch(/每批写完，用 `manuscript_revision` 的 `transcript_coverage` 一次给相邻的多集（每集一项）逐集比对.*`episode_boundaries`/su)
  expect(series).toMatch(/`output\.omitted\.episode_boundaries`.*相邻两批共用边界那一集.*不代替 `source_fidelity`.*照录各集 `summary`/su)
  expect(series).toMatch(/人物表存成 JSON.*`characters_path` 直接读这份文件.*只有主控改这份文件/su)
  expect(series).toMatch(/外貌只记一句不随场景变的特征（年龄、脸、发型、体型、标志性配饰），不记衣着，供认人用，不抄进正文；.*长得像或穿同样制服的人写进“容易混淆的说明”/u)
  expect(series).toMatch(/能核实的人物在 `anchor` 记看得清脸的集号和秒数，或记一句由画面条和前后情节确认归属的 ASR 台词.*缺少依据的人物留待分集代理补证.*只有画面和 ASR 时标「原音未核」/u)
  expect(series).toMatch(/同一集同一时间只由派给它的那一个代理写；主控要改仍在写的集，通知该代理去改，不直接改/u)
  expect(series).toMatch(/`FS_STALE_VERSION`.*不是主控通知过的改动.*这时不按通用做法在新内容上重试，停下，不覆盖也不改回.*报主控.*不用候选稿整集覆盖/su)
  expect(series).toMatch(/一集写到一半停了要续，另派一个代理，把已经写进文件的逐帧记录和稿子给它，不接着用原来那段长对话/u)
  expect(series).toMatch(/交回前做分集自查.*`speaker_voice_conflicts`.*写明保留理由.*报主控登记.*附本集 `summary`/su)
  expect(series).toMatch(/`cross_episode` 检查全部相邻两集.*`MANUSCRIPT_MATERIALS_BUDGET` 时按集分批.*发回负责该集的分集代理/su)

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

// 2026-11-27 owner answer to question 15: when transcribing, one speaker's continuous speech follows the original's picture;
// a real cutaway may be written as a ▲ line that says "特写", nothing is invented, and rewrites are a separate matter.
it('splits one speaker\'s continuous speech where the original picture cuts away, not where the ASR pauses', async () => {
  const format = await readFile(join(productRoot, 'screenplay-format', 'SKILL.md'), 'utf8')
  expect(format).toMatch(/视频转写时，一个人连着说的话照原片的画面分行，不按语音识别的断点.*原片一直停在说话人身上就写成一行，照视频来/su)
  expect(format).toMatch(/另起一行 ▲ 写那个画面，可以直接写“特写”.*只写原片里真有的切换，不捏造；镜头词只用来写真实的切换，不当装饰/su)
  expect(format).toMatch(/再接原说话人的后半段。括注写该段可核实的状态，说话人仍在画外时标“画外”/u)
  const quality = await readFile(join(productRoot, 'screenplay-format', 'references', 'writing-quality.md'), 'utf8')
  expect(quality).toMatch(/视频转写时也不按语音识别的断点拆开一句话，照原片的画面分行，见 `video-to-screenplay`/u)
  // 2026-11-30 23:09 owner: every script, transcribed or written, keeps one speaker's continuous lines in one shot on one line.
  expect(quality).toMatch(/同一个说话人在同一个镜头里连着说的话写成一行.*换梗、改编和新写的稿子按本场设计的镜头分行。所有剧本都按这一条/su)
  expect(format).toMatch(/同一个说话人在同一个镜头里连着说的话写成一行，中途画面切走才在两半之间插 ▲ 行/u)
  const workflow = await readFile(join(productRoot, 'video-to-screenplay', 'references', 'video-workflow.md'), 'utf8')
  expect(workflow).toMatch(/ASR 的分段是语音停顿，不是句子边界.*原片画面一直停在说话人身上，就写成一行，照视频来.*可以直接写“特写”.*只写原片里真有的切换，不捏造，镜头词不当装饰/su)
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
