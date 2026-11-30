/** `muse_script_hand_in`: the episodes come from workspace files, the person sees one card, and nothing is sent without a yes. */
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
import { mountMuseScriptHandIn } from '../src/script-hand-in.ts'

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

interface Setup { who?: ConsoleAsker; answer?: { go: true } | { go: false; reason: string } }
async function setup({ who = 'owner', answer = { go: true } }: Setup = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const client = { handIn: vi.fn(async (_body: MuseScriptHandIn) => ({ id: 41, version: 1, created: true, kind: 'refine', parent: { scriptId: 7, version: 2, inferred: false }, claimed: false })) }
  type AskRequest = { exec: unknown; tool: string; reason: string; nothing: string }
  const ask = vi.fn<(request: AskRequest) => Promise<typeof answer>>(async () => answer)
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    scope.provide('museSpend', { ask, whoAsked: () => who } as never)
    mountMuseScriptHandIn(scope, client as never)
  } })
  await fiber.await()
  return { ctx, client, ask, fiber }
}

const run = (ctx: Context, args: Record<string, unknown>, cwd?: string) =>
  executeToolFixture(ctx, { name: 'muse_script_hand_in', callId: ToolCallId('hand-in'), signal: new AbortController().signal, arguments: args,
    ...cwd === undefined ? {} : { agent: { session: { header: { cwd } } } } as never })
const text = (value: unknown) => JSON.stringify(value)
const refine = {
  title: '回来', kind: 'refine', parent: { scriptId: 7, version: 2 }, drama: { title: '回来', platform: 'hongguo', workId: 'hongguo:123' }, bot: '精修1',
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
  expect(card).toContain('出处：精修；原剧：回来 · hongguo · hongguo:123')
  expect(card).toContain('从剧本库 #7 第 2 版改来')
  expect(card).toContain('2 集（第 1–2 集）')
  expect(card).toContain('状态：定稿（定了就锁住，要改得先撤回）；做的 Bot：精修1')
  expect(card).toContain('标签：题材：都市')
  expect(client.handIn).toHaveBeenCalledWith({
    title: '回来', kind: 'refine', status: 'final', bot: '精修1', parent: { scriptId: 7, version: 2 },
    drama: { title: '回来', platform: 'hongguo', workId: 'hongguo:123' }, tags: { genre: ['都市'], audience: [] },
    episodes: [{ order: 1, content: '# 第1集\n\n场1 日 内 客厅\n林一：回来了。\n' }, { order: 2, title: '走', content: '# 第2集\n\n场1 夜 外 街口\n林一：走吧。\n' }],
  })
})

it('sends final only when asked for, and says on the card that a derived script has no known parent', async () => {
  const cwd = await workspace()
  const { ctx, client, ask } = await setup()
  await run(ctx, { title: '换个梗', kind: 'swap', final: true, drama: { workId: 'hongguo:9' }, episodes: [{ order: 1, file: '精修/第1集.md' }] }, cwd)
  expect(ask.mock.calls[0]![0].reason).toContain('管理台按原剧找最新的转写或正版，标「推测」')
  expect(ask.mock.calls[0]![0].reason).toContain('状态：定稿')
  expect(client.handIn.mock.calls[0]![0].status).toBe('final')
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
})

it('reads only files inside the working folder, and refuses what the library would refuse before asking', async () => {
  const cwd = await workspace()
  const outside = await mkdtemp(join(tmpdir(), 'muse-hand-in-outside-'))
  directories.push(outside)
  await writeFile(join(outside, 'secret.md'), '外面的')
  await symlink(join(outside, 'secret.md'), join(cwd, 'link.md'))
  await writeFile(join(cwd, 'empty.md'), '  \n')
  const { ctx, client, ask } = await setup()
  const cases: Record<string, unknown>[] = [
    { ...refine, episodes: [{ order: 1, file: join(outside, 'secret.md') }] },
    { ...refine, episodes: [{ order: 1, file: 'link.md' }] },
    { ...refine, episodes: [{ order: 1, file: '../x.md' }] },
    { ...refine, episodes: [{ order: 1, file: '没有.md' }] },
    { ...refine, episodes: [{ order: 1, file: 'empty.md' }] },
    { ...refine, episodes: [{ order: 1, file: '精修' }] },
    { ...refine, episodes: [{ order: 1, file: '精修/第1集.md' }, { order: 1, file: '精修/第2集.md' }] },
    { ...refine, episodes: [] },
    { ...refine, title: ' ' },
    { ...refine, kind: 'shell' },
    { ...refine, kind: 'transcribe', drama: undefined },
    { ...refine, tags: { genre: ['甜宠,萌宝'] } },
    { ...refine, tags: { custom: Array.from({ length: 13 }, (_, index) => `标${index}`) } },
  ]
  for (const args of cases) expect(text(await run(ctx, args, cwd)), JSON.stringify(args)).toMatch(/refused|failed|"isError":true/)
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

it('carries 上线平台 and 授权 as one value each, shows them on the card, and refuses a value the library would not take', async () => {
  const cwd = await workspace()
  const { ctx, client, ask } = await setup()
  const fanqie = { title: '归来', kind: 'adapt', drama: { title: '归来', platform: 'fanqie', workId: 'fanqie:7276384138653862966' },
    episodes: [{ order: 1, file: '精修/第1集.md' }], tags: { genre: ['都市'], release: 'hongguo', license: 'pending' }, final: true }
  expect(text(await run(ctx, fanqie, cwd))).toContain('"state":"done"')
  expect(ask.mock.calls[0]![0].reason).toContain('上线平台：只上红果')
  expect(ask.mock.calls[0]![0].reason).toContain('授权：待办')
  expect(client.handIn.mock.calls[0]![0].tags).toEqual({ genre: ['都市'], release: 'hongguo', license: 'pending' })
  // clear empties what the library holds; a tag left out is not sent, so the library keeps it.
  await run(ctx, { ...fanqie, tags: { license: 'clear' } }, cwd)
  expect(client.handIn.mock.calls[1]![0].tags).toEqual({ license: null })
  expect(ask.mock.calls[1]![0].reason).toContain('授权：清空')
  const wrong = text(await run(ctx, { ...fanqie, tags: { release: 'douyin' } }, cwd))
  expect(text(await run(ctx, { ...fanqie, tags: { segment: '己' } }, cwd))).toMatch(/"isError":true|受众分组只能是/u)
  await run(ctx, { ...fanqie, tags: { segment: '丙' } }, cwd)
  expect(client.handIn.mock.calls[2]![0].tags).toEqual({ segment: '丙' })
  expect(ask.mock.calls[2]![0].reason).toContain('受众分组：丙')
  // The schema's own enum stops it before the tool runs; either way nothing is sent.
  expect(wrong).toMatch(/"isError":true|上线平台只能是/u)
  expect(client.handIn).toHaveBeenCalledTimes(3)
})

it('hands a new script\'s draft in without a card, on the account\'s own turns and schedules only', async () => {
  const cwd = await workspace()
  for (const who of ['owner', 'own-schedule', 'account'] as const) {
    const { ctx, client, ask } = await setup({ who })
    const outcome = await run(ctx, refine, cwd)
    expect(text(outcome)).toContain('"confirmed":"draft-without-card"')
    expect(text(outcome)).toContain('没有弹卡')
    expect(ask).not.toHaveBeenCalled()
    expect(client.handIn.mock.calls[0]![0]).toMatchObject({ status: 'checking', kind: 'refine', bot: '精修1', parent: { scriptId: 7, version: 2 } })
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
