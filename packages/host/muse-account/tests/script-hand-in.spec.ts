/** `muse_script_hand_in`: the episodes come from workspace files; every turn hands in, and the reviews are told as reminders. */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import * as fileOps from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConsoleError } from '../src/console.ts'
import type { MuseConsoleClient } from '../src/console.ts'
import { createExamTextCheck, type ExamTextCheck } from '../src/knowledge-guard.ts'
import { EXAM_REFUSAL, mountMuseScriptHandIn, type ScriptHandInOptions } from '../src/script-hand-in.ts'
import type { ScriptFileReview, ScriptReviewEvidence } from '../src/script-hand-in.ts'

vi.mock('node:fs/promises', { spy: true })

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

/** Every file reviewed over its whole text, unless a test names the gaps or the partly read files by file name. */
const reviewedAll = (gaps: Record<string, ScriptFileReview['gap']> = {}, partial: readonly string[] = []) =>
  vi.fn(async (_exec: unknown, paths: readonly string[]): Promise<ScriptFileReview[]> => paths.map((path) => {
    const gap = Object.entries(gaps).find(([name]) => path.endsWith(name))?.[1]
    return gap === undefined ? { path, reviewed: true, whole: !partial.some(name => path.endsWith(name)) } : { path, reviewed: false, gap }
  }))

interface Setup {
  /** The review lookup the desktop manuscript tools provide; `null` provides none. */
  reviews?: ReturnType<typeof reviewedAll> | null
  /** Folders and the exam check the Host gives the tool. */
  options?: ScriptHandInOptions
}
async function setup({ reviews = reviewedAll(), options = { roots: [] } }: Setup = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const client = { handIn: vi.fn<MuseConsoleClient['handIn']>(async () => ({ id: 41, version: 1, created: true,
    kind: 'refine', parent: { scriptId: 7, version: 2, inferred: false }, claimed: false })) }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    if (reviews !== null) scope.provide('museScriptReview', { reviewedFiles: reviews } satisfies ScriptReviewEvidence as never)
    mountMuseScriptHandIn(scope, client as never, options)
  } })
  await fiber.await()
  return { ctx, client, fiber, reviews }
}

const run = (ctx: Context, args: Record<string, unknown>, cwd?: string, signal = new AbortController().signal) =>
  executeToolFixture(ctx, { name: 'muse_script_hand_in', callId: ToolCallId('hand-in'), signal, arguments: args,
    ...cwd === undefined ? {} : { agent: { session: { id: 'S1', header: { cwd } } } } as never })
/** The Session starts its next turn, as the loop's own event tells the tool. */
const nextTurn = (ctx: Context, turn: number) => { ctx.emit('session/event', { id: 'S1' } as never, { type: 'turn/start', data: { turn } } as never) }
const text = (value: unknown) => JSON.stringify(value)
const refine = {
  title: '回来', method: 'refine', parent: { scriptId: 7, version: 2 }, bot: '精修1',
  episodes: [{ order: 1, file: '精修/第1集.md' }, { order: 2, file: '精修/第2集.md', title: '走' }], tags: { genre: ['都市'], audience: [] },
}

it('registers the tool and removes it on unload', async () => {
  const { ctx, fiber } = await setup()
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['muse_script_hand_in'])
  const tool = ctx.tools.get('muse_script_hand_in')
  expect(tool?.presentCall?.({ check: true })).toMatchObject({ title: '问交稿的复核情况' })
  expect(tool?.presentCall?.({ title: '回来' })).toMatchObject({ title: '回来' })
  expect(tool?.presentCall?.({})).toMatchObject({ title: '交稿' })
  await fiber.dispose()
  expect(ctx.tools.schemas()).toEqual([])
})

/** A final script: the case that always asks the person on a card first. */
const carded = { ...refine, final: true }

it('sends exactly the files\' text, with no card, and says a final script is locked', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const outcome = text(await run(ctx, carded, cwd))
  expect(outcome).toContain('"state":"done"')
  expect(outcome).toContain('"status":"final"')
  expect(outcome).toContain('#41 第 1 版')
  expect(outcome).toContain('已定稿。定稿以后这本剧本被锁住，不能再加版本')
  expect(outcome).toContain('组长、管理员或主人撤回')
  expect(outcome).not.toContain('confirmed')
  expect(client.handIn).toHaveBeenCalledWith({
    title: '回来', method: 'refine', status: 'final', bot: '精修1', parent: { scriptId: 7, version: 2 }, tags: { genre: ['都市'], audience: [] },
    episodes: [{ order: 1, content: '# 第1集\n\n场1 日 内 客厅\n林一：回来了。\n' }, { order: 2, title: '走', content: '# 第2集\n\n场1 夜 外 街口\n林一：走吧。\n' }],
  })
  const draft = text(await run(ctx, refine, cwd))
  expect(draft).toContain('"status":"checking"')
  expect(draft).toContain('状态待查')
  expect(draft).not.toContain('已定稿')
})

it('takes numbered files as a folder, a file name with the number in it and a range, and sends the same episodes', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const plain = { title: '回来', source: 'original' }
  const ranged = await run(ctx, { ...plain, episode_files: { dir: '精修', pattern: '第{n}集.md', from: 1, to: 2 } }, cwd)
  expect(text(ranged)).toContain('"state":"done"')
  // The same hand-in in the same turn would only get the earlier receipt back, so the next one starts a new turn.
  nextTurn(ctx, 2)
  await run(ctx, { ...plain, episodes: [{ order: 1, file: '精修/第1集.md' }, { order: 2, file: '精修/第2集.md' }] }, cwd)
  expect(client.handIn.mock.calls[0]![0]).toEqual(client.handIn.mock.calls[1]![0])
  expect(client.handIn.mock.calls[0]![0].episodes.map((episode: { order: number }) => episode.order)).toEqual([1, 2])
  // One episode out of a longer range, and the check asks about the same files.
  await run(ctx, { ...plain, episode_files: { dir: '精修', pattern: '第{n}集.md', from: 2, to: 2 } }, cwd)
  expect(client.handIn.mock.calls[2]![0].episodes.map((episode: { order: number }) => episode.order)).toEqual([2])
  const checked = text(await run(ctx, { check: true, episode_files: { dir: '精修', pattern: '第{n}集.md', from: 1, to: 2 } }, cwd))
  expect(checked).toContain('"state":"checked"')
  expect(checked).not.toContain('"problem"')
})

it('refuses a range that is not one, a file name without the number, and episodes written both ways, handing in nothing', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const plain = { title: '回来', source: 'original' }
  const files = { dir: '精修', pattern: '第{n}集.md', from: 1, to: 2 }
  for (const [extra, words] of [
    [{ episode_files: { ...files, pattern: '第1集.md' } }, '{n}'],
    [{ episode_files: { ...files, pattern: '子/第{n}集.md' } }, '不带目录'],
    [{ episode_files: { ...files, from: 3, to: 2 } }, 'from 不大于 to'],
    [{ episode_files: { ...files, from: 0 } }, '从 1 起'],
    [{ episode_files: { ...files, to: 2001 } }, '最多 2000 集'],
    [{ episode_files: files, episodes: [{ order: 1, file: '精修/第1集.md' }] }, '写一个就够'],
  ] as const) {
    const refused = text(await run(ctx, { ...plain, ...extra }, cwd))
    expect(refused).toContain('"state":"refused"')
    expect(refused).toContain(words)
    expect(refused).toContain('什么都没交')
  }
  expect(client.handIn).not.toHaveBeenCalled()
})

it('names the expanded file and, when its folder is not there, the folder, so a typo in the folder name shows', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const plain = { title: '回来', source: 'original' }
  const folder = text(await run(ctx, { ...plain, episode_files: { dir: '精修組', pattern: '第{n}集.md', from: 1, to: 2 } }, cwd))
  expect(folder).toContain('找不到第 1 集的文件')
  expect(folder).toContain('精修組')
  expect(folder).toContain('目录 精修組 不存在，检查目录名')
  const padded = (await run(ctx, { ...plain, episode_files: { dir: '精修', pattern: '第{nn}集.md', from: 1, to: 2 } }, cwd)).value
  expect(padded).toEqual({ state: 'refused', guidance: `找不到第 1 集的文件 ${join('精修', '第01集.md')}。什么都没交。` })
  expect(client.handIn).not.toHaveBeenCalled()
})

it('says where each kind of script came from, and refuses one that does not, telling Muse to ask the person', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const one = [{ order: 1, file: '精修/第1集.md' }]
  // A transcription names the data-station drama; the platform comes from the source.
  await run(ctx, { title: '回来', source: 'hongguo_video', work: { workId: 'hongguo:123', title: '回来' }, episodes: one, final: true }, cwd)
  expect(client.handIn.mock.calls[0]![0]).toMatchObject({ source: 'hongguo_video', work: { platform: 'hongguo', workId: 'hongguo:123', title: '回来' } })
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

it('reads only files inside the working folder, and refuses what the library would refuse before sending', async () => {
  const cwd = await workspace()
  const outside = await mkdtemp(join(tmpdir(), 'muse-hand-in-outside-'))
  directories.push(outside)
  await writeFile(join(outside, 'secret.md'), '外面的')
  await symlink(join(outside, 'secret.md'), join(cwd, 'link.md'))
  await writeFile(join(cwd, 'empty.md'), '  \n')
  await writeFile(join(cwd, 'leftover.md'), '第1集\n1-1 门口 日 外\n▲门开了。\nEOF\n')
  const { ctx, client } = await setup()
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
    [new MuseConsoleError('unavailable', 'unknown_reply'), '现在连不上管理台，稍后再交'],
    [new MuseConsoleError('timeout'), '先用 muse_console_read'],
  ] as const) {
    client.handIn.mockRejectedValueOnce(error)
    const outcome = text(await run(ctx, refine, cwd))
    expect(outcome).toContain('"state":"failed"')
    expect(outcome).toContain(words)
  }
})

it('reports the lineage and version returned by the library without adding an absent Bot', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  client.handIn.mockResolvedValueOnce({ id: 41, version: 3, created: false,
    lineage: { source: 'original', method: 'refine' }, parent: { scriptId: 7, version: 2, inferred: true } })
  const receipt = await run(ctx, { scriptId: 41, title: '回来', bot: '', scope: 'whole', episodes: refine.episodes }, cwd)
  expect(receipt.value).toMatchObject({ state: 'done', scriptId: 41, version: 3, created: false, source: 'original', method: 'refine',
    parent: { scriptId: 7, version: 2, inferred: true } })
  expect(text(receipt)).toContain('管理台按原剧推测的')
  expect(text(receipt)).toContain('新的一版')
  expect(client.handIn.mock.calls[0]?.[0]).not.toHaveProperty('bot')

  client.handIn.mockResolvedValueOnce({ id: 42, version: 1, created: true, parent: null })
  expect((await run(ctx, { source: 'original', title: '独立原稿', episodes: refine.episodes }, cwd)).value)
    .toMatchObject({ state: 'done', scriptId: 42, parent: null })
  client.handIn.mockRejectedValueOnce(new Error('Private gateway message'))
  const failed = await run(ctx, { ...refine, scriptId: 41 }, cwd)
  expect(failed.value).toMatchObject({ state: 'failed', code: 'unavailable' })
  expect(text(failed)).not.toContain('Private gateway message')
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

it('hands in on every turn: the tool does not look at who asked, and shows no card', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  // Nothing about the turn is provided to it at all; a schedule, a subagent, a chat app and the person look the same.
  for (const args of [refine, { ...refine, scriptId: 41 }, carded]) {
    expect(text(await run(ctx, args, cwd))).toContain('"state":"done"')
  }
  expect(client.handIn).toHaveBeenCalledTimes(3)
  expect(client.handIn.mock.calls.map(([body]) => [body.scriptId, body.status])).toEqual([[undefined, 'checking'], [41, 'checking'], [undefined, 'final']])
})

it('reminds, and still sends, when a file has no review, naming the episodes and what to do', async () => {
  const cwd = await workspace()
  const { ctx, client, reviews } = await setup({ reviews: reviewedAll({ '第1集.md': 'missing', '第2集.md': 'stale' }) })
  const outcome = text(await run(ctx, refine, cwd))
  expect(outcome).toContain('"state":"done"')
  expect(outcome).toContain('隔离评审（continuity）核过：没有；没有有效复核：第 1 集（没复核过）、第 2 集（复核后改过）')
  expect(outcome).toContain('先补核再交。提醒没消掉还要交的，要请主编（或派活的人）看过提醒、在对话里明说可以交，写稿的自己不能替主编点头；主编自己交，也要先过一遍隔离复核')
  expect(client.handIn).toHaveBeenCalledTimes(1)
  // The lookup gets the files' absolute paths inside the working folder, one per episode, in the order given.
  const paths = reviews!.mock.calls[0]![1]
  expect(paths.map(path => path.slice(path.indexOf('精修')))).toEqual([join('精修', '第1集.md'), join('精修', '第2集.md')])
  expect(paths.every(isAbsolute)).toBe(true)
  // Every file reviewed: nothing to remind of.
  const clean = await setup()
  const sent = text(await run(clean.ctx, refine, cwd))
  expect(sent).toContain('"reminders":[]')
  expect(sent).not.toContain('提醒')
})

it('reminds what a final script lacks, and still sends it', async () => {
  const cwd = await workspace()
  const reminded = async (reviews: ReturnType<typeof reviewedAll> | null, args: Record<string, unknown>, words: string[]) => {
    const f = await setup({ reviews })
    const outcome = text(await run(f.ctx, args, cwd))
    expect(outcome).toContain('"state":"done"')
    expect(outcome).toContain('"status":"final"')
    for (const word of words) expect(outcome, word).toContain(word)
    expect(f.client.handIn).toHaveBeenCalledTimes(1)
  }
  // Reviews that read only part of a file, a part of the script, and episodes with a hole.
  await reminded(reviewedAll({}, ['第2集.md']), carded, ['定稿：第 2 集只做了局部复核', '要对整个文件复核'])
  await reminded(reviewedAll(), { ...carded, scope: 'episodes' }, ['定稿：这次没有交整部'])
  await reminded(reviewedAll(), { ...carded, episodes: [carded.episodes[0]!, { order: 3, file: '精修/第2集.md' }] }, ['定稿：集号不连续，缺第 2 集'])
  // No lookup at all: it says so instead of saying nothing.
  await reminded(null, carded, ['这里查不到分集文件的复核记录', '自己确认每一集都用 continuity 复核过'])
  // A final script that meets every term carries no reminder.
  const ok = await setup()
  expect(text(await run(ok.ctx, carded, cwd))).toContain('"reminders":[]')
})

it('answers a check with the same reminders, sends nothing, and needs no title', async () => {
  const cwd = await workspace()
  const gapped = await setup({ reviews: reviewedAll({ '第1集.md': 'missing' }, ['第2集.md']) })
  const draft = await run(gapped.ctx, { check: true, episodes: refine.episodes }, cwd)
  expect(draft.value).toMatchObject({ state: 'checked', reminders: ['隔离评审（continuity）核过：第 2 集；没有有效复核：第 1 集（没复核过）'], review: { isolated: [2], without: [1] } })
  expect((draft.value as { guidance: string }).guidance).toContain('这次只问了，什么都没交')
  const final = await run(gapped.ctx, { check: true, final: true, episodes: refine.episodes }, cwd)
  expect((final.value as { reminders: string[] }).reminders).toEqual(['隔离评审（continuity）核过：第 2 集；没有有效复核：第 1 集（没复核过）', '定稿：第 2 集只做了局部复核（跨集接缝、重复情节或一段行），要对整个文件复核'])
  const clean = await setup()
  expect((await run(clean.ctx, { check: true, episodes: refine.episodes }, cwd)).value).toMatchObject({ reminders: [], guidance: '每一集都有有效的复核。这次只问了，什么都没交。' })
  // Without episodes it states the rules; without a working folder it says so; a missing file is named.
  expect((await run(clean.ctx, { check: true }, cwd)).value).toMatchObject({ state: 'checked', reminders: [] })
  expect((await run(clean.ctx, { check: true })).value).toMatchObject({ state: 'checked', code: 'workspace-required' })
  const missing = await run(clean.ctx, { check: true, episodes: [{ order: 1, file: '精修/没有.md' }] }, cwd)
  expect(missing.value).toMatchObject({ problem: '找不到第 1 集的文件 精修/没有.md。' })
  const none = await setup({ reviews: null })
  expect((await run(none.ctx, { check: true, episodes: refine.episodes }, cwd)).value).toMatchObject({ reminders: [expect.stringContaining('这里查不到分集文件的复核记录')] })
  expect(clean.client.handIn).not.toHaveBeenCalled()
  expect(gapped.client.handIn).not.toHaveBeenCalled()
})

it('distinguishes invalid episode input and unavailable review from a completed hand-in check', async () => {
  const cwd = await workspace()
  const reviews = reviewedAll()
  const { ctx, client } = await setup({ reviews })
  const invalid = await run(ctx, { check: true, episode_files: { dir: ' ', pattern: '第{n}集.md', from: 1, to: 2 } }, cwd)
  expect(invalid.value).toMatchObject({ state: 'checked' })
  expect(text(invalid.value)).toContain('episode_files 要写 dir')
  expect((await run(ctx, { check: true, episode_files: null }, cwd)).isError).toBe(true)
  const directory = await run(ctx, { check: true, episodes: [{ order: 1, file: '精修' }] }, cwd)
  expect(directory.value).toMatchObject({ state: 'checked', problem: '第 1 集的 精修 不是文件。' })
  reviews.mockRejectedValueOnce(new Error('Review service failed'))
  const broken = await run(ctx, { check: true, episodes: refine.episodes }, cwd)
  expect(broken.isError).toBe(true)
  expect(text(broken)).toContain('Review service failed')
  expect(client.handIn).not.toHaveBeenCalled()
})

it('refuses missing workspace files, unsupported fields and oversized submissions before contacting the library', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const missing = await run(ctx, refine, join(cwd, 'no-workspace'))
  expect(text(missing)).toContain('当前对话的工作目录找不到了')
  const unsupported = await run(ctx, { ...refine, method: '', source: 'mystery' }, cwd)
  expect(unsupported.isError).toBe(true)
  const nonText = await run(ctx, { ...refine, tags: { genre: [42] } }, cwd)
  expect(nonText.isError).toBe(true)
  await truncate(join(cwd, '精修', '第1集.md'), 7 * 1024 * 1024 + 1)
  expect(text(await run(ctx, refine, cwd))).toContain('一次最多交 7 MB 的正文')
  expect(client.handIn).not.toHaveBeenCalled()
})

it('reports a vanished file and keeps unexpected read failures out of a submitted receipt', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const target = await realpath(join(cwd, '精修', '第1集.md'))
  const actual = await vi.importActual<typeof fileOps>('node:fs/promises')
  const stat = vi.spyOn(fileOps, 'stat').mockImplementation(async (...args) => {
    if (args[0] === target) throw Object.assign(new Error('Fixture file disappeared'), { code: 'ENOENT' })
    return await actual.stat(...args)
  })
  try {
    expect(text(await run(ctx, refine, cwd))).toContain('不是文件')
  } finally {
    stat.mockRestore()
  }
  const read = vi.spyOn(fileOps, 'readFile').mockImplementation(async (...args) => {
    if (args[0] === target) throw new Error('Fixture file is no longer readable')
    return await actual.readFile(...args)
  })
  try {
    expect((await run(ctx, refine, cwd)).isError).toBe(true)
  } finally {
    read.mockRestore()
  }
  expect(client.handIn).not.toHaveBeenCalled()
})

it('reports only requested episodes and treats an omitted review as missing', async () => {
  const cwd = await workspace()
  const reviews = vi.fn(async (_exec: unknown, paths: readonly string[]): Promise<ScriptFileReview[]> => [
    { path: paths[0]!, reviewed: true, whole: true },
    { path: join(cwd, '精修', '其他项目.md'), reviewed: false },
  ])
  const { ctx, client } = await setup({ reviews })

  const result = (await run(ctx, { check: true, episodes: refine.episodes }, cwd)).value
  expect(result).toMatchObject({ state: 'checked', review: { isolated: [1], without: [2] } })
  expect(text(result)).toContain('第 2 集')
  expect(text(result)).not.toContain('第 0 集')
  expect(client.handIn).not.toHaveBeenCalled()
})

it('keeps every unreviewed episode in the receipt and summarizes the reminder', async () => {
  const cwd = await workspace()
  const episodes = Array.from({ length: 13 }, (_, index) => ({ order: index + 1, file: `第${index + 1}集.md` }))
  await Promise.all(episodes.map(episode => writeFile(join(cwd, episode.file), '场1 林一：回来了。')))
  const reviews = reviewedAll().mockImplementationOnce(async (_exec, paths) => paths
    .map(path => ({ path, reviewed: false })))
  const { ctx, client } = await setup({ reviews })
  const check = await run(ctx, { check: true, episodes }, cwd)
  expect(check.value).toMatchObject({ state: 'checked', review: { isolated: [], without: episodes.map(episode => episode.order) } })
  expect(text(check.value)).toContain('等 13 集')
  expect(text(check.value)).not.toContain('第 0 集')
  expect(client.handIn).not.toHaveBeenCalled()
})

it('stops before writing to the library when cancellation arrives during the review lookup', async () => {
  const cwd = await workspace()
  const controller = new AbortController()
  const reviews = reviewedAll().mockImplementationOnce(async (_exec, paths) => {
    controller.abort()
    return paths.map(path => ({ path, reviewed: true, whole: true }))
  })
  const { ctx, client } = await setup({ reviews })
  const cancelled = await run(ctx, refine, cwd, controller.signal)
  expect(cancelled.isError).toBe(true)
  expect(reviews).toHaveBeenCalledOnce()
  expect(client.handIn).not.toHaveBeenCalled()
})

it('still refuses a hand-in that names no title, and writes the rules hard in the tool\'s description', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  const refused = await run(ctx, { source: 'original', episodes: [{ order: 1, file: '精修/第1集.md' }] }, cwd)
  expect(text(refused)).toContain('剧名要 1–200 字')
  expect(client.handIn).not.toHaveBeenCalled()
  const tool = ctx.tools.get('muse_script_hand_in')
  const description = tool?.description ?? ''
  for (const words of ['交稿前每一集都要先用 continuity 复核过', '定稿（final:true）要整部一起交，集号从 1 起连续，每一集都对整个文件复核过', '定稿以后这本剧本被锁住',
    '组长、管理员或主人撤回', '这个工具不拦你，什么轮次都能交', 'reminders', '哪几集是隔离评审（continuity）核过的、哪几集没有',
    '写稿的自己不能替主编点头；主编自己交，也要先过一遍隔离复核', 'allowedBy', '同一轮里同样的新剧本', 'check:true']) {
    expect(description, words).toContain(words)
  }
  // The turns it used to name are gone from it.
  for (const gone of ['哪些轮次能交', '弹一张卡', '子代理开的会话']) expect(description, gone).not.toContain(gone)
  expect(text(tool?.parameters)).toContain('"check"')
})

it('answers the same new script again in one turn with the first receipt, and tells a different one it makes one more', async () => {
  const cwd = await workspace()
  const { ctx, client } = await setup()
  nextTurn(ctx, 1)
  const first = text(await run(ctx, refine, cwd))
  expect(first).toContain('"state":"done"')
  expect(first).not.toContain('一本')
  ctx.emit('session/event', { id: 'S1' } as never, { type: 'model/selection', data: { provider: 'studio', model: 'writer' } } as never)
  // The same title, status and files: the first receipt, and the console is not asked again.
  const again = text(await run(ctx, refine, cwd))
  expect(again).toContain('"deduplicated":true')
  expect(again).toContain('"scriptId":41')
  expect(again).toContain('这一轮已经交过同样的稿：#41「回来」第 1 版，没有再交')
  expect(client.handIn).toHaveBeenCalledTimes(1)
  // Another title, other files, or the same files as a final script go in, with a reminder that the turn already made one.
  const other = text(await run(ctx, { ...refine, title: '回来了' }, cwd))
  expect(other).toContain('"state":"done"')
  expect(other).toContain('这一轮已经交过 #41「回来」第 1 版，再交会多一本')
  expect(text(await run(ctx, carded, cwd))).toContain('这一轮已经交过 #41「回来」第 1 版、#41「回来了」第 1 版，再交会多一本')
  await writeFile(join(cwd, '精修', '第2集.md'), '# 第2集\n\n改过的\n')
  expect(text(await run(ctx, refine, cwd))).toContain('再交会多一本')
  expect(client.handIn).toHaveBeenCalledTimes(4)
  // A new version of a library script is not counted: the console takes it by content.
  const version = text(await run(ctx, { ...refine, scriptId: 41 }, cwd))
  expect(version).not.toContain('再交会多一本')
  expect(text(await run(ctx, { ...refine, scriptId: 41 }, cwd))).not.toContain('deduplicated')
  // The next turn starts afresh.
  nextTurn(ctx, 2)
  const next = text(await run(ctx, refine, cwd))
  expect(next).not.toContain('deduplicated')
  expect(next).not.toContain('再交会多一本')
})

it('keeps the reminders and who allowed the hand-in with the version, and sends none when there is nothing to remind of', async () => {
  const cwd = await workspace()
  const gapped = await setup({ reviews: reviewedAll({ '第2集.md': 'missing' }) })
  await run(gapped.ctx, { ...refine, allowedBy: '番茄主编' }, cwd)
  expect(gapped.client.handIn.mock.calls[0]![0]).toMatchObject({
    allowedBy: '番茄主编', reminders: ['隔离评审（continuity）核过：第 1 集；没有有效复核：第 2 集（没复核过）'],
  })
  // Reminders without a name go in as they are; a long name and long reminders are cut.
  await run(gapped.ctx, { ...refine, title: '再来一本', allowedBy: 'x'.repeat(300) }, cwd)
  expect(gapped.client.handIn.mock.calls[1]![0].allowedBy).toHaveLength(100)
  await run(gapped.ctx, { ...refine, title: '又一本' }, cwd)
  expect(gapped.client.handIn.mock.calls[2]![0]).not.toHaveProperty('allowedBy')
  expect(gapped.client.handIn.mock.calls[2]![0]).toHaveProperty('reminders')
  const clean = await setup()
  await run(clean.ctx, { ...refine, allowedBy: '番茄主编' }, cwd)
  expect(clean.client.handIn.mock.calls[0]![0]).not.toHaveProperty('reminders')
  expect(clean.client.handIn.mock.calls[0]![0]).not.toHaveProperty('allowedBy')
})

it('says which episodes the isolated review covers in short spans', async () => {
  const cwd = await workspace()
  for (const index of [3, 4, 5, 6]) await writeFile(join(cwd, '精修', `第${index}集.md`), `# 第${index}集\n\n场1 日 内\n甲：好。\n`)
  const f = await setup({ reviews: reviewedAll({ '第4集.md': 'stale', '第6集.md': 'issues' }) })
  const episodes = [1, 2, 3, 4, 5, 6].map(order => ({ order, file: `精修/第${order}集.md` }))
  const outcome = text(await run(f.ctx, { check: true, episodes }, cwd))
  expect(outcome).toContain('隔离评审（continuity）核过：第 1–3、5 集；没有有效复核：第 4 集（复核后改过）、第 6 集（复核有没解决的问题）')
  expect(outcome).toContain('"review":{"isolated":[1,2,3,5],"without":[4,6]}')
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
  // A link in the working folder counts where it leads, which is inside the configured folder. The same script in the
  // same turn would answer the first receipt, so the second hand-in is the next turn's.
  nextTurn(ctx, 2)
  expect(text(await run(ctx, from('shared.md'), cwd))).toContain('"state":"done"')
  expect(client.handIn.mock.calls.map(([body]) => body.episodes[0]?.content)).toEqual(['# 第1集\n\n场1 日 内 书房\n林一：到了。\n', '# 第1集\n\n场1 日 内 书房\n林一：到了。\n'])
  const refused = (await run(ctx, from(join(beside, '第1集.md')), cwd)).value
  expect(refused).toMatchObject({ state: 'refused', guidance: `只能交当前工作目录和 ${shared} 里的文件。什么都没交。` })
  // The configured folder itself is not a file.
  expect(text(await run(ctx, from(shared), cwd))).toContain('"state":"refused"')
  expect(client.handIn).toHaveBeenCalledTimes(2)
  // A configured folder that is gone refuses every hand-in, saying which one.
  const gone = join(beside, '没有')
  const missing = await setup({ options: { roots: [gone] } })
  const missingRoot = (await run(missing.ctx, refine, cwd)).value
  expect(missingRoot).toMatchObject({ state: 'refused', guidance: `交稿目录 ${gone} 找不到了，请告诉管理员。什么都没交。` })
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
  expect(exam.places).toEqual([
    `muse_script_hand_in ${join('精修', '第1集.md')}`,
    `muse_script_hand_in ${join('精修', '第2集.md')}`,
    'muse_script_hand_in fields',
  ])
  expect(client.handIn).toHaveBeenCalledOnce()
})

it('hands in nothing when one episode file reaches a held exam entry, before anything is sent and naming nothing about it', async () => {
  const cwd = await workspace()
  await writeFile(join(cwd, '精修', '第3集.md'), `# 第3集\n\n${EXAM.cases[0]!.text}\n`)
  const exam = await examCheckOf(true)
  const { ctx, client } = await setup({ options: { roots: [], examCheck: exam.examCheck } })
  const three = [...refine.episodes, { order: 3, file: '精修/第3集.md' }]
  for (const call of [{ ...carded, episodes: three }, { title: '回来', source: 'original', episodes: three }]) {
    const refused = text(await run(ctx, call, cwd))
    expect(refused).toContain(EXAM_REFUSAL + '什么都没交。')
    expect(refused).not.toContain('第3集')
  }
  // The console saw none of it, whether the script was final or a draft.
  expect(client.handIn).not.toHaveBeenCalled()
  // The check logs which file reached an entry, never the text.
  const logged = exam.info.mock.calls.map(([line]) => String(line)).join('\n')
  expect(logged).toContain(JSON.stringify(`muse_script_hand_in ${join('精修', '第3集.md')}`))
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
