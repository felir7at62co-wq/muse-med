/** `muse_script_hand_in`: the episodes come from workspace files, the person sees one card, and nothing is sent without a yes. */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import type { ConsoleAsker } from '../src/console-tools.ts'
import { MuseConsoleError } from '../src/console.ts'
import type { MuseScriptHandIn } from '../src/console.ts'
import { createExamTextCheck, type ExamTextCheck } from '../src/knowledge-guard.ts'
import { EXAM_REFUSAL, mountMuseScriptHandIn, type ScriptHandInOptions } from '../src/script-hand-in.ts'

const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
  vi.restoreAllMocks()
})

async function workspace() {
  const cwd = await mkdtemp(join(tmpdir(), 'muse-hand-in-'))
  directories.push(cwd)
  await mkdir(join(cwd, '精修'))
  await writeFile(join(cwd, '精修', '第1集.md'), '# 第1集\n\n场1 日 内 客厅\n林一：回来了。\n')
  await writeFile(join(cwd, '精修', '第2集.md'), '# 第2集\n\n场1 夜 外 街口\n林一：走吧。\n')
  return cwd
}

interface Setup { who?: ConsoleAsker | null; answer?: { go: true } | { go: false; reason: string }; options?: ScriptHandInOptions }
async function setup({ who = 'owner', answer = { go: true }, options = { roots: [] } }: Setup = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const client = { handIn: vi.fn(async (_body: MuseScriptHandIn) => ({ id: 41, version: 1, created: true, kind: 'refine', parent: { scriptId: 7, version: 2, inferred: false }, claimed: false })) }
  type AskRequest = { exec: unknown; tool: string; reason: string; nothing: string }
  const ask = vi.fn<(request: AskRequest) => Promise<typeof answer>>(async () => answer)
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    scope.provide('museSpend', { ask, whoAsked: () => who ?? undefined } as never)
    mountMuseScriptHandIn(scope, client as never, options)
  } })
  await fiber.await()
  return { ctx, client, ask, fiber }
}

const run = (ctx: Context, args: Record<string, unknown>, cwd?: string) =>
  executeToolFixture(ctx, { name: 'muse_script_hand_in', callId: ToolCallId('hand-in'), signal: new AbortController().signal, arguments: args,
    ...cwd === undefined ? {} : { agent: { session: { header: { cwd } } } } as never })
const text = (value: unknown) => JSON.stringify(value)
const refine = {
  title: '回来', method: 'refine', parent: { scriptId: 7, version: 2 }, bot: '精修1',
  episodes: [{ order: 1, file: '精修/第1集.md' }, { order: 2, file: '精修/第2集.md', title: '走' }], tags: { genre: ['都市'], audience: [] },
}

it('registers the tool and removes it on unload', async () => {
  const { ctx, fiber } = await setup()
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['muse_script_hand_in'])
  await fiber.dispose()
  expect(ctx.tools.schemas()).toEqual([])
})

/** A final script: the case that always asks the person on a card first. */
const carded = { ...refine, final: true }

it('shows the person where a final script came from, then sends exactly the files\' text', async () => {
  const cwd = await workspace()
  const { ctx, client, ask } = await setup()
  const outcome = text(await run(ctx, carded, cwd))
  expect(outcome).toContain('"state":"done"')
  expect(outcome).toContain('#41 第 1 版')
  const card = ask.mock.calls[0]![0].reason
  expect(card).toContain('交到剧本库：回来（新剧本）')
  expect(card).toContain('做法：精修，在剧本库 #7 第 2 版上改的')
  expect(card).toContain('2 集（第 1–2 集）')
  expect(card).toContain('状态：定稿（定了就锁住，要改得先撤回）；做的 Bot：精修1')
  expect(card).toContain('题材：都市')
  expect(client.handIn).toHaveBeenCalledWith({
    title: '回来', method: 'refine', status: 'final', bot: '精修1', parent: { scriptId: 7, version: 2 }, tags: { genre: ['都市'], audience: [] },
    episodes: [{ order: 1, content: '# 第1集\n\n场1 日 内 客厅\n林一：回来了。\n' }, { order: 2, title: '走', content: '# 第2集\n\n场1 夜 外 街口\n林一：走吧。\n' }],
  })
})

it('says where each kind of script came from, and refuses one that does not, telling Muse to ask the person', async () => {
  const cwd = await workspace()
  const { ctx, client, ask } = await setup()
  const one = [{ order: 1, file: '精修/第1集.md' }]
  // A transcription names the data-station drama; the platform comes from the source.
  await run(ctx, { title: '回来', source: 'hongguo_video', work: { workId: 'hongguo:123', title: '回来' }, episodes: one, final: true }, cwd)
  expect(client.handIn.mock.calls[0]![0]).toMatchObject({ source: 'hongguo_video', work: { platform: 'hongguo', workId: 'hongguo:123', title: '回来' } })
  expect(ask.mock.calls[0]![0].reason).toContain('来源：红果视频转剧本；原剧或原著：回来 · hongguo:123')
  // A novel conversion takes what data_station_novel answered; an original names nothing more.
  await run(ctx, { title: '归来', source: 'fanqie_novel', work: { workId: 'fanqie:7276384138653862966' }, episodes: one }, cwd)
  expect(client.handIn.mock.calls[1]![0]).toMatchObject({ source: 'fanqie_novel', work: { platform: 'fanqie', workId: 'fanqie:7276384138653862966' } })
  await run(ctx, { title: '新戏', source: 'original', episodes: one }, cwd)
  expect(client.handIn.mock.calls[2]![0]).toMatchObject({ source: 'original' })
  expect(client.handIn.mock.calls[2]![0]).not.toHaveProperty('work')
  // A method of Muse's own is written as it is; the source then comes from the parent on the server.
  await run(ctx, { title: '压缩版', method: '删减压缩', parent: { scriptId: 7, version: 2 }, source: 'original', episodes: one }, cwd)
  expect(client.handIn.mock.calls[3]![0]).toMatchObject({ method: '删减压缩', parent: { scriptId: 7, version: 2 } })
  expect(client.handIn.mock.calls[3]![0]).not.toHaveProperty('source')
  // A new version of a library script keeps that script's own.
  await run(ctx, { title: '回来', scriptId: 41, episodes: one }, cwd)
  expect(client.handIn.mock.calls[4]![0]).not.toHaveProperty('source')
  for (const [args, words] of [
    [{ title: '无名', episodes: one }, '原创还是转写'],
    [{ title: '无名', source: 'douyin_video', episodes: one }, '原剧是哪部'],
    [{ title: '无名', source: 'qimao_novel', work: { workId: 'fanqie:1' }, episodes: one }, 'qimao: 开头'],
    [{ title: '无名', method: 'swap', episodes: one }, '在哪份剧本上改的'],
  ] as const) {
    const refused = text(await run(ctx, args, cwd))
    expect(refused).toContain('"state":"refused"')
    expect(refused).toContain(words)
  }
  expect(client.handIn).toHaveBeenCalledTimes(5)
})

it('says a refused turn was not the person\'s own, never that another account is in use, and to retry after they speak', async () => {
  const cwd = await workspace()
  // `elsewhere` is also a Bot's relayed report or a subagent's session; `null` is a turn DS Bot could not place.
  for (const who of ['elsewhere', null] as const) {
    const { ctx, client, ask } = await setup({ who })
    const refused = text(await run(ctx, refine, cwd))
    expect(refused, String(who)).toContain('"state":"refused"')
    expect(refused).toContain('"reason":"user_initiated_required"')
    expect(refused).toContain('"retry":"after_user_message"')
    expect(refused).toContain('团队 Bot 转来的回报')
    expect(refused).toContain('账号和权限没有问题')
    expect(refused).toContain('什么都没交')
    expect(refused).not.toContain('不是这个账号本人')
    expect(ask).not.toHaveBeenCalled()
    expect(client.handIn).not.toHaveBeenCalled()
  }
  // The person's own turn is unaffected, so the retry the refusal asks for goes through.
  const { ctx, client } = await setup({ who: 'owner' })
  expect(text(await run(ctx, refine, cwd))).toContain('"state":"done"')
  expect(client.handIn).toHaveBeenCalledTimes(1)
})

it('sends nothing without a yes, and nothing for a chat app, someone else, or where nobody can be asked', async () => {
  const cwd = await workspace()
  const declined = await setup({ answer: { go: false, reason: '没有得到确认。' } })
  expect(text(await run(declined.ctx, carded, cwd))).toContain('not-confirmed')
  expect(declined.client.handIn).not.toHaveBeenCalled()
  for (const who of ['chat', 'elsewhere'] as const) {
    const { ctx, client, ask } = await setup({ who })
    expect(text(await run(ctx, refine, cwd))).toContain('refused')
    expect(ask).not.toHaveBeenCalled()
    expect(client.handIn).not.toHaveBeenCalled()
  }
  // Feedback 24f4d397: a chat app's refusal says how the person goes on in Muse without redoing the prepared files.
  const chat = await setup({ who: 'chat' })
  expect(text(await run(chat.ctx, refine, cwd))).toContain('准备好的分集文件留在工作目录里，不用重做；请用户到 Muse 里这个 Bot 自己的私聊说一声交稿')
})

it('reads only files inside the working folder, and refuses what the library would refuse before asking', async () => {
  const cwd = await workspace()
  const outside = await mkdtemp(join(tmpdir(), 'muse-hand-in-outside-'))
  directories.push(outside)
  await writeFile(join(outside, 'secret.md'), '外面的')
  await symlink(join(outside, 'secret.md'), join(cwd, 'link.md'))
  await writeFile(join(cwd, 'empty.md'), '  \n')
  await writeFile(join(cwd, 'leftover.md'), '第1集\n1-1 门口 日 外\n▲门开了。\nEOF\n')
  const { ctx, client, ask } = await setup()
  const cases: Record<string, unknown>[] = [
    { ...refine, episodes: [{ order: 1, file: join(outside, 'secret.md') }] },
    { ...refine, episodes: [{ order: 1, file: 'link.md' }] },
    { ...refine, episodes: [{ order: 1, file: '../x.md' }] },
    { ...refine, episodes: [{ order: 1, file: '没有.md' }] },
    { ...refine, episodes: [{ order: 1, file: 'empty.md' }] },
    { ...refine, episodes: [{ order: 1, file: 'leftover.md' }] },
    { ...refine, episodes: [{ order: 1, file: '精修' }] },
    { ...refine, episodes: [{ order: 1, file: '精修/第1集.md' }, { order: 1, file: '精修/第2集.md' }] },
    { ...refine, episodes: [] },
    { ...refine, title: ' ' },
    { title: '回来', source: 'shell', episodes: [{ order: 1, file: '精修/第1集.md' }] },
    { title: '回来', source: 'douyin_video', episodes: [{ order: 1, file: '精修/第1集.md' }] },
    { ...refine, method: '换梗,改编' },
    { ...refine, tags: { genre: ['甜宠,萌宝'] } },
    { ...refine, tags: { custom: Array.from({ length: 13 }, (_, index) => `标${index}`) } },
  ]
  for (const args of cases) expect(text(await run(ctx, args, cwd)), JSON.stringify(args)).toMatch(/refused|failed|"isError":true/)
  expect(text(await run(ctx, { ...refine, episodes: [{ order: 1, file: 'leftover.md' }] }, cwd))).toContain('第4行（heredoc 标记）「EOF」')
  expect(text(await run(ctx, refine))).toContain('workspace-required')
  expect(ask).not.toHaveBeenCalled()
  expect(client.handIn).not.toHaveBeenCalled()
})

it('words the library\'s refusals for the person', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  for (const [error, words] of [
    [new MuseConsoleError('conflict', 'claimed_by_other'), '别人认领了'],
    [new MuseConsoleError('conflict', 'final_locked'), '已经定稿'],
    [new MuseConsoleError('conflict', 'claim_row_not_moved'), '可以原样再交一次'],
    [new MuseConsoleError('not-found', 'parent_not_found'), 'parent 写的剧本'],
    [new MuseConsoleError('invalid', 'invalid_episodes'), '字段不对'],
    [new MuseConsoleError('timeout'), '先用 muse_console_read'],
  ] as const) {
    client.handIn.mockRejectedValueOnce(error)
    const outcome = text(await run(ctx, refine, cwd))
    expect(outcome).toContain('"state":"failed"')
    expect(outcome).toContain(words)
  }
})

it('takes audience and genre as written, and offers the usual audiences as examples', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const description = ctx.tools.schemas().find(tool => tool.name === 'muse_script_hand_in')?.description ?? ''
  expect(description).toContain('熟龄女性·家庭婚姻')
  await run(ctx, { ...refine, tags: { audience: ['熟龄女性·家庭婚姻', '小镇青年'], genre: ['年代逆袭'] } }, cwd)
  expect(client.handIn.mock.calls[0]![0].tags).toEqual({ audience: ['熟龄女性·家庭婚姻', '小镇青年'], genre: ['年代逆袭'] })
  // 上线平台, 授权 and the 甲–戊 groups are no longer handed in: the schema refuses them.
  expect(text(await run(ctx, { ...refine, tags: { release: 'hongguo' } }, cwd))).toMatch(/"isError":true|refused/u)
  expect(client.handIn).toHaveBeenCalledTimes(1)
})

it('hands a new script\'s draft in without a card, on the account\'s own turns and schedules only', async () => {
  const cwd = await workspace()
  for (const who of ['owner', 'own-schedule', 'account'] as const) {
    const { ctx, client, ask } = await setup({ who })
    const outcome = await run(ctx, refine, cwd)
    expect(text(outcome)).toContain('"confirmed":"draft-without-card"')
    expect(text(outcome)).toContain('没有弹卡')
    expect(ask).not.toHaveBeenCalled()
    expect(client.handIn.mock.calls[0]![0]).toMatchObject({ status: 'checking', method: 'refine', bot: '精修1', parent: { scriptId: 7, version: 2 } })
  }
  // A new version of a script in the library replaces what it shows as current, so it asks even as a draft.
  const version = await setup({ who: 'account', answer: { go: false, reason: '没有人能点卡。' } })
  expect(text(await run(version.ctx, { ...refine, scriptId: 41 }, cwd))).toContain('not-confirmed')
  const approved = await setup({ who: 'owner' })
  const added = await run(approved.ctx, { ...refine, scriptId: 41 }, cwd)
  expect(text(added)).toContain('"status":"checking","confirmed":"card"')
  expect(version.ask).toHaveBeenCalledTimes(1)
  expect(version.client.handIn).not.toHaveBeenCalled()
  // A chat app's turn and someone else's hand in nothing, draft or not.
  for (const who of ['chat', 'elsewhere'] as const) {
    const { ctx, client } = await setup({ who })
    expect(text(await run(ctx, refine, cwd))).toContain('refused')
    expect(client.handIn).not.toHaveBeenCalled()
  }
})

it('hands a draft in without a card from the account’s own Bot room', async () => {
  const cwd = await workspace()
  const { ctx, client, ask } = await setup({ who: 'room' })
  expect(text(await run(ctx, refine, cwd))).toContain('"confirmed":"draft-without-card"')
  expect(ask).not.toHaveBeenCalled()
  expect(client.handIn).toHaveBeenCalledTimes(1)
})

it('hands in files from a configured folder outside the working folder, and from nowhere else', async () => {
  const cwd = await workspace()
  const shared = await mkdtemp(join(tmpdir(), 'muse-hand-in-shared-'))
  const beside = await mkdtemp(join(tmpdir(), 'muse-hand-in-beside-'))
  directories.push(shared, beside)
  await mkdir(join(shared, '小说转剧本'))
  await writeFile(join(shared, '小说转剧本', '第1集.md'), '# 第1集\n\n场1 日 内 书房\n林一：到了。\n')
  await writeFile(join(beside, '第1集.md'), '外面的')
  await symlink(join(shared, '小说转剧本', '第1集.md'), join(cwd, 'shared.md'))
  const { ctx, client } = await setup({ options: { roots: [shared] } })
  // The tool says which folders it reads from.
  expect(ctx.tools.schemas()[0]?.description).toContain(`${shared} 里的也能交（写绝对路径）`)
  const from = (file: string) => ({ ...refine, episodes: [{ order: 1, file }] })
  expect(text(await run(ctx, from(join(shared, '小说转剧本', '第1集.md')), cwd))).toContain('"state":"done"')
  // A link in the working folder counts where it leads, which is inside the configured folder.
  expect(text(await run(ctx, from('shared.md'), cwd))).toContain('"state":"done"')
  expect(client.handIn.mock.calls.map(([body]) => body.episodes[0]?.content)).toEqual(['# 第1集\n\n场1 日 内 书房\n林一：到了。\n', '# 第1集\n\n场1 日 内 书房\n林一：到了。\n'])
  const refused = text(await run(ctx, from(join(beside, '第1集.md')), cwd))
  expect(refused).toContain(`只能交当前工作目录和 ${shared} 里的文件。`)
  // The configured folder itself is not a file.
  expect(text(await run(ctx, from(shared), cwd))).toContain('"state":"refused"')
  expect(client.handIn).toHaveBeenCalledTimes(2)
  // A configured folder that is gone refuses every hand-in, saying which one.
  const gone = join(beside, '没有')
  const missing = await setup({ options: { roots: [gone] } })
  expect(text(await run(missing.ctx, refine, cwd))).toContain(`交稿目录 ${gone} 找不到了`)
  expect(missing.client.handIn).not.toHaveBeenCalled()
})

/** The console's made-up 考题 fingerprint vectors, also read by the knowledge base's write check. */
interface ExamFixture { cases: Array<{ text: string }>; document: unknown }
const EXAM = JSON.parse(readFileSync(new URL('../../../../services/muse-console/fixtures/exam-guard.json', import.meta.url), 'utf8')) as ExamFixture
const HELD_NAME = '星河尽头的约定'
const HELD_ID = 'hongguo:7400000000000000001'

/** The Host's exam check over a fingerprint file, recording what each check was about and what the Host log got. */
async function examCheckOf(written: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'muse-hand-in-exam-'))
  directories.push(dir)
  const fingerprints = join(dir, 'exam-guard.json')
  if (written) await writeFile(fingerprints, JSON.stringify(EXAM.document))
  const host = new Context()
  contexts.push(host)
  const info = vi.spyOn(host.logger, 'info').mockImplementation(() => undefined)
  const warn = vi.spyOn(host.logger, 'warn').mockImplementation(() => undefined)
  const check = createExamTextCheck(host, fingerprints)
  const places: string[] = []
  const examCheck: ExamTextCheck = (value, where) => { places.push(where ?? ''); return check(value, where) }
  return { examCheck, places, info, warn }
}

it('checks each episode file\'s whole text and then the fields sent beside them, and hands in what reaches nothing', async () => {
  const cwd = await workspace()
  const exam = await examCheckOf(true)
  const { ctx, client } = await setup({ options: { roots: [], examCheck: exam.examCheck } })
  expect(text(await run(ctx, carded, cwd))).toContain('"state":"done"')
  expect(exam.places).toEqual(['muse_script_hand_in 精修/第1集.md', 'muse_script_hand_in 精修/第2集.md', 'muse_script_hand_in fields'])
  expect(client.handIn).toHaveBeenCalledOnce()
})

it('hands in nothing when one episode file reaches a held exam entry, before any card and naming nothing about it', async () => {
  const cwd = await workspace()
  await writeFile(join(cwd, '精修', '第3集.md'), `# 第3集\n\n${EXAM.cases[0]!.text}\n`)
  const exam = await examCheckOf(true)
  const { ctx, client, ask } = await setup({ options: { roots: [], examCheck: exam.examCheck } })
  const three = [...refine.episodes, { order: 3, file: '精修/第3集.md' }]
  for (const call of [{ ...carded, episodes: three }, { title: '回来', source: 'original', episodes: three }]) {
    const refused = text(await run(ctx, call, cwd))
    expect(refused).toContain(EXAM_REFUSAL + '什么都没交。')
    expect(refused).not.toContain('第3集')
  }
  // Neither the final script's card nor the console saw any of it, the draft that needs no card included.
  expect(ask).not.toHaveBeenCalled()
  expect(client.handIn).not.toHaveBeenCalled()
  // The check logs which file reached an entry, never the text.
  const logged = exam.info.mock.calls.map(([line]) => String(line)).join('\n')
  expect(logged).toContain('muse_script_hand_in 精修/第3集.md')
  expect(logged).not.toContain(EXAM.cases[0]!.text.slice(0, 12))
})

it('hands in nothing when the title, the original drama or its id names a held exam', async () => {
  const cwd = await workspace()
  const exam = await examCheckOf(true)
  const { ctx, client } = await setup({ options: { roots: [], examCheck: exam.examCheck } })
  const one = [{ order: 1, file: '精修/第1集.md' }]
  const calls = [
    { title: `${HELD_NAME}（精修）`, source: 'original', episodes: one },
    { title: '回来', source: 'hongguo_video', work: { workId: 'hongguo:1', title: HELD_NAME }, episodes: one },
    { title: '回来', source: 'hongguo_video', work: { workId: HELD_ID }, episodes: one },
  ]
  for (const call of calls) expect(text(await run(ctx, call, cwd))).toContain(EXAM_REFUSAL)
  expect(client.handIn).not.toHaveBeenCalled()
})

it('hands in as before while the fingerprint file is missing', async () => {
  const cwd = await workspace()
  const exam = await examCheckOf(false)
  const { ctx, client } = await setup({ options: { roots: [], examCheck: exam.examCheck } })
  expect(text(await run(ctx, { title: HELD_NAME, source: 'original', episodes: [{ order: 1, file: '精修/第1集.md' }] }, cwd))).toContain('"state":"done"')
  expect(client.handIn).toHaveBeenCalledOnce()
  expect(exam.warn).toHaveBeenCalledOnce()
})
