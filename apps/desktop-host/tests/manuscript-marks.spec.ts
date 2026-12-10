/** The marks over real files: whose each line is, what a read shows, and what a write that changes the user's says. */
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { afterEach, expect, it } from 'vitest'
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
import { ManuscriptMarks } from '../src/manuscript-marks.ts'
import LocalAttachments from '../../../packages/attachment/attachment-local/src/index.ts'
import { LocalFileSystem } from '../../../packages/fs/fs-local/src/index.ts'

const roots: string[] = [], contexts: Context[] = []
const signal = new AbortController().signal

const handLine = '阿青：钱我有，命我也有，你挑一个。'
const handAction = '▲她把剪子拍在柜上。'
const draft = ['第1集', '阿青：我出双倍的价钱。', '掌柜：成交。', '▲她转身就走。', '阿青：别忘了你欠我的。'].join('\n')
const returned = ['第1集', handLine, '掌柜：成交。', handAction, '阿青：别忘了你欠我的。'].join('\n')
const polished = returned.replace(handLine, '阿青：我有钱。')

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function folder() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-marks-')))
  roots.push(root)
  return root
}

async function fixture() {
  const root = await folder()
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Llm); await ctx.plugin(Sessions); await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt); await ctx.plugin(Tools)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: root }).await()
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] }).await()
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('收到。')]))
  const agent = await ctx.agentLoop.create(SessionId('marks-test'), { provider: 'mock', model: 'mock' }, { cwd: root })
  const config = Config({}), marks = new ManuscriptMarks(config)
  const write = (name: string, content: string | Uint8Array) => writeFile(join(root, name), content)
  const deliver = (name: string) => marks.delivered(root, [name], agent, signal)
  const read = (name: string) => marks.marks(root, join(root, name), signal)
  /** Muse delivers a draft and the user sends back an edited copy under another name. */
  const roundTrip = async () => {
    await write('v1.md', draft)
    await deliver('v1.md')
    await write('编辑改过的.md', returned)
    return marks.received(root, join(root, '编辑改过的.md'), signal)
  }
  return { root, ctx, agent, config, marks, write, deliver, read, roundTrip }
}

it('takes a renamed copy the user sends back, and shows which lines are theirs when it is read', async () => {
  const f = await fixture()
  const note = await f.roundTrip()
  expect(note).toContain(`原「阿青：我出双倍的价钱。」→ 现「${handLine}」`)
  expect(note).toContain(handAction)
  expect(note).not.toContain('掌柜：成交。')
  expect(await f.read('编辑改过的.md')).toContain('第 2、4 行是用户亲手写的')
  expect(await f.marks.marks(f.root, join(f.root, '编辑改过的.md'), signal, new Set([3, 4]))).toContain('第 4 行是用户亲手写的')
  expect(await f.marks.marks(f.root, join(f.root, '编辑改过的.md'), signal, new Set([1, 3]))).toBeUndefined()
})

it('shows the same marks to another conversation, wherever it opens the file from', async () => {
  const f = await fixture()
  await f.roundTrip()
  const fresh = new ManuscriptMarks(f.config)
  expect(await fresh.marks(f.root, join(f.root, '编辑改过的.md'), signal)).toContain('第 2、4 行')
  const elsewhere = await folder()
  expect(await fresh.marks(elsewhere, join(f.root, '编辑改过的.md'), signal)).toContain('第 2、4 行')
  // A copy that is not on record still shows the wording the user is known to have written.
  await f.write('摘出来的.md', ['别的内容。', handLine].join('\n'))
  expect(await fresh.marks(f.root, join(f.root, '摘出来的.md'), signal)).toContain('第 2 行是用户亲手写的')
})

it('says which of the user’s lines a write changed, and stays quiet about the rest', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.write('编辑改过的.md', returned.replace('掌柜：成交。', '掌柜：行。'))
  expect(await f.marks.wrote(f.root, '编辑改过的.md', f.agent, signal)).toBeUndefined()
  await f.write('第三稿.md', polished.replace('掌柜：成交。', '掌柜：行。'))
  const note = await f.marks.wrote(f.root, '第三稿.md', f.agent, signal)
  expect(note).toContain(`原「${handLine}」→ 现「阿青：我有钱。」`)
  expect(note).toContain('保留还是改回由你定')
  expect(note).not.toContain(handAction)
  // The earlier text is kept where the note says, so putting the line back needs no other tool.
  const previous = /改之前的全文：(?<path>[^）]+)）/u.exec(note ?? '')?.groups?.path
  expect(await readFile(previous ?? '', 'utf8')).toContain(handLine)
})

it('credits the user only with their own edits when they worked on an older draft', async () => {
  const f = await fixture()
  await f.write('v1.md', draft)
  await f.deliver('v1.md')
  await f.write('v2.md', draft.replace('掌柜：成交。', '掌柜：行。').replace('▲她转身就走。', '▲她头也不回地走了。'))
  await f.deliver('v2.md')
  await f.write('我改的.md', draft.replace('阿青：我出双倍的价钱。', handLine))
  const note = await f.marks.received(f.root, join(f.root, '我改的.md'), signal)
  expect(note).toContain(handLine)
  expect(note).not.toContain('掌柜')
  expect(await f.read('我改的.md')).toContain('第 2 行是用户亲手写的')
})

it('leaves a file that is no copy of anything alone, and an unchanged copy unmarked', async () => {
  const f = await fixture()
  await f.write('v1.md', draft)
  await f.deliver('v1.md')
  await f.write('别的剧.md', ['第1集', '▲海边。', '老船长：起锚。', '水手：风太大了。'].join('\n'))
  expect(await f.marks.received(f.root, join(f.root, '别的剧.md'), signal)).toBeUndefined()
  await f.write('原样发回.md', draft)
  expect(await f.marks.received(f.root, join(f.root, '原样发回.md'), signal)).toBeUndefined()
  expect(await f.read('原样发回.md')).toBeUndefined()
})

it('takes a draft the user hands over first as theirs from top to bottom', async () => {
  const f = await fixture()
  await f.write('A版.md', returned)
  const path = join(f.root, 'A版.md')
  // A file only named in passing, with nothing to compare it with, is not claimed for anyone.
  expect(await f.marks.received(f.root, path, signal)).toBeUndefined()
  expect(await f.marks.received(f.root, path, signal, true)).toContain('是用户给的原稿，整篇是用户写的')
  expect(await f.marks.received(f.root, path, signal, true)).toBeUndefined()
  expect(await f.read('A版.md')).toContain('这份是用户给的原稿，整篇是用户写的')
  await f.write('复制出来的.md', returned)
  expect(await f.read('复制出来的.md')).toContain('整篇是用户写的')
  await f.write('B版.md', polished)
  expect(await f.marks.wrote(f.root, 'B版.md', f.agent, signal)).toContain(`原「${handLine}」→ 现「阿青：我有钱。」`)
  expect(await f.read('B版.md')).toContain('第 1、3–5 行是用户亲手写的')
  expect((await f.deliver('B版.md')).report).toContain(handLine)
})

it('reads a Word return by its tracked changes and keeps the editor’s name on the line', async () => {
  const f = await fixture()
  const paragraph = (inner: string) => `<w:p>${inner}</w:p>`
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`
  const body = paragraph(run('第1集'))
    + paragraph(run('阿青：我出') + '<w:del w:author="王编"><w:r><w:delText>双倍</w:delText></w:r></w:del>'
      + `<w:ins w:author="王编">${run('三倍')}</w:ins>` + run('的价钱。'))
    + paragraph(run('掌柜：成交。'))
  await f.write('返稿.docx', zipSync({ 'word/document.xml': strToU8(`<w:document xmlns:w="urn:test"><w:body>${body}</w:body></w:document>`) }))
  // Nothing was delivered first: the file's own revisions say what is the editor's.
  const note = await f.marks.received(f.root, join(f.root, '返稿.docx'), signal)
  expect(note).toContain('王编删掉了「双倍」')
  expect(note).toContain('王编新增「三倍」')
  expect(await f.read('返稿.docx')).toContain('第 2 行是用户（王编）亲手写的')
})

it('reports a delivery that rewrites the user’s line, until the user has accepted it', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.write('v3.md', returned.replace('掌柜：成交。', '掌柜：行。'))
  expect((await f.deliver('v3.md')).report).toBeUndefined()
  await f.write('v4.md', polished)
  expect((await f.deliver('v4.md')).report).toContain(handLine)
  await f.write('我看过了.md', polished)
  await f.marks.received(f.root, join(f.root, '我看过了.md'), signal)
  await f.write('v5.md', polished.replace('掌柜：成交。', '掌柜：行吧。'))
  expect((await f.deliver('v5.md')).report).toBeUndefined()
})

it('watches both files when the same text is delivered under two names', async () => {
  const f = await fixture()
  await f.write('定稿.md', draft)
  await f.write('定稿.txt', draft)
  await f.deliver('定稿.md')
  await f.deliver('定稿.txt')
  await f.write('定稿.txt', draft.replace('阿青：我出双倍的价钱。', handLine))
  const changed = await f.marks.changed(f.root, { kind: 'outside' }, signal)
  expect(changed.map(file => file.path)).toEqual([join(f.root, '定稿.txt')])
  expect(await f.read('定稿.txt')).toContain('第 2 行')
})

it('keeps a line the user’s when it turns up in a differently built file', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.write('总稿.md', ['全剧总稿', '人物小传', '阿青，当铺学徒。', '第2集', '▲天亮了。', '第3集', handLine, '▲雨停了。'].join('\n'))
  await f.deliver('总稿.md')
  expect(await f.read('总稿.md')).toContain('第 7 行是用户亲手写的')
})

it('starts from the ledger an earlier version kept, with the lines it remembered as the user’s', async () => {
  const f = await fixture()
  await mkdir(join(f.root, '.muse', 'manuscript-revisions'), { recursive: true })
  await writeFile(join(f.root, '.muse', 'manuscript-revisions', 'ledger.json'), JSON.stringify({ version: 1, reviews: {},
    baselines: [{ path: join(f.root, 'v1.md'), text: returned, sha256: '0'.repeat(64), session: 'old' }],
    userEdits: { old: { lines: [{ episode: 1, text: handLine }], finalized: [], dropped: 0 } } }))
  await f.write('v1.md', returned)
  expect(await f.read('v1.md')).toContain('第 2 行是用户亲手写的')
  await f.write('v2.md', polished)
  expect((await f.deliver('v2.md')).report).toContain(handLine)
})

/** Run a stand-in tool of this Session whose body makes `change`, through the executor and its post-execute hooks. */
async function toolRan(f: Awaited<ReturnType<typeof fixture>>, name: string, value: Record<string, unknown>,
  change: () => Promise<void> = () => Promise.resolve()) {
  const off = f.ctx.tools.register(defineTool({ name, description: `Test ${name}.`, parameters: {},
    output: { schema: { type: 'object', properties: {}, additionalProperties: true }, render: () => [{ type: 'text', text: 'ran' }] },
    execute: async () => { await change(); return value as Record<string, never> },
  }))
  try {
    const result = await executeModelToolFixture(f.ctx, { name, arguments: {}, callId: ToolCallId(`own-${name}`), agent: f.agent, signal })
    expect(result.isError).toBe(false)
    return JSON.stringify(result.content)
  } finally { off() }
}

async function userTurn(f: Awaited<ReturnType<typeof fixture>>, text: string, turn: number, attached?: { name: string; text: string }) {
  const files = attached === undefined ? [] : [{ type: 'file' as const,
    attachment: await f.ctx.attachments.saveFile({ name: attached.name, data: Buffer.from(attached.text) }) }]
  const message = createUserMessage({ source: { kind: 'user' }, content: [...files, { type: 'text', text }] })
  const modelSelection = f.agent.model.current()
  if (modelSelection === undefined) throw new Error('Manuscript fixture did not configure its model selection')
  const result = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', {
    messages: [message], turn, step: 1, signal, modelSelection,
  }, async () => ({ kind: 'enter' as const, messages: [message] }))
  if (result.kind !== 'enter') throw Error('Expected admitted step')
  return JSON.stringify(result.messages.slice(1))
}

it('adds the marks to a read result and the warning to the result of the write that changed a marked line', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.ctx.plugin(RevisionPlugin, f.config)
  const path = join(f.root, '编辑改过的.md')
  const opened = await toolRan(f, 'read', { path, lines: [{ number: 1 }, { number: 2 }] })
  expect(opened).toContain('第 2 行是用户亲手写的')
  const edited = await toolRan(f, 'edit', { path }, () => f.write('编辑改过的.md', polished))
  expect(edited).toContain('这次写入动了用户亲手写的地方')
  expect(edited).toContain(handLine)
})

it('catches a shell command that changed the user’s line', async () => {
  const f = await fixture()
  await f.roundTrip()
  await f.ctx.plugin(RevisionPlugin, f.config)
  const ran = await toolRan(f, 'bash', {}, () => f.write('编辑改过的.md', polished))
  expect(ran).toContain('这次写入动了用户亲手写的地方')
  expect(ran).toContain(handLine)
})

it('tells the model once what the user changed outside, and nothing about its own writes', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.write('v1.md', draft)
  await f.deliver('v1.md')
  const byMuse = draft.replace('掌柜：成交。', '掌柜：行。')
  await toolRan(f, 'bash', {}, () => f.write('v1.md', byMuse))
  expect(await userTurn(f, '继续吧。', 1)).not.toContain('稿件记号')
  await f.write('v1.md', byMuse.replace('阿青：我出双倍的价钱。', handLine))
  const notice = await userTurn(f, '再看看。', 2)
  expect(notice).toContain('用户在外面改过这些稿子')
  expect(notice).toContain(handLine)
  expect(await userTurn(f, '好的。', 3)).not.toContain('稿件记号')
})

it('compares a copy the user saved under a new name as soon as they mention it', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.write('v1.md', draft)
  await f.deliver('v1.md')
  await f.write('我改好的.md', returned)
  const notice = await userTurn(f, '我改好了，看一下我改好的.md 接着写。', 1)
  expect(notice).toContain('用户交回了 我改好的.md')
  expect(notice).toContain(handLine)
})

it('takes an attached file as the user’s draft, and a later attached copy as their edits to what they were given', async () => {
  const f = await fixture()
  await f.ctx.plugin(LocalAttachments, { dshHome: await folder() })
  await f.ctx.plugin(RevisionPlugin, f.config)
  const first = await userTurn(f, '帮我顺一下。', 1, { name: 'A版.md', text: draft })
  expect(first).toContain('A版.md 是用户给的原稿，整篇是用户写的')
  await f.write('顺过的.md', draft.replace('掌柜：成交。', '掌柜：行。'))
  await f.deliver('顺过的.md')
  const second = await userTurn(f, '我又改了。', 2, { name: '顺过的-我改.md', text: returned.replace('掌柜：成交。', '掌柜：行。') })
  expect(second).toContain('用户交回了 顺过的-我改.md')
  expect(second).toContain(handLine)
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
  expect(first).toContain('这次交付的稿子改动了用户亲手写的地方')
  expect(first).toContain(handLine)
  expect(await present('present-2')).not.toContain(handLine)
})
