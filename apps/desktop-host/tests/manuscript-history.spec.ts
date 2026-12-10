/** The revision record over real files: who wrote each line, what Muse changed of the user's, and how it goes back. */
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { Context } from '@deepseek-ai/cordis'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import * as RevisionPlugin from '../src/manuscript-revisions.ts'
import { Config } from '../src/manuscript-revisions.ts'
import { ManuscriptHistoryActions } from '../src/manuscript-history-tool.ts'
import { readWordBody, wordBodyXml } from '../src/manuscript-word.ts'
import { LocalFileSystem } from '../../../packages/fs/fs-local/src/index.ts'

const roots: string[] = [], contexts: Context[] = []
const signal = new AbortController().signal

const handLine = '阿青：钱我有，命我也有，你挑一个。'
const draft = ['第1集', '阿青：我出双倍的价钱。', '掌柜：成交。', '▲她转身就走。', '阿青：别忘了你欠我的。'].join('\n')
const returned = ['第1集', handLine, '掌柜：成交。', '▲她把剪子拍在柜上。', '阿青：别忘了你欠我的。'].join('\n')
const polished = returned.replace(handLine, '阿青：我有钱。')

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-history-'))); roots.push(root)
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Llm); await ctx.plugin(Sessions); await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt); await ctx.plugin(Tools)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: root }).await()
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] }).await()
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('收到。')]))
  const agent = await ctx.agentLoop.create(SessionId('history-test'), { provider: 'mock', model: 'mock' }, { cwd: root })
  const config = Config({}), actions = new ManuscriptHistoryActions(config)
  const write = (name: string, content: string | Uint8Array) => writeFile(join(root, name), content)
  const run = (args: Record<string, unknown>) => actions.request(args, agent, signal)
  const deliver = (name: string) => actions.delivered(root, [name], agent, signal)
  const blame = async (path: string, onlyUser = false) => z.object({ shown: z.array(z.object({ by: z.string(), text: z.string() })) })
    .parse(JSON.parse(await run({ action: 'blame', path, only_user: onlyUser }))).shown
  /** Muse delivers a draft and the user sends back an edited copy under another name. */
  const roundTrip = async () => {
    await write('v1.md', draft)
    await deliver('v1.md')
    await write('编辑改过的.md', returned)
    return run({ action: 'receive', path: '编辑改过的.md' })
  }
  return { root, ctx, agent, config, actions, write, run, deliver, blame, roundTrip }
}

it('reads a renamed return as the next version and says who wrote every line', async () => {
  const f = await fixture()
  const received = await f.roundTrip()
  expect(received).toContain(`用户：${handLine}`)
  expect(received).toContain('Muse：阿青：我出双倍的价钱。')
  expect((await f.blame('编辑改过的.md')).map(line => [line.by, line.text])).toEqual([
    ['Muse', '第1集'], ['用户', handLine], ['Muse', '掌柜：成交。'], ['用户', '▲她把剪子拍在柜上。'], ['Muse', '阿青：别忘了你欠我的。']])
  const log = await f.run({ action: 'log', path: '编辑改过的.md' })
  expect(log).toContain('"how":"交付"')
  expect(log).toContain('"how":"用户交回"')
})

it('reports a delivery that rewrites the user’s line, and gives the edit that puts it back', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.write('v3.md', polished)
  const delivered = await f.deliver('v3.md')
  expect(delivered.report).toContain(`用户：${handLine}`)
  expect(delivered.report).toContain('Muse：阿青：我有钱。')
  expect(await f.run({ action: 'diff', path: 'v3.md' })).toContain('"user_lines_changed":1')
  const restore = z.object({ file_path: z.string(), old_string: z.string(), new_string: z.string() })
    .parse(JSON.parse(await f.run({ action: 'revert', path: 'v3.md', change: 1 })))
  expect(restore.file_path).toBe(join(f.root, 'v3.md'))
  const current = await readFile(restore.file_path, 'utf8')
  expect(current.split(restore.old_string)).toHaveLength(2)
  expect(current.replace(restore.old_string, restore.new_string)).toBe(returned)
})

it('credits the user only with their own edits when they worked on an older draft', async () => {
  const f = await fixture()
  await f.write('v1.md', draft)
  await f.deliver('v1.md')
  await f.write('v2.md', draft.replace('掌柜：成交。', '掌柜：行。').replace('▲她转身就走。', '▲她头也不回地走了。'))
  await f.deliver('v2.md')
  await f.write('v1.md', draft.replace('阿青：我出双倍的价钱。', handLine))
  const [changed] = await f.actions.changed(f.root, { kind: 'outside' }, signal)
  expect(changed?.changes.map(change => change.after.map(line => line.text))).toEqual([[handLine]])
  expect((await f.blame('v1.md', true)).map(line => line.text)).toEqual([handLine])
  await f.write('我改的.md', draft.replace('阿青：别忘了你欠我的。', '阿青：这笔账我记到死。'))
  await f.run({ action: 'receive', path: '我改的.md', baseline_path: 'v2.md' })
  expect((await f.blame('我改的.md', true)).map(line => line.text)).not.toContain('阿青：我出双倍的价钱。')
})

it('says nothing when a delivery keeps what the user wrote, or when the user has since accepted the change', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.write('v3.md', returned.replace('掌柜：成交。', '掌柜：行。'))
  expect((await f.deliver('v3.md')).report).toBeUndefined()
  await f.write('v4.md', polished)
  expect((await f.deliver('v4.md')).report).toContain(handLine)
  await f.run({ action: 'receive', path: 'v4.md' })
  await f.write('v5.md', polished.replace('掌柜：成交。', '掌柜：行吧。'))
  expect((await f.deliver('v5.md')).report).toBeUndefined()
})

it('records a Word return by its tracked changes, leaving Muse’s own unanswered ones as Muse’s', async () => {
  const f = await fixture()
  await f.write('v1.md', draft)
  await f.deliver('v1.md')
  const paragraph = (inner: string) => `<w:p>${inner}</w:p>`
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`
  const body = paragraph(run('第1集'))
    + paragraph(run('阿青：我出') + '<w:del w:author="王编"><w:r><w:delText>双倍</w:delText></w:r></w:del>'
      + `<w:ins w:author="王编">${run('三倍')}</w:ins>` + run('的价钱。'))
    + paragraph(run('掌柜：成交。')) + paragraph(run('▲她转身就走。'))
    + paragraph(`<w:ins w:author="Muse">${run('▲两人当场击掌为定。')}</w:ins>`) + paragraph(run('阿青：别忘了你欠我的。'))
  await f.write('返稿.docx', zipSync({ 'word/document.xml': strToU8(`<w:document xmlns:w="urn:test"><w:body>${body}</w:body></w:document>`) }))
  const received = await f.run({ action: 'receive', path: '返稿.docx' })
  expect(received).toContain('"author":"王编"')
  expect(received).not.toContain('"author":"Muse"')
  expect(await f.blame('返稿.docx', true)).toEqual([expect.objectContaining({ by: '用户（王编）', text: '阿青：我出三倍的价钱。' })])
})

it('watches both files when the same text is delivered under two names', async () => {
  const f = await fixture()
  await f.write('定稿.md', draft)
  await f.write('定稿.txt', draft)
  await f.deliver('定稿.md')
  await f.deliver('定稿.txt')
  await f.write('定稿.txt', draft.replace('阿青：我出双倍的价钱。', handLine))
  const changed = await f.actions.changed(f.root, { kind: 'outside' }, signal)
  expect(changed.map(file => file.path)).toEqual([join(f.root, '定稿.txt')])
  expect((await f.blame('定稿.txt', true)).map(line => line.text)).toEqual([handLine])
})

it('keeps a line the user’s when it turns up in a differently built file', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.write('总稿.md', ['全剧总稿', '人物小传', '阿青，当铺学徒。', '第2集', '▲天亮了。', '第3集', handLine, '▲雨停了。'].join('\n'))
  await f.deliver('总稿.md')
  expect((await f.blame('总稿.md', true)).map(line => line.text)).toEqual([handLine])
})

it('writes Muse’s changes into a Word file the user can accept or reject, without overwriting one', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.write('v3.md', polished)
  const exported = z.object({ path: z.string(), changed_paragraphs: z.number() })
  const first = exported.parse(JSON.parse(await f.run({ action: 'export', path: 'v3.md' })))
  expect(first.path).toBe(join(f.root, 'v3（修订版）.docx'))
  expect(first.changed_paragraphs).toBe(1)
  const word = readWordBody(wordBodyXml(await readFile(first.path)))
  expect(word.text).toBe(polished)
  expect(word.original).toBe(returned)
  expect(new Set(word.revisions.map(revision => revision.author))).toEqual(new Set(['Muse']))
  expect(exported.parse(JSON.parse(await f.run({ action: 'export', path: 'v3.md' }))).path).toBe(join(f.root, 'v3（修订版）2.docx'))
  await expect(f.run({ action: 'export', path: 'v3.md', output_path: '../outside.docx' })).rejects.toThrow('MANUSCRIPT_HISTORY_OUTPUT')
})

it('starts from the ledger an earlier version kept, with the lines it remembered as the user’s', async () => {
  const f = await fixture()
  await mkdir(join(f.root, '.muse', 'manuscript-revisions'), { recursive: true })
  await writeFile(join(f.root, '.muse', 'manuscript-revisions', 'ledger.json'), JSON.stringify({ version: 1, reviews: {},
    baselines: [{ path: join(f.root, 'v1.md'), text: returned, sha256: '0'.repeat(64), session: 'old' }],
    userEdits: { old: { lines: [{ episode: 1, text: handLine }], finalized: [], dropped: 0 } } }))
  await f.write('v1.md', returned)
  expect((await f.blame('v1.md', true)).map(line => line.text)).toEqual([handLine])
  await f.write('v2.md', polished)
  expect((await f.deliver('v2.md')).report).toContain(handLine)
})

it('refuses to describe a file it has no record of', async () => {
  const f = await fixture()
  await f.write('新稿.md', draft)
  await expect(f.run({ action: 'log', path: '新稿.md' })).rejects.toThrow('MANUSCRIPT_HISTORY_NONE')
})

/** Run a stand-in tool of this Session whose body makes `change`, through the executor and its post-execute hooks. */
async function toolRan(f: Awaited<ReturnType<typeof fixture>>, name: string, change: () => Promise<void>) {
  const off = f.ctx.tools.register(defineTool({ name, description: `Test ${name}.`, parameters: {},
    output: { schema: { type: 'object', properties: {}, additionalProperties: true }, render: () => [{ type: 'text', text: 'ran' }] },
    execute: async () => { await change(); return {} },
  }))
  try {
    const result = await executeModelToolFixture(f.ctx, { name, arguments: {}, callId: ToolCallId(`own-${name}`), agent: f.agent, signal })
    expect(result.isError).toBe(false)
  } finally { off() }
}

async function userTurn(f: Awaited<ReturnType<typeof fixture>>, text: string, turn: number) {
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const modelSelection = f.agent.model.current()
  if (modelSelection === undefined) throw new Error('Manuscript fixture did not configure its model selection')
  const result = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', {
    messages: [message], turn, step: 1, signal, modelSelection,
  }, async () => ({ kind: 'enter' as const, messages: [message] }))
  if (result.kind !== 'enter') throw Error('Expected admitted step')
  return JSON.stringify(result.messages.slice(1))
}

it('tells the model once what was changed outside its tools, and takes its own command’s writes as its own', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.write('v1.md', draft)
  await f.deliver('v1.md')
  const byMuse = draft.replace('掌柜：成交。', '掌柜：行。')
  await toolRan(f, 'bash', () => f.write('v1.md', byMuse))
  expect(await userTurn(f, '继续吧。', 1)).not.toContain('在 Muse 之外被改过')
  await f.write('v1.md', byMuse.replace('阿青：我出双倍的价钱。', handLine))
  const notice = await userTurn(f, '再看看。', 2)
  expect(notice).toContain('在 Muse 之外被改过')
  expect(notice).toContain(handLine)
  expect(await userTurn(f, '好的。', 3)).not.toContain('在 Muse 之外被改过')
  expect((await f.blame('v1.md', true)).map(line => line.text)).toEqual([handLine])
})

it('hands the model what it rewrote of the user’s after it presents the draft, once', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.write('v3.md', polished)
  f.ctx.tools.register(defineTool({ name: 'present', description: 'Test present.',
    parameters: { files: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
      properties: { path: { type: 'string', required: true } } } } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: () => Promise.resolve('ok'),
  }))
  const present = async (call: string) => JSON.stringify(await executeModelToolFixture(f.ctx, { signal, agent: f.agent,
    callId: ToolCallId(call), name: 'present', arguments: { files: [{ path: 'v3.md' }] } }))
  const first = await present('present-1')
  expect(first).toContain('交付稿和你改过的地方有出入')
  expect(first).toContain(handLine)
  expect(await present('present-2')).not.toContain(handLine)
})
