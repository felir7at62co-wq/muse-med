/** Real returned files and tool dispatch protect user revisions across a resumed refinement. */
import assert from 'node:assert/strict'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { afterEach, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { Context } from '@deepseek-ai/cordis'
import Llm, { createUserMessage, HarnessError, ToolCallId } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import * as RevisionPlugin from '../src/manuscript-revisions.ts'
import { Config, ManuscriptRevisions } from '../src/manuscript-revisions.ts'
import { readManuscript } from '../src/manuscript-document.ts'
import { ManuscriptNotes } from '../src/manuscript-notes.ts'
import { LocalFileSystem } from '../../../packages/fs/fs-local/src/index.ts'
import * as FsPolicy from '../../../packages/fs/fs-observation-policy/src/index.ts'
import * as ToolFs from '../../../packages/fs/tool-fs/src/index.ts'

const roots: string[] = [], contexts: Context[] = []
const signal = new AbortController().signal
const baseline = '第1集\n甲：我不相信你。\n乙：我们回家。\n▲她转身。'
const returned = '第1集\n甲：证据就在这里，别再骗我。\n▲她转身。\n乙：等我说完。'

it('retains complete human constraints across a different later request and restores a logged note notice', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  const first = '修改剧本开场，第三集不要动。只删这一句的“死死”，其他位置按剧情需要判断。'
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: first }] }))
  await f.agent.whenIdle()
  const notes = new ManuscriptNotes(f.config), captured = await notes.capture(['returned.md'], f.agent, signal)
  expect(captured.documents[0]?.user_requests.map(request => request.text)).toEqual([first])
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '把第一集的解释说得更自然，保留必要动作。' }] }))
  await f.agent.whenIdle()
  expect(JSON.stringify(f.adapter.requests.at(-1)?.messages)).toContain(first)
  const refreshed = await notes.capture(['returned.md'], f.agent, signal)
  expect(refreshed.documents[0]?.user_requests.map(request => request.text)).toEqual([first, '把第一集的解释说得更自然，保留必要动作。'])
  expect(refreshed.notes_sha256).not.toBe(captured.notes_sha256)
  expect(await new ManuscriptNotes(f.config).capture(['returned.md'], f.agent, signal)).toEqual(refreshed)
  expect(await notes.read(f.agent, [join(await realpath(f.root), 'baseline.md')], signal)).toBeUndefined()
})

it('archives Word comments and their original anchors before source changes or disappearance', async () => {
  const f = await fixture(), path = join(f.root, '批注.docx')
  const bytes = zipSync({ 'word/document.xml': strToU8('<w:document xmlns:w="urn:test"><w:body><w:p><w:commentRangeStart w:id="3"/><w:r><w:t>甲：死死抓住。</w:t></w:r><w:commentRangeEnd w:id="3"/></w:p></w:body></w:document>'),
    'word/comments.xml': strToU8('<w:comments xmlns:w="urn:test"><w:comment w:id="3"><w:p><w:r><w:t>只改这里；第三集保留。</w:t></w:r></w:p></w:comment></w:comments>') })
  await writeFile(path, bytes)
  const notes = new ManuscriptNotes(f.config), saved = await notes.capture([path], f.agent, signal)
  await rm(path)
  const restored = await new ManuscriptNotes(f.config).read(f.agent, [saved.documents[0]!.snapshot_path], signal)
  expect(restored).toEqual(saved)
  expect(saved.documents[0]?.comments[0]).toMatchObject({ text: '只改这里；第三集保留。', anchor: { quote: '甲：死死抓住。', start_line: 1, end_line: 1 } })
  expect(await readFile(saved.documents[0]!.snapshot_path)).toEqual(Buffer.from(bytes))
  await writeFile(saved.documents[0]!.snapshot_path, 'broken')
  await expect(notes.read(f.agent, undefined, signal)).rejects.toThrow('VERSION_CHANGED')
})

it('does not treat tool or model text as human requirements, and keeps another Session isolated', async () => {
  const f = await fixture(), other = await f.ctx.agentLoop.create(SessionId('another-manuscript'), { provider: 'mock', model: 'mock' }, { cwd: f.root })
  f.agent.followup(createUserMessage({ source: { kind: 'muse-manuscript', form: 'notice', summary: '模型建议' }, content: [{ type: 'text', text: '模型自己的删改建议。' }] }))
  await f.agent.whenIdle()
  const notes = new ManuscriptNotes(f.config), saved = await notes.capture(['returned.md'], f.agent, signal)
  expect(saved.documents[0]?.user_requests).toEqual([])
  expect(await notes.read(other, undefined, signal)).toBeUndefined()
})

it('preserves earlier notes when a later complete request exceeds retention capacity', async () => {
  const f = await fixture(), notes = new ManuscriptNotes(Config({ maxNotes: 1 }))
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '修改剧本，第三集不动。' }] })); await f.agent.whenIdle()
  const first = await notes.capture(['returned.md'], f.agent, signal)
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '修改第一集开头。' }] })); await f.agent.whenIdle()
  await expect(notes.capture(['returned.md'], f.agent, signal)).rejects.toThrow('NOTES_LIMIT')
  expect(await notes.read(f.agent, undefined, signal)).toEqual(first)
})
it('rejects a review deadline that would overflow the Node timer into an immediate timeout', () => {
  expect(() => Config({ continuityTimeoutMs: 2 ** 31 })).toThrow()
})
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(script = [textResponse('收到。')]) {
  const root = await mkdtemp(join(tmpdir(), 'muse-manuscript-')); roots.push(root)
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Llm); await ctx.plugin(Sessions); await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt); await ctx.plugin(Tools)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: root }).await()
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] }).await()
  const adapter = new MockAdapter(script); ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('manuscript-test'), { provider: 'mock', model: 'mock' }, { cwd: root })
  await writeFile(join(root, 'baseline.md'), baseline); await writeFile(join(root, 'returned.md'), returned)
  const config = Config({}), revisions = new ManuscriptRevisions(config)
  const compare = () => revisions.request({ action: 'compare', baseline_path: 'baseline.md', revised_path: 'returned.md' }, agent, signal)
  return { root, ctx, agent, adapter, config, revisions, compare }
}

function docx(xml: string): Uint8Array {
  return zipSync({ 'word/document.xml': strToU8(xml) })
}

it('compares a real renamed Word return and retains exact text including table paragraphs and visible hyphens', async () => {
  const f = await fixture()
  const xml = '<w:document xmlns:w="urn:test"><w:body><w:p><w:r><w:t>甲：A</w:t><w:noBreakHyphen/><w:t>B&amp;C。</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格中的台词。</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
  await writeFile(join(f.root, '用户返稿.docx'), docx(xml))
  const extracted = await readManuscript('用户返稿.docx', f.root, f.config, signal)
  expect(extracted.text).toBe('甲：A‑B&C。\n表格中的台词。')
  expect(extracted.sha256).toHaveLength(64)
  expect(await f.revisions.request({ action: 'compare', baseline_path: 'baseline.md', revised_path: '用户返稿.docx' }, f.agent, signal))
    .toContain('表格中的台词。')
})

it.each([
  ['<w:p><w:r><w:txbxContent><w:p><w:r><w:t>浮动文本</w:t></w:r></w:p></w:txbxContent></w:r></w:p>', 'TEXTBOX'],
  ['<!DOCTYPE w:document [<!ENTITY example "X">]>', 'INVALID_DOCX'],
])('refuses ambiguous Word content instead of claiming complete comparison: %s', async (body, code) => {
  const f = await fixture()
  await writeFile(join(f.root, 'unsupported.docx'), docx(`<w:document xmlns:w="urn:test"><w:body>${body}</w:body></w:document>`))
  await expect(readManuscript('unsupported.docx', f.root, f.config, signal)).rejects.toThrow(code)
})

it('compares a return made with Word tracked changes as the editor left it, changes accepted', async () => {
  const f = await fixture()
  await writeFile(join(f.root, '开修订的返稿.docx'), docx('<w:document xmlns:w="urn:test"><w:body><w:p><w:r><w:t>甲：</w:t></w:r>'
    + '<w:del w:author="王编"><w:r><w:delText>原来的话。</w:delText></w:r></w:del>'
    + '<w:ins w:author="王编"><w:r><w:t>编辑改过的话。</w:t></w:r></w:ins></w:p></w:body></w:document>'))
  const result = await f.revisions.request({ action: 'compare', baseline_path: 'baseline.md', revised_path: '开修订的返稿.docx' }, f.agent, signal)
  expect(result).toContain('甲：编辑改过的话。')
  expect(result).not.toContain('甲：原来的话。')
})

it('returns exact user changes and candidate differences without preventing delivery', async () => {
  const f = await fixture()
  const comparison = await f.compare()
  expect(comparison).toContain('甲：证据就在这里，别再骗我。')
  expect(comparison).toContain('乙：我们回家。')
  expect(comparison).not.toContain('先说明具体原文并取得')
  await writeFile(join(f.root, 'candidate.md'), baseline)
  const review = z.object({ advisory: z.boolean(), differences: z.array(z.unknown()) }).parse(JSON.parse(await f.revisions.request({ action: 'review', candidate_paths: ['candidate.md'] }, f.agent, signal)))
  expect(review.advisory).toBe(true)
  expect(review.differences.length).toBeGreaterThan(0)
  await expect(f.revisions.delivered(f.root, f.agent.id, ['candidate.md'], signal)).resolves.toMatchObject({ skipped: [] })
  expect(await readFile(join(f.root, 'returned.md'), 'utf8')).toBe(returned)
})

it('reports a missing baseline without claiming an unchanged manuscript', async () => {
  const f = await fixture()
  await expect(f.revisions.request({ action: 'compare', revised_path: 'returned.md' }, f.agent, signal)).rejects.toThrow('MANUSCRIPT_BASELINE_REQUIRED')
})

it('restores actual external changes as logged context on an ordinary user message and references them while they stay in context', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  await writeFile(join(f.root, 'baseline.md'), returned)
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续吧。' }] })
  const modelSelection = f.agent.model.current()
  if (modelSelection === undefined) throw new Error('Manuscript fixture did not configure its model selection')
  const result = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', {
    messages: [message], turn: 1, step: 1, signal, modelSelection,
  }, async () => ({ kind: 'enter' as const, messages: [message] }))
  expect(result.kind).toBe('enter')
  if (result.kind !== 'enter') throw Error('Expected admitted step')
  expect(result.messages.at(-1)?.source.kind).toBe('muse-manuscript')
  expect(JSON.stringify(result.messages.at(-1))).toContain('甲：证据就在这里，别再骗我。')
  const resumed = new ManuscriptRevisions(f.config)
  expect((await resumed.refresh(f.root, f.agent.id, signal))?.text).toContain('修改者尚未确认')
  const notice = result.messages.at(-1)
  assert.ok(notice, 'The restored comparison must be a logged message')
  f.agent.session.append('user/message', notice, { surfaceOp: 'append' })
  const next = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '再看一下结尾。' }] })
  const repeated = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', {
    messages: [next], turn: 2, step: 1, signal, modelSelection,
  }, async () => ({ kind: 'enter' as const, messages: [next] }))
  if (repeated.kind !== 'enter') throw Error('Expected admitted step')
  // Nothing changed since the notice the model already has, so the turn adds no second notice.
  expect(repeated.messages).toEqual([next])
})

/** Run one user turn's pre-step through the plugin and return the messages it admits. */
async function userTurn(f: Awaited<ReturnType<typeof fixture>>, text: string, turn: number) {
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const modelSelection = f.agent.model.current()
  if (modelSelection === undefined) throw new Error('Manuscript fixture did not configure its model selection')
  const result = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', {
    messages: [message], turn, step: 1, signal, modelSelection,
  }, async () => ({ kind: 'enter' as const, messages: [message] }))
  if (result.kind !== 'enter') throw Error('Expected admitted step')
  for (const added of result.messages.slice(1)) f.agent.session.append('user/message', added, { surfaceOp: 'append' })
  return result.messages.slice(1)
}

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

it('takes a delivered file changed by this Session\'s own command as its revision, and a read leaves an outside change reported', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  await toolRan(f, 'bash', () => writeFile(join(f.root, 'baseline.md'), returned))
  expect(await userTurn(f, '继续吧。', 1)).toEqual([])
  await toolRan(f, 'read', () => writeFile(join(f.root, 'baseline.md'), returned + '\n甲：外面改的。'))
  expect(JSON.stringify(await userTurn(f, '再看看。', 2))).toContain('甲：外面改的。')
})

it('sends only the changes after the returned version it already showed, and episode counts above the notice limit', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  await writeFile(join(f.root, 'baseline.md'), returned)
  const first = JSON.stringify(await userTurn(f, '继续吧。', 1))
  expect(first).toContain('甲：证据就在这里，别再骗我。')
  await writeFile(join(f.root, 'baseline.md'), returned + '\n甲：第二次改的。')
  const second = JSON.stringify(await userTurn(f, '再看看。', 2))
  expect(second).toContain('甲：第二次改的。')
  expect(second).toContain('previous_sha256')
  expect(second).not.toContain('甲：证据就在这里，别再骗我。')

  const small = await fixture()
  await small.ctx.plugin(RevisionPlugin, Config({ revisionNoticeMaxChars: 200 }))
  await writeFile(join(small.root, 'play.md'), '第1集\n甲：一。\n第2集\n乙：二。')
  await small.revisions.delivered(small.root, small.agent.id, ['play.md'], signal)
  await writeFile(join(small.root, 'play.md'), '第1集\n甲：一改。\n第2集\n乙：二改。\n丙：新。')
  const counted = JSON.stringify(await userTurn(small, '继续。', 1))
  expect(counted).toContain('只列每集改动处数')
  expect(counted).toContain('\\"episodes\\":[{\\"episode\\":1,\\"changes\\":1},{\\"episode\\":2,\\"changes\\":1}]')
  expect(counted).not.toContain('丙：新。')
})

it('uses an explicitly supplied next baseline and refreshes changed returned bytes', async () => {
  const f = await fixture()
  await f.compare()
  await writeFile(join(f.root, 'next.md'), returned)
  await writeFile(join(f.root, 'returned.md'), returned + '\n甲：新的修改。')
  expect(await f.revisions.request({ action: 'status' }, f.agent, signal)).toContain('甲：新的修改。')
  expect(await f.revisions.request({ action: 'compare', baseline_path: 'next.md', revised_path: 'returned.md' }, f.agent, signal)).toContain('甲：新的修改。')
})

it('keeps the user turn running when an optional returned file is no longer available', async () => {
  const f = await fixture()
  await f.compare()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await rm(join(f.root, 'returned.md'))
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续。' }] })
  const modelSelection = f.agent.model.current()
  if (modelSelection === undefined) throw new Error('Manuscript fixture did not configure its model selection')
  const result = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', {
    messages: [message], turn: 1, step: 1, signal, modelSelection,
  }, async () => ({ kind: 'enter' as const, messages: [message] }))
  expect(result.kind).toBe('enter')
  if (result.kind === 'enter') expect(JSON.stringify(result.messages)).toContain('返稿差异未能读取')
})

const measuredSchema = z.object({
  state: z.literal('measured'), advisory: z.literal(true),
  source_files: z.array(z.object({ path: z.string(), sha256: z.string(), lettersAndNumbers: z.number() })),
  candidate_files: z.array(z.object({ path: z.string(), sha256: z.string(), lettersAndNumbers: z.number() })),
  source: z.object({ nonWhitespaceCharacters: z.number(), lettersAndNumbers: z.number() }),
  candidate: z.object({ nonWhitespaceCharacters: z.number(), lettersAndNumbers: z.number() }),
  difference: z.number(), ratio: z.number().nullable(), growthPercent: z.number().nullable(),
  maxGrowthPercent: z.number().optional(), assessment: z.string(), notice: z.string(),
})

it('measures corresponding complete Word, Markdown, and text files without a revision baseline or ledger', async () => {
  const f = await fixture()
  const source = docx('<w:document xmlns:w="urn:test"><w:body><w:p><w:r><w:t>甲：A𠮷2。</w:t></w:r></w:p></w:body></w:document>')
  await writeFile(join(f.root, 'source.docx'), source)
  await writeFile(join(f.root, 'source-2.txt'), '乙：去。')
  await writeFile(join(f.root, 'candidate.md'), '甲：A𠮷2。\n乙：去。\n▲停。')
  const result = measuredSchema.parse(JSON.parse(await f.revisions.request({ action: 'measure',
    source_paths: ['source.docx', 'source-2.txt'], candidate_paths: ['candidate.md'], max_growth_percent: 10 }, f.agent, signal)))
  expect(result.source.lettersAndNumbers).toBe(6)
  expect(result.candidate.lettersAndNumbers).toBe(7)
  expect(result.difference).toBe(1)
  expect(result.ratio).toBe(7 / 6)
  expect(result.assessment).toBe('above_requested_growth')
  expect(result.source_files[0]?.sha256).toBe(createHash('sha256').update(source).digest('hex'))
  expect(result.source_files[0]?.path).toBe(await realpath(join(f.root, 'source.docx')))
  expect(result.notice).toContain('不是精准净正文字数或Word字数')
  expect(result.notice).toContain('原始ASR通常只有对白')
  expect(await readFile(join(f.root, 'source.docx'))).toEqual(Buffer.from(source))
  await expect(readFile(join(f.root, '.muse/manuscript-revisions/ledger.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps an existing returned-draft baseline unchanged while measuring different source files', async () => {
  const f = await fixture()
  await f.compare()
  const ledgerPath = join(f.root, '.muse/manuscript-revisions/ledger.json')
  const ledgerBefore = await readFile(ledgerPath, 'utf8')
  await writeFile(join(f.root, 'source.txt'), '字'.repeat(30_000))
  await writeFile(join(f.root, 'candidate.md'), '字'.repeat(80_000))
  const result = measuredSchema.parse(JSON.parse(await f.revisions.request({ action: 'measure',
    source_paths: ['source.txt'], candidate_paths: ['candidate.md'] }, f.agent, signal)))
  expect(result.source.lettersAndNumbers).toBe(30_000)
  expect(result.candidate.lettersAndNumbers).toBe(80_000)
  expect(result.difference).toBe(50_000)
  expect(result.maxGrowthPercent).toBeUndefined()
  expect(result.assessment).toBe('no_growth_limit')
  expect(await readFile(ledgerPath, 'utf8')).toBe(ledgerBefore)
})

it('reports an empty source without claiming the length target has been met', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'empty.txt'), '？！\n')
  const result = measuredSchema.parse(JSON.parse(await f.revisions.request({ action: 'measure',
    source_paths: ['empty.txt'], candidate_paths: ['returned.md'], max_growth_percent: 10 }, f.agent, signal)))
  expect(result.ratio).toBeNull()
  expect(result.growthPercent).toBeNull()
  expect(result.assessment).toBe('empty_source')
})

it('does not double-count canonical aliases or infer a source from the returned-draft ledger', async () => {
  const f = await fixture()
  await f.compare()
  await expect(f.revisions.request({ action: 'measure', candidate_paths: ['returned.md'] }, f.agent, signal))
    .rejects.toThrow('measure 需要 source_paths')
  await expect(f.revisions.request({ action: 'measure', source_paths: ['baseline.md', './baseline.md'],
    candidate_paths: ['returned.md'] }, f.agent, signal)).rejects.toThrow('MANUSCRIPT_DUPLICATE_PATH')
  await expect(f.revisions.request({ action: 'measure', source_paths: ['baseline.md'],
    candidate_paths: ['returned.md', './returned.md'] }, f.agent, signal)).rejects.toThrow('MANUSCRIPT_DUPLICATE_PATH')
})

it('bounds the number of requested files and validates an explicitly supplied tolerance', async () => {
  const f = await fixture()
  const limited = new ManuscriptRevisions(Config({ maxDocuments: 1 }))
  await expect(limited.request({ action: 'measure', source_paths: ['baseline.md'],
    candidate_paths: ['returned.md'] }, f.agent, signal)).rejects.toThrow('MANUSCRIPT_DOCUMENT_LIMIT')
  await expect(f.revisions.request({ action: 'measure', source_paths: ['baseline.md'],
    candidate_paths: ['returned.md'], max_growth_percent: -1 }, f.agent, signal)).rejects.toThrow()
})

it('uses ordinary read and guarded edit without the removed manuscript work tool', async () => {
  const f = await fixture()
  await f.ctx.plugin(FsPolicy)
  await f.ctx.plugin(ToolFs)
  await f.ctx.plugin(RevisionPlugin, f.config)
  let serial = 0
  const call = (name: string, args: object) => executeModelToolFixture(f.ctx, { signal,
    callId: ToolCallId(`scene-observation-${++serial}`), name, arguments: args, agent: f.agent })
  expect((await call('edit', { file_path: 'returned.md', old_string: '乙：等我说完。', new_string: '乙：先听我说。' })).isError).toBe(true)
  expect(f.ctx.tools.schemas(f.agent).map(tool => tool.name)).not.toContain('manuscript_work')
  expect((await call('read', { file_path: 'returned.md' })).isError).toBe(false)
  const result = await call('edit', { file_path: 'returned.md', old_string: '乙：等我说完。', new_string: '乙：先听我说。' })
  expect(result.isError).toBe(false)
  expect(await readFile(join(f.root, 'returned.md'), 'utf8')).toContain('乙：先听我说。')
})

it('ignores retained manuscript work records when a new user turn starts', async () => {
  const f = await fixture()
  const directory = join(f.root, '.muse', 'manuscript-work', createHash('sha256').update(f.agent.id).digest('hex'))
  await mkdir(directory, { recursive: true })
  const record = join(directory, 'state.json')
  await writeFile(record, '{"retired_record":"preserve this file"}\n')
  await f.ctx.plugin(RevisionPlugin, f.config)
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续按当前要求写作。' }] }))
  await f.agent.whenIdle()
  expect(await readFile(record, 'utf8')).toBe('{"retired_record":"preserve this file"}\n')
  const request = JSON.stringify(f.adapter.requests.at(-1)?.messages)
  expect(request).not.toContain('采用稿实际版本与场景核对')
  expect(request).not.toContain('采用稿回读未完成')
  expect(request).not.toContain('本轮沿用已登记的实际采用稿')
})

it.each([
  ['忠实转写这集。', 'no_literal_user_text_found'],
  ['不合并台词。', 'literal_user_text_found'],
])('logs guidance attribution in the real tool result without denying the write: %s', async (request, basis) => {
  const f = await fixture([
    toolCallResponse('guide-write', 'write', { file_path: '写作规范.md', content: '不合并台词。' }),
    toolCallResponse('guide-read', 'read', { file_path: '写作规范.md' }),
    textResponse('继续处理正文。'),
  ])
  await f.ctx.plugin(ToolFs)
  await f.ctx.plugin(RevisionPlugin, f.config)
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request }] }))
  await f.agent.whenIdle()
  expect(await readFile(join(f.root, '写作规范.md'), 'utf8')).toBe('不合并台词。')
  const logged = f.agent.session.deriveMessages().filter(message => message.role === 'tool').map(message => JSON.stringify(message))
  expect(logged).toHaveLength(2)
  expect(logged[0]).toContain('current_model_tool_mutation')
  expect(logged[1]).toContain('document_read_authorship_unknown')
  expect(logged.join('')).toContain(basis)
  const lastRequest = JSON.stringify(f.adapter.requests.at(-1)?.messages)
  expect(lastRequest).toContain('manuscript_guidance')
  expect(lastRequest).toContain('不等于与用户冲突')
  expect(f.adapter.requests).toHaveLength(3)
})

it('does not repeat an unchanged guidance read advisory or inspect arbitrary manuscript prose as project rules', async () => {
  const f = await fixture()
  await f.ctx.plugin(ToolFs)
  await f.ctx.plugin(RevisionPlugin, f.config)
  await writeFile(join(f.root, '写作规范.md'), '不合并台词。')
  await writeFile(join(f.root, '正文.md'), '甲：不合并台词。')
  let serial = 0
  const read = (path: string) => executeModelToolFixture(f.ctx, { signal, callId: ToolCallId(`guidance-read-${++serial}`),
    name: 'read', arguments: { file_path: path }, agent: f.agent })
  expect(JSON.stringify((await read('写作规范.md')).content)).toContain('manuscript_guidance')
  expect(JSON.stringify((await read('写作规范.md')).content)).not.toContain('manuscript_guidance')
  expect(JSON.stringify((await read('正文.md')).content)).not.toContain('manuscript_guidance')
})

it('measures transcript coverage through the registered tool without creating a revision ledger', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await writeFile(join(f.root, 'ep1.md'), '第1集\n甲：灯笼在柜子上。\n乙：我去拿。\n乙：顺便买点菜。')
  await writeFile(join(f.root, 'ep1.json'), JSON.stringify([{ start: 0, end: 1, text: '灯笼在柜子上' }, { start: 1, end: 2, text: '我去拿' }]))
  let serial = 0
  const call = (args: object) => executeModelToolFixture(f.ctx, { signal, callId: ToolCallId(`transcript-coverage-${++serial}`),
    name: 'manuscript_revision', arguments: args, agent: f.agent })
  const text = (result: Awaited<ReturnType<typeof call>>) => result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  const schema = JSON.stringify(f.ctx.tools.schemas(f.agent).find(tool => tool.name === 'manuscript_revision'))
  for (const name of ['transcript_coverage', 'transcript_sources', 'characters']) expect(schema).toContain(name)
  const result = await call({ action: 'transcript_coverage', transcript_sources: [{ path: 'ep1.md', asr_path: 'ep1.json' }],
    characters: [{ name: '甲' }, { name: '乙' }] })
  expect(result.isError).toBe(false)
  expect(z.object({ episodes: z.array(z.object({ summary: z.string() })) }).parse(JSON.parse(text(result))).episodes[0]?.summary)
    .toBe('第1集：台词3行；ASR 2段，按序2、错序0、未写入0（入▲行0）、部分缺失0；ASR无音色分组；无来源台词1、仅画面文字0、新增措辞0；'
      + '画面文字未提供；最后有来源台词后1行；说话人不在本场人物行0行；表外说话人0行、已知错写0处')
  await writeFile(join(f.root, 'roster.json'), JSON.stringify({ characters: [{ name: '甲', appearance: '灰外套' }, { name: '乙', variants: ['已'] }] }))
  const shared = await call({ action: 'transcript_coverage', transcript_sources: [{ path: 'ep1.md', asr_path: 'ep1.json' }],
    characters_path: 'roster.json' })
  expect(shared.isError).toBe(false)
  const sharedResult = z.object({ characters_file: z.object({ path: z.string(), sha256: z.string() }),
    names: z.object({ speakers_outside_table: z.array(z.unknown()), listed_variants: z.array(z.unknown()) }) })
    .parse(JSON.parse(text(shared)))
  expect(sharedResult.characters_file.path).toMatch(/roster\.json$/u)
  expect(sharedResult.names).toEqual({ speakers_outside_table: [], listed_variants: [] })
  const both = await call({ action: 'transcript_coverage', transcript_sources: [{ path: 'ep1.md' }], characters: [{ name: '甲' }],
    characters_path: 'roster.json' })
  expect(both.isError).toBe(true)
  expect(text(both)).toContain('characters 与 characters_path 只能给一种')
  const missing = await call({ action: 'transcript_coverage' })
  expect(missing.isError).toBe(true)
  expect(text(missing)).toContain('transcript_coverage 需要 transcript_sources')
  expect((await call({ action: 'transcript_coverage', transcript_sources: [{ path: 'ep1.md', video: 'ep1.mp4' }] })).isError).toBe(true)
  await expect(readFile(join(f.root, '.muse', 'manuscript-revisions', 'ledger.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps an unknown ledger field instead of failing every later delivery', async () => {
  const f = await fixture()
  const directory = join(f.root, '.muse', 'manuscript-revisions')
  await mkdir(directory, { recursive: true })
  const ledgerPath = join(directory, 'ledger.json')
  const archive = [{ at: '2026-11-01', path: '第1集.md' }]
  await writeFile(ledgerPath, JSON.stringify({ version: 1, baselines: [], reviews: {}, archive }))
  await expect(f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)).resolves.toMatchObject({ skipped: [] })
  const ledger = z.object({ baselines: z.array(z.unknown()), archive: z.array(z.unknown()) })
    .parse(JSON.parse(await readFile(ledgerPath, 'utf8')))
  expect(ledger.archive).toEqual(archive)
  expect(ledger.baselines).toHaveLength(1)
})

it('releases a chosen delivery baseline, which a later delivery re-establishes', async () => {
  const f = await fixture()
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  const released = z.object({ state: z.string(), removed: z.array(z.object({ path: z.string(), session: z.string() })),
    retained: z.object({ count: z.number() }) }).parse(JSON.parse(
    await f.revisions.request({ action: 'release', source_paths: ['baseline.md'] }, f.agent, signal)))
  expect(released.state).toBe('released')
  expect(released.removed).toHaveLength(1)
  expect(released.retained.count).toBe(0)
  await expect(f.revisions.request({ action: 'release', source_paths: ['baseline.md'] }, f.agent, signal))
    .rejects.toThrow('MANUSCRIPT_RELEASE_MISSING')
  await expect(f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)).resolves.toMatchObject({ skipped: [] })
})

it('releases through the published tool schema, counting only the baselines a delivery adds', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  const schema = JSON.stringify(f.ctx.tools.schemas(f.agent).find(tool => tool.name === 'manuscript_revision'))
  for (const name of ['release', 'all_sessions']) expect(schema).toContain(name)
  const result = await executeModelToolFixture(f.ctx, { signal, callId: ToolCallId('release-baseline'),
    name: 'manuscript_revision', arguments: { action: 'release', source_paths: ['baseline.md'], all_sessions: true },
    agent: f.agent })
  expect(result.isError).toBe(false)
  const body = z.object({ state: z.string(), removed: z.array(z.object({ path: z.string(), session: z.string() })),
    retained: z.object({ count: z.number() }) }).parse(JSON.parse(
    result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')))
  expect(body.state).toBe('released')
  expect(body.removed).toEqual([{ path: await realpath(join(f.root, 'baseline.md')), session: f.agent.id }])
  expect(body.retained.count).toBe(0)
})

const storedBaselines = async (root: string) => z.object({ baselines: z.array(z.record(z.string(), z.unknown())) })
  .parse(JSON.parse(await readFile(join(root, '.muse', 'manuscript-revisions', 'ledger.json'), 'utf8'))).baselines

it('saves a new delivery when the baseline pool is full, moving the oldest out without losing it', async () => {
  const f = await fixture()
  const limited = new ManuscriptRevisions(Config({ maxDocuments: 1 }))
  await limited.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  await expect(limited.delivered(f.root, f.agent.id, ['returned.md'], signal)).resolves.toMatchObject({ skipped: [] })
  const root = await realpath(f.root)
  expect((await storedBaselines(f.root)).map(entry => entry.path)).toEqual([join(root, 'returned.md')])
  // The moved-out snapshot still serves as the baseline when that file comes back edited.
  await writeFile(join(f.root, 'baseline.md'), returned)
  const comparison = await limited.request({ action: 'compare', revised_path: 'baseline.md' }, f.agent, signal)
  expect(comparison).toContain('甲：证据就在这里，别再骗我。')
  expect(comparison).toContain('甲：我不相信你。')
})

it('makes room from other Sessions before this one, and takes a batch larger than the pool', async () => {
  const f = await fixture()
  const limited = new ManuscriptRevisions(Config({ maxDocuments: 2 }))
  const other = await f.ctx.agentLoop.create(SessionId('holder-other-session'), { provider: 'mock', model: 'mock' }, { cwd: f.root })
  for (const name of ['episode.md', 'extra.md', 'third.md']) await writeFile(join(f.root, name), baseline)
  await limited.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  await limited.delivered(f.root, other.id, ['returned.md'], signal)
  await limited.delivered(f.root, f.agent.id, ['episode.md'], signal)
  const root = await realpath(f.root)
  const stored = await storedBaselines(f.root)
  expect(stored.map(entry => entry.path)).toEqual([join(root, 'baseline.md'), join(root, 'episode.md')])
  // The ledger is compared byte for byte by workspace snapshots, so an entry carries no clock reading.
  for (const entry of stored) expect(Object.keys(entry).toSorted()).toEqual(['path', 'session', 'sha256', 'text'])
  await expect(limited.delivered(f.root, f.agent.id, ['returned.md', 'extra.md', 'third.md'], signal))
    .resolves.toMatchObject({ skipped: [] })
  expect((await storedBaselines(f.root)).map(entry => entry.path)).toEqual([join(root, 'extra.md'), join(root, 'third.md')])
})

it.skipIf(process.platform === 'win32')('releases a deleted episode through a differently canonicalized workspace', async () => {
  const f = await fixture()
  const limited = new ManuscriptRevisions(Config({ maxDocuments: 8 }))
  await mkdir(join(f.root, 'episode'))
  await writeFile(join(f.root, 'episode', '第1集.md'), baseline)
  const alias = join(f.root, 'alias')
  await symlink(f.root, alias)
  const aliased = await f.ctx.agentLoop.create(SessionId('manuscript-alias'), { provider: 'mock', model: 'mock' }, { cwd: alias })
  await limited.delivered(alias, aliased.id, ['episode/第1集.md'], signal)
  const stored = await realpath(join(f.root, 'episode', '第1集.md'))
  await rm(join(f.root, 'episode'), { recursive: true })
  const released = z.object({ state: z.string(), removed: z.array(z.object({ path: z.string(), session: z.string() })) }).parse(JSON.parse(
    await limited.request({ action: 'release', source_paths: ['episode/第1集.md'] }, aliased, signal)))
  expect(released.state).toBe('released')
  expect(released.removed).toEqual([{ path: stored, session: aliased.id }])
})

it('releases only this Session’s baselines and names whose baselines it released', async () => {
  const f = await fixture()
  const other = await f.ctx.agentLoop.create(SessionId('manuscript-other'), { provider: 'mock', model: 'mock' }, { cwd: f.root })
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  await f.revisions.delivered(f.root, other.id, ['returned.md'], signal)
  const released = z.object({ state: z.string(), removed: z.array(z.object({ path: z.string(), session: z.string() })),
    sessions: z.array(z.string()), retained: z.object({ count: z.number() }) }).parse(JSON.parse(
    await f.revisions.request({ action: 'release', source_paths: ['baseline.md', 'returned.md'] }, f.agent, signal)))
  expect(released.removed).toEqual([{ path: await realpath(join(f.root, 'baseline.md')), session: f.agent.id }])
  expect(released.sessions).toEqual([f.agent.id])
  expect(released.retained.count).toBe(1)
  const explicit = z.object({ removed: z.array(z.object({ path: z.string(), session: z.string() })),
    sessions: z.array(z.string()) }).parse(JSON.parse(
    await f.revisions.request({ action: 'release', source_paths: ['returned.md'], all_sessions: true }, f.agent, signal)))
  expect(explicit.removed).toEqual([{ path: await realpath(join(f.root, 'returned.md')), session: other.id }])
  expect(explicit.sessions).toEqual([other.id])
})

it('lists requested paths that released nothing, including another Session’s baseline', async () => {
  const f = await fixture()
  const other = await f.ctx.agentLoop.create(SessionId('manuscript-other'), { provider: 'mock', model: 'mock' }, { cwd: f.root })
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  await f.revisions.delivered(f.root, other.id, ['returned.md'], signal)
  const released = z.object({ state: z.string(), removed: z.array(z.object({ path: z.string(), session: z.string() })),
    unmatched: z.array(z.string()), notice: z.string() }).parse(JSON.parse(
    await f.revisions.request({ action: 'release', source_paths: ['baseline.md', 'returned.md', 'missing.md', 'baseline.md'] },
      f.agent, signal)))
  expect(released.removed).toEqual([{ path: await realpath(join(f.root, 'baseline.md')), session: f.agent.id }])
  expect(released.unmatched).toEqual(['returned.md', 'missing.md'])
  expect(released.notice).toContain('all_sessions')
  await expect(f.revisions.request({ action: 'release', source_paths: ['missing.md'] }, f.agent, signal))
    .rejects.toThrow(/MANUSCRIPT_RELEASE_MISSING: .*missing\.md/u)
})

it('keeps the other baselines when one delivered file cannot be read as a manuscript', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'broken.docx'), new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]))
  await writeFile(join(f.root, 'binary.md'), new Uint8Array([0xe7, 0xac, 0xac, 0xff, 0xfe]))
  const outcome = await f.revisions.delivered(f.root, f.agent.id,
    ['baseline.md', 'broken.docx', 'binary.md', 'returned.md'], signal)
  expect(outcome.saved).toEqual([await realpath(join(f.root, 'baseline.md')), await realpath(join(f.root, 'returned.md'))])
  expect(outcome.skipped.map(entry => entry.path)).toEqual(['broken.docx', 'binary.md'])
  expect(outcome.skipped[0]?.message).toMatch(/^MANUSCRIPT_INVALID_DOCX:/u)
  expect(outcome.skipped[1]?.message).toMatch(/^MANUSCRIPT_INVALID_TEXT:/u)
  const ledger = z.object({ baselines: z.array(z.object({ path: z.string() })) }).parse(
    JSON.parse(await readFile(join(f.root, '.muse', 'manuscript-revisions', 'ledger.json'), 'utf8')))
  expect(ledger.baselines.map(entry => entry.path).toSorted()).toEqual(outcome.saved.toSorted())
})

it('reports one unreadable returned baseline once instead of on every turn', async () => {
  const f = await fixture()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  await writeFile(join(f.root, 'baseline.md'), new Uint8Array([0xe7, 0xac, 0xac, 0xff, 0xfe]))
  const modelSelection = f.agent.model.current()
  if (modelSelection === undefined) throw new Error('Manuscript fixture did not configure its model selection')
  const step = async (turn: number) => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续。' }] })
    const result = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', {
      messages: [message], turn, step: 1, signal, modelSelection,
    }, async () => ({ kind: 'enter' as const, messages: [message] }))
    if (result.kind !== 'enter') throw Error('Expected admitted step')
    return result
  }
  const first = await step(1)
  expect(JSON.stringify(first.messages.at(-1))).toContain('返稿差异未能读取：MANUSCRIPT_INVALID_TEXT')
  expect(JSON.stringify(first.messages.at(-1))).not.toContain('上文已有')
  const repeated = await step(2)
  expect(JSON.stringify(repeated.messages)).not.toContain('返稿差异未能读取')
  await writeFile(join(f.root, 'baseline.md'), returned)
  const restored = await step(3)
  expect(JSON.stringify(restored.messages.at(-1))).toContain('甲：证据就在这里，别再骗我。')
})

it('releases baselines while the ledger is over its size limit', async () => {
  const f = await fixture()
  const directory = join(f.root, '.muse', 'manuscript-revisions')
  await mkdir(directory, { recursive: true })
  const ledgerPath = join(directory, 'ledger.json')
  const canonical = await realpath(f.root)
  const entry = (name: string) => ({ path: join(canonical, name), sha256: 'a'.repeat(64), text: '填充'.repeat(700), session: f.agent.id })
  await writeFile(ledgerPath, JSON.stringify({ version: 1, baselines: [entry('ep1.md'), entry('ep2.md')], reviews: {} }))
  const limited = new ManuscriptRevisions(Config({ maxLedgerBytes: 4096 }))
  await expect(limited.refresh(f.root, f.agent.id, signal)).rejects.toThrow(/MANUSCRIPT_LEDGER_SIZE: .*ledger\.json/u)
  const released = z.object({ state: z.string(), removed: z.array(z.object({ path: z.string(), session: z.string() })),
    unmatched: z.array(z.string()), retained: z.object({ count: z.number() }) }).parse(JSON.parse(
    await limited.request({ action: 'release', source_paths: ['ep1.md', 'ep2.md'] }, f.agent, signal)))
  expect(released.removed).toHaveLength(2)
  expect(released.unmatched).toEqual([])
  expect(released.retained.count).toBe(0)
  expect(z.object({ baselines: z.array(z.unknown()) }).parse(JSON.parse(await readFile(ledgerPath, 'utf8'))).baselines).toEqual([])
})

it('refuses an invalid ledger without rewriting it', async () => {
  const f = await fixture()
  const directory = join(f.root, '.muse', 'manuscript-revisions')
  await mkdir(directory, { recursive: true })
  const ledgerPath = join(directory, 'ledger.json')
  const invalid = '{"version":1,"baselines":['
  await writeFile(ledgerPath, invalid)
  const error: unknown = await f.revisions.refresh(f.root, f.agent.id, signal).catch((reason: unknown) => reason)
  expect(error).toBeInstanceOf(HarnessError)
  expect((error as HarnessError).code).toBe('MANUSCRIPT_LEDGER_INVALID')
  expect((error as Error).message).toContain(ledgerPath)
  expect(await readFile(ledgerPath, 'utf8')).toBe(invalid)
})

it('names the ledger file when a release cannot shrink it under the limit', async () => {
  const f = await fixture()
  const directory = join(f.root, '.muse', 'manuscript-revisions')
  await mkdir(directory, { recursive: true })
  const ledgerPath = join(directory, 'ledger.json')
  const baselines = [{ path: join(await realpath(f.root), 'ep1.md'), sha256: 'b'.repeat(64), text: '保留稿', session: f.agent.id }]
  await writeFile(ledgerPath, JSON.stringify({ version: 1, baselines, reviews: {}, archive: 'x'.repeat(4096) }))
  const limited = new ManuscriptRevisions(Config({ maxLedgerBytes: 4096 }))
  const error: unknown = await limited.request({ action: 'release', source_paths: ['ep1.md'] }, f.agent, signal)
    .catch((reason: unknown) => reason)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toContain('MANUSCRIPT_LEDGER_SIZE')
  expect((error as Error).message).toContain(ledgerPath)
  expect(z.object({ baselines: z.array(z.unknown()) }).parse(JSON.parse(await readFile(ledgerPath, 'utf8'))).baselines)
    .toEqual(baselines)
})

it('keeps a field a person added to a baseline out of the review record', async () => {
  const f = await fixture()
  await f.revisions.delivered(f.root, f.agent.id, ['baseline.md'], signal)
  const ledgerPath = join(f.root, '.muse', 'manuscript-revisions', 'ledger.json')
  const saved = JSON.parse(await readFile(ledgerPath, 'utf8')) as { baselines: [{ archived_at?: string }] }
  saved.baselines[0].archived_at = '2026-11-01'
  await writeFile(ledgerPath, JSON.stringify(saved))
  await writeFile(join(f.root, 'baseline.md'), returned)
  expect((await f.revisions.refresh(f.root, f.agent.id, signal))?.text).toContain('修改者尚未确认')
  const stored = JSON.parse(await readFile(ledgerPath, 'utf8')) as {
    reviews: Record<string, { baseline: object } | undefined>
    baselines: [{ archived_at?: string }]
  }
  expect(Object.keys(stored.reviews[f.agent.id]?.baseline ?? {}).toSorted()).toEqual(['path', 'sha256', 'text'])
  expect(stored.baselines[0].archived_at).toBe('2026-11-01')
  expect((await f.revisions.refresh(f.root, f.agent.id, signal))?.text).toContain('修改者尚未确认')
})

it('leaves a reasoning reviewer room to finish thinking and submit its continuity result', () => {
  expect(RevisionPlugin.Config({}).continuityMaxOutputTokens).toBeGreaterThanOrEqual(16_384)
})

/*
 * A writer returns hand edits more than once, then asks for a restyle: the draft that comes back rewrites lines
 * from an earlier return and also touches the episode the writer had just settled. The script here is invented.
 */
const firstDraft = [
  '第1集', '1-1 老街 日 外', '人物：阿青、掌柜', '掌柜：这匹布不卖给外乡来的人。', '阿青：我出双倍的价钱行不行。',
  '第2集', '2-1 染坊 夜 内', '人物：阿青、师父', '师父：手艺不是一天两天练成的。', '▲阿青低头搓着发红的手指。', '阿青：那我就在这儿练一百天。',
  '第3集', '3-1 码头 日 外', '人物：阿青、船夫', '船夫：潮水可从来不等人。', '▲渡船缓缓离开了岸边。',
].join('\n')
const handLineTwo = '师父：手艺是熬出来的，不是催出来的。'
const handLineThree = '阿青：潮水不等人，我也不等任何人。'
const handLineOne = '阿青：双倍不够，我拿祖传的剪子抵给你。'
const firstReturn = firstDraft.replace('师父：手艺不是一天两天练成的。', handLineTwo)
  .replace('▲渡船缓缓离开了岸边。', `${handLineThree}\n▲渡船缓缓离开了岸边。`)
const secondReturn = firstReturn.replace('阿青：我出双倍的价钱行不行。', handLineOne)

async function twoReturns() {
  const f = await fixture()
  const write = (name: string, text: string) => writeFile(join(f.root, name), text)
  const deliver = (name: string) => f.revisions.delivered(f.root, f.agent.id, [name], signal)
  const compare = (before: string, after: string) =>
    f.revisions.request({ action: 'compare', baseline_path: before, revised_path: after }, f.agent, signal)
  await write('v4.md', firstDraft); await deliver('v4.md')
  await write('v4-returned.md', firstReturn); await compare('v4.md', 'v4-returned.md')
  await write('v5.md', firstReturn)
  expect(await deliver('v5.md')).not.toHaveProperty('userEdits')
  await write('v5-returned.md', secondReturn)
  const comparison = await compare('v5.md', 'v5-returned.md')
  return { ...f, write, deliver, compare, comparison }
}

it('reminds a later comparison of the lines the user wrote in an earlier return', async () => {
  const f = await twoReturns()
  const earlier = f.comparison.slice(f.comparison.indexOf('此前返稿里用户亲手改过'))
  expect(earlier).toContain(handLineTwo)
  expect(earlier).toContain(handLineThree)
  expect(earlier).not.toContain(handLineOne)
  expect(f.comparison).toContain('派子代理重写时，把用户改过的句子原样写进简报')
})

it('lists the hand-written lines a delivery lost and its changes to the episode the user just settled', async () => {
  const f = await twoReturns()
  await f.write('polished.md', secondReturn
    .replace('1-1 老街 日 外', '1-2 老街 日 外')
    .replace('掌柜：这匹布不卖给外乡来的人。', '掌柜：这匹布只卖给本地的熟客。')
    .replace(handLineTwo, '师父：学手艺这种事急不得。'))
  const report = (await f.deliver('polished.md')).userEdits
  expect(report?.finalized_changed).toEqual([
    { episode: 1, user: ['1-1 老街 日 外'], now: ['1-2 老街 日 外'] },
    { episode: 1, user: ['掌柜：这匹布不卖给外乡来的人。'], now: ['掌柜：这匹布只卖给本地的熟客。'] },
  ])
  expect(report?.lines_missing.map(line => [line.episode, line.user])).toEqual([[2, handLineTwo]])
})

it('stays quiet when a delivery keeps the user’s text, or is a different work', async () => {
  const f = await twoReturns()
  await f.write('kept.md', secondReturn.replace('船夫：潮水可从来不等人。', '船夫：再不上船就走啦。'))
  expect(await f.deliver('kept.md')).not.toHaveProperty('userEdits')
  await f.write('other.md', '第1集\n1-1 办公室 日 内\n甲：这份合同我不会签的。\n第2集\n乙：那你明天不用来了。')
  expect(await f.deliver('other.md')).not.toHaveProperty('userEdits')
})

it('checks a single episode file against that episode only', async () => {
  const f = await twoReturns()
  await f.write('ep02.md', '2-1 染坊 夜 内\n人物：阿青、师父\n师父：学手艺这种事急不得。\n▲阿青低头搓着发红的手指。\n')
  const report = (await f.deliver('ep02.md')).userEdits
  expect(report?.finalized_changed).toEqual([])
  expect(report?.lines_missing.map(line => line.user)).toEqual([handLineTwo])
  await f.write('第2集.md', `第2集\n2-1 染坊 夜 内\n${handLineTwo}\n▲阿青低头搓着发红的手指。\n`)
  expect(await f.deliver('第2集.md')).not.toHaveProperty('userEdits')
})

it('follows a rename the user has since accepted, and forgets a line the user rewrites', async () => {
  const f = await twoReturns()
  const renamed = secondReturn.replaceAll('阿青', '阿成')
  await f.write('v6.md', renamed); await f.deliver('v6.md')
  const rewritten = '师父：熬得住的人才配拿这把尺子。'
  await f.write('v6-returned.md', renamed.replace(handLineTwo, rewritten))
  await f.compare('v6.md', 'v6-returned.md')
  await f.write('v7.md', renamed.replace(handLineTwo, rewritten))
  expect(await f.deliver('v7.md')).not.toHaveProperty('userEdits')
  await f.write('v8.md', renamed.replace(handLineTwo, rewritten).replace('阿成：潮水不等人，我也不等任何人。', '阿成：走吧。'))
  expect((await f.deliver('v8.md')).userEdits?.lines_missing.map(line => line.user)).toEqual(['阿成：潮水不等人，我也不等任何人。'])
})

it('hands the model the departures after it presents the draft, once', async () => {
  const f = await twoReturns()
  await f.ctx.plugin(RevisionPlugin, f.config)
  await f.write('polished.md', secondReturn.replace(handLineTwo, '师父：学手艺这种事急不得。'))
  f.ctx.tools.register(defineTool({ name: 'present', description: 'Test present.',
    parameters: { files: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
      properties: { path: { type: 'string', required: true } } } } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: () => Promise.resolve('ok'),
  }))
  const present = async (call: string) => JSON.stringify(await executeModelToolFixture(f.ctx, { signal, agent: f.agent,
    callId: ToolCallId(call), name: 'present', arguments: { files: [{ path: 'polished.md' }] } }))
  const first = await present('present-1')
  expect(first).toContain('交付稿和你改过的地方有出入')
  expect(first).toContain(handLineTwo)
  expect(await present('present-2')).not.toContain(handLineTwo)
})

it('does not take a draft it delivered itself for the user’s writing', async () => {
  const f = await twoReturns()
  await f.write('v6.md', secondReturn.replace(handLineTwo, '师父：学手艺这种事急不得。'))
  await f.deliver('v6.md')
  await f.compare('v5-returned.md', 'v6.md')
  expect((await f.deliver('v6.md')).userEdits?.lines_missing.map(line => line.user)).toEqual([handLineTwo])
})

it('keeps the user’s lines when a returned file is then changed on disk', async () => {
  const f = await twoReturns()
  const changed = secondReturn.replace(handLineTwo, '师父：学手艺这种事急不得呀。')
  await f.write('v5-returned.md', changed)
  await f.revisions.refresh(f.root, f.agent.id, signal)
  await f.write('next.md', changed.replace(handLineThree, '阿青：走吧。'))
  expect((await f.deliver('next.md')).userEdits?.lines_missing.map(line => line.user)).toEqual([handLineTwo, handLineThree])
})

it('marks lines found edited on disk as unconfirmed until a comparison names them', async () => {
  const f = await fixture()
  const deliver = (name: string) => f.revisions.delivered(f.root, f.agent.id, [name], signal)
  await writeFile(join(f.root, 'draft.md'), firstDraft); await deliver('draft.md')
  await writeFile(join(f.root, 'draft.md'), firstReturn)
  await f.revisions.refresh(f.root, f.agent.id, signal)
  await writeFile(join(f.root, 'next.md'), firstDraft)
  expect((await deliver('next.md')).userEdits?.lines_missing.map(line => line.unconfirmed)).toEqual([true, true])
  await f.revisions.request({ action: 'compare', revised_path: 'draft.md' }, f.agent, signal)
  const named = (await deliver('next.md')).userEdits
  expect(named?.lines_missing).toEqual([])
  expect(named?.finalized_changed.map(change => change.episode)).toEqual([2, 3])
})
