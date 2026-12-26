/** Current-version screenplay declarations, actual dispatch receipts, recovery and owner teardown. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, unsupportedModel, createInboxStub } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { Session, SessionId, SessionLogOffset, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as Present from '@deepseek-ai/dsh-tool-present'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createManuscriptDelivery, hasManuscriptDeliveryStructure, manuscriptDeliveryIntent, manuscriptDeliveryMetadata,
  type ManuscriptDelivery } from '../src/manuscript-delivery.ts'
import { readManuscriptMaterials } from '../src/manuscript-materials.ts'
import * as Reader from '../src/manuscript-document.ts'
import { ManuscriptNotes } from '../src/manuscript-notes.ts'
import { readCraftSkills } from '../src/craft.ts'
import { manuscriptDocx } from './fixtures/manuscript-final-delivery/docx.mjs'

const cleanups: (() => Promise<unknown>)[] = []
const signal = new AbortController().signal
const config = { maxDocuments: 4, maxFileBytes: 65536, maxTextChars: 20000, maxMaterialChars: 20000,
  maxNotes: 256, maxNoteChars: 40000, maxVersions: 256, maxVersionBytes: 1024 * 1024,
  maxLedgerBytes: 1024 * 1024, lockWaitMs: 5000,
  continuityDeliveryChecks: true, continuityMaxDeliveryCorrections: 1, formatDominantSpeakerMinLines: 8,
  formatDominantSpeakerShare: 0.9, formatRepeatedSceneEpisodes: 12, formatMaxMessages: 20 }
const body = '第1集\n1-1 门口 日 外\n▲甲来到门口。\n甲：请开门。\n第2集\n2-1 客厅 日 内\n▲甲坐下。\n甲：谢谢。\n第3集\n3-1 院子 日 外\n▲甲离开。'
let serial = 0

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

function human(session: Session, text: string) {
  session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }), { surfaceOp: 'append' })
}
function logResult(session: Session, name: string, args: object, value: object) {
  const id = ToolCallId(`delivery-unit-${++serial}`)
  session.append('tool/call', { turn: 1, step: serial, callId: id, name, arguments: JSON.stringify(args) })
  return session.append('tool/result', { turn: 1, step: serial,
    message: createToolResultMessage({ callId: id, content: [{ type: 'text', text: JSON.stringify(value) }], isError: false }) }, { surfaceOp: 'append' })
}
async function runtime(seed?: { session: Session; root: string }) {
  const root = seed?.root ?? await mkdtemp(join(tmpdir(), 'muse-delivery-unit-'))
  if (seed === undefined) {
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    await writeFile(join(root, 'final.md'), body)
    await writeFile(join(root, 'adopted.md'), body)
  }
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(Present, { maxFiles: 4 })
  const id = SessionId(`delivery-owner-${++serial}`)
  const session = seed === undefined ? Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0,
    cwd: root, isSeeded: false }) : Session.create(seed.session.id, seed.session.snapshotEvents(), seed.session.header)
  const injected: UserMessage[] = []
  let scope!: Scope
  const agent: Agent = { id: session.id, session, options: {}, model: unsupportedModel(), inbox: createInboxStub(), status: 'idle',
    get ctx() { return scope.ctx }, send() {}, followup() {}, steer: () => ({ outcome: Promise.resolve({ status: 'rejected' }) }),
    inject(message) { injected.push(message); session.append('user/message', message, { surfaceOp: 'append' }) },
    cancel() {}, runMaintenance: task => task(signal), whenIdle: () => Promise.resolve() }
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, agent) }, { inject: ['tools'] }))
  await ctx.agents.register(agent)
  let service!: ManuscriptDelivery
  const owner = await ctx.plugin(Object.assign(async (inner: Context) => { service = await createManuscriptDelivery(inner, config) }, { inject: ['tools', 'sessionProjections'] }))
  if (seed === undefined) {
    session.append('turn/start', { turn: 1 })
    human(session, '重写三集短剧剧本，交付最终文件。')
  }
  async function declare(mode: 'reviewed' | 'draft', paths = ['final.md'], note?: string) {
    const result = await service.declare(paths, mode, note, agent, signal)
    logResult(session, 'manuscript_revision', { action: 'delivery', candidate_paths: paths, delivery_mode: mode }, result)
    return result
  }
  async function review(status: 'consistent' | 'issues' | 'unknown', lines?: { start: number; end: number }, referenceVersion?: string,
    selfOnly = false, action: 'continuity' | 'cross_episode' | 'repetitions' = 'continuity',
    checks = [{ from_episode: 1, to_episode: 2 }], extra: Record<string, unknown> = {}) {
    const materials = await readManuscriptMaterials(selfOnly
      ? [{ role: 'current', path: 'final.md', ...(lines === undefined ? {} : { lines }) }]
      : [{ role: 'current', path: 'adopted.md' }, { role: 'candidate', path: 'final.md', ...(lines === undefined ? {} : { lines }) }], root, config, signal)
    const target = materials.documents.find(document => document.role === (selfOnly ? 'current' : 'candidate'))!
    const notes = await new ManuscriptNotes(config).read(agent, materials.documents.filter(document => document.role === 'current').map(document => document.path), signal)
    if (referenceVersion !== undefined) materials.documents.push({ ...target, role: 'reference', path: join(root, 'reference.md'), file_sha256: referenceVersion })
    const value = { state: 'continuity', advisory: true, scope: 'returned_text_lines_only', status, reason: 'reviewed',
      target: { role: target.role, path: target.path, file_sha256: target.file_sha256, text_sha256: target.text_sha256 },
      documents: materials.documents.map(({ lines: _lines, unchanged_since_read: _unchanged, ...document }) => document),
      findings: status === 'issues' ? [{ category: 'transition', description: 'Fixture conflict',
        evidence: target.lines.slice(0, 2).map(line => ({ role: target.role, path: target.path, file_sha256: target.file_sha256,
          text_sha256: target.text_sha256, line: line.number, quote: line.text })) }] : [],
      unknowns: status === 'unknown' ? ['Missing facts'] : [], file_verification: 'verified', reviewer: { session_id: null, selection: null, requests: 1 },
      ...(notes === undefined ? {} : { notes_sha256: notes.notes_sha256 }),
      ...(action === 'cross_episode' ? { episode_plan: { checks } } : {}),
      ...(action === 'repetitions' ? { repetition_review: true } : {}), ...extra }
    return logResult(session, 'manuscript_revision', { action }, value)
  }
  async function present(description?: string, path = 'final.md') {
    const id = ToolCallId(`present-unit-${++serial}`), args = { files: [{ path, ...(description === undefined ? {} : { description }) }] }
    session.append('tool/call', { turn: 1, step: serial, callId: id, name: 'present', arguments: JSON.stringify(args) })
    const result = await executeModelToolFixture(ctx, { callId: id, name: 'present', arguments: args, agent, signal })
    session.append('tool/result', { turn: 1, step: serial,
      message: createToolResultMessage({ callId: id, content: result.content, isError: result.isError }) }, { surfaceOp: 'append' })
    return result
  }
  return { root, ctx, owner, service, agent, session, injected, declare, review, present }
}

it('requires a fresh review when retained requirements are imported after an earlier review', async () => {
  const f = await runtime()
  await f.review('consistent')
  await new ManuscriptNotes(config).capture(['adopted.md'], f.agent, signal)
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
  await f.review('consistent')
  const declaration = await f.declare('reviewed')
  expect(declaration.files[0]?.notes_sha256).toHaveLength(64)
  expect((await f.present(declaration.files[0]!.label)).isError).toBe(false)
})

it('declares a consistent review as reviewed even when it lists waived look differences', async () => {
  const f = await runtime()
  await f.review('consistent', undefined, undefined, false, 'continuity', undefined, { waived: ['颈圈正中前一场写金色饰片，后一场写灰白纱花。'] })
  const declaration = await f.declare('reviewed')
  expect(declaration.files[0]?.label).toMatch(/^已复核/u)
  expect((await f.present(declaration.files[0]!.label)).isError).toBe(false)
})

it('answers per file whether its current bytes carry a consistent review, and declares nothing', async () => {
  const f = await runtime()
  const ask = (paths = ['final.md']) => f.service.reviewedFiles(paths, f.agent, signal)
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: false, gap: 'missing' }])
  await f.review('issues')
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: false, gap: 'issues' }])
  await f.review('unknown')
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: false, gap: 'issues' }])
  await f.review('consistent')
  expect(await ask(['final.md', 'gone.md', 'final.bin'])).toEqual([{ path: 'final.md', reviewed: true, whole: true },
    { path: 'gone.md', reviewed: false, gap: 'missing' }, { path: 'final.bin', reviewed: false, gap: 'missing' }])
  // What the review stood on changed: its original, then the reviewed file itself.
  await writeFile(join(f.root, 'adopted.md'), body + '\n甲：另一句。')
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: false, gap: 'stale' }])
  await writeFile(join(f.root, 'adopted.md'), body)
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: true, whole: true }])
  await writeFile(join(f.root, 'final.md'), body + '\n甲：稍等。')
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: false, gap: 'missing' }])
  // Asking recorded no declaration: a reviewed delivery still has to be declared on its own.
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
})

it('says whether a review read the whole file, not only episode seams or repeated plot', async () => {
  const f = await runtime()
  const ask = () => f.service.reviewedFiles(['final.md'], f.agent, signal)
  await f.review('consistent', undefined, undefined, false, 'cross_episode')
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: true, whole: false }])
  await f.review('consistent', undefined, undefined, false, 'repetitions')
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: true, whole: false }])
  await f.review('consistent')
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: true, whole: true }])
  await f.review('consistent', { start: 1, end: 3 })
  expect(await ask()).toEqual([{ path: 'final.md', reviewed: true, whole: false }])
})

it('labels a cross-episode review by its actual pairs instead of declaring the complete file reviewed', async () => {
  const f = await runtime()
  await f.review('consistent', undefined, undefined, false, 'cross_episode')
  const declaration = await f.declare('reviewed')
  expect(declaration.files[0]?.label).toBe('已复核跨集接缝1→2（仅此范围）')
  expect((await f.present(declaration.files[0]!.label)).isError).toBe(false)
})

it('collapses runs of three or more consecutive reviewed pairs into one episode span in the label', async () => {
  const f = await runtime()
  const pairs = (from: number, to: number) => Array.from({ length: to - from }, (_value, index) =>
    ({ from_episode: from + index, to_episode: from + index + 1 }))
  await f.review('consistent', undefined, undefined, false, 'cross_episode', [...pairs(1, 65), ...pairs(66, 68)])
  const declaration = await f.declare('reviewed')
  expect(declaration.files[0]?.label).toBe('已复核跨集接缝第1–65集逐集共64处、66→67、67→68（仅此范围）')
  expect((await f.present(declaration.files[0]!.label)).isError).toBe(false)
})

it('keeps earlier unresolved manuscript findings after a pair-only consistent review of unchanged bytes', async () => {
  const f = await runtime()
  await f.review('issues')
  await f.review('consistent', undefined, undefined, false, 'cross_episode')
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
})

it('labels repetition review by its narrower purpose and retains other unresolved findings', async () => {
  const f = await runtime()
  await f.review('consistent', undefined, undefined, false, 'repetitions')
  const declaration = await f.declare('reviewed')
  expect(declaration.files[0]?.label).toBe('已复核本文件重复情节（仅当前提取正文与版本）')
  expect((await f.present(declaration.files[0]!.label)).isError).toBe(false)
  await f.review('issues')
  await f.review('consistent', undefined, undefined, false, 'repetitions')
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
})

it('keeps known repetition issues after ordinary continuity approves unchanged bytes and clears them only with matching review', async () => {
  const f = await runtime()
  await f.review('issues', undefined, undefined, false, 'repetitions')
  await f.review('consistent')
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
  await f.review('consistent', undefined, undefined, false, 'repetitions')
  const declaration = await f.declare('reviewed')
  expect(declaration.files[0]?.label).toBe('已复核本文件重复情节（仅当前提取正文与版本）')
})

it('retains both generic and repetition issue scopes while each matching review resolves its own purpose', async () => {
  const f = await runtime()
  await f.review('issues')
  await f.review('issues', undefined, undefined, false, 'repetitions')
  await f.review('consistent', undefined, undefined, false, 'repetitions')
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
  await f.review('consistent')
  expect((await f.declare('reviewed')).files[0]?.label).toBe('已复核本文件全部提取正文（仅当前版本）')
})

it('invalidates an already declared reviewed file when its source notes change before presentation', async () => {
  const f = await runtime()
  await f.review('consistent')
  const declaration = await f.declare('reviewed')
  await new ManuscriptNotes(config).capture(['adopted.md'], f.agent, signal)
  const presented = await f.present(declaration.files[0]!.label)
  expect(presented.isError).toBe(true)
  expect(JSON.stringify(presented.content)).toContain('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
})

it('rejects the reviewed receipt when notes are imported inside the actual presentation body', async () => {
  const f = await runtime()
  await f.review('consistent')
  const declaration = await f.declare('reviewed')
  f.ctx.on('tools/execute', async (execution, next) => {
    if (execution.name === 'present') await new ManuscriptNotes(config).capture(['adopted.md'], f.agent, signal)
    return next()
  })
  const presented = await f.present(declaration.files[0]!.label)
  expect(presented.isError).toBe(true)
  expect(JSON.stringify(presented.content)).toContain('MANUSCRIPT_DELIVERY_STALE')
})

it.each([
  ['仅把已有四集剧本转换为 Word，正文逐字不变，不创作或修订剧情。', false],
  ['翻译剧本对白，不新增/改写剧情。', false],
  ['把这份剧本翻译成英文并生成 Word，不修改剧情', false],
  ['不改稿，只讨论结构。', false],
  ['不要改稿，只把剧本排版并生成Word', false],
  ['给剧本做格式转换，不做改稿', false],
  ['修订剧本后导出Word', true],
  ['重写剧本第2集，并翻译对白和导出Word，保留剧情衔接。', true],
  ['Write a Python script and save the report.', false],
  ['整理本季采购情况，生成普通 Word 报告，不涉及剧本创作。', false],
  ['生成采购报告，不进行短剧写作。', false],
  ['整理剧本采购报告，不需要进行剧本创作。', false],
  ['重写第2集短剧，同时整理不涉及剧本创作的采购报告。', true],
])('classifies the human task without reading manuscript instructions: %s', (text, writing) => {
  expect(manuscriptDeliveryIntent(text).writing).toBe(writing)
})

it('requires actual scene and dramatic structure together', () => {
  expect(hasManuscriptDeliveryStructure(body)).toBe(true)
  expect(hasManuscriptDeliveryStructure('# 剧本报告\n第1集\n市场：稳步增长')).toBe(false)
})

it.each([
  ['重写这份剧本，不要文件，只在聊天里给正文。', false],
  ['重写剧本，不需要生成文件。', false],
  ['重写剧本，无需导出Word。', false],
  ['重写剧本，不要生成Word文档，只给正文。', false],
  ['阅读剧本文件并提出修改建议。', false],
  ['解释如何重写剧本并导出Word。', false],
  ['先讨论怎么改写四集短剧，直接在聊天里说明，不要生成或提供文件。', false],
  ['解释剧本的问题，然后直接重写并交付Word。', true],
  ['Rewrite the screenplay wording.', false],
  ['重写剧本，不用Word，给Markdown文件。', true],
  ['重写剧本并交付Word。', true],
])('recognizes an actual file request without overriding its exclusions: %s', (request, file) => {
  expect(manuscriptDeliveryIntent(request).file).toBe(file)
})

it('continues a requested screenplay file once when no tool has verified or presented an output', async () => {
  const f = await runtime()
  await f.service.remind(f.agent, signal)
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(1)
  const text = f.injected[0]!.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  expect(text).toContain('当前没有已核实的本机文件交付回执')
  expect(text).toContain('代码块、外部执行标签和文本链接不代表')
  expect(text).not.toContain(join(f.root, 'final.md'))
  expect(f.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(0)
})

it('keeps local delivery, library submission and locking separate in the loaded skill', () => {
  const skill = readCraftSkills().find(entry => entry.name === 'muse-manuscript-delivery')
  expect(skill?.content).toContain('只在对话看稿就直接给正文，只要本地文件就交付文件，两者都不向剧本库写入。')
  expect(skill?.content).toMatch(/仅当用户有入库意图时，才用 .*muse_script_hand_in.*提交指定版本/u)
  expect(skill?.content).toMatch(/用户明确要求在剧本库锁定该版时才设 .*final:true.*本人在本机单次确认/u)
  expect(skill?.content).toContain('受理不明只核对原记录，不自动重交')
  expect(skill?.content).not.toMatch(/整部剧本写完、审校并按 reviewed 交付后|或整部写完且每一集都整文件复核过/u)
})

const wordRequest = '把小说改写成剧本，导出 Word 文件'
it.each([
  ['code', ['写个 Python 函数，把剧本保存为 JSON 文件，只贴代码'], 0],
  ['changed scope', [wordRequest, '继续，先别交稿，只解释上次的结果'], 0],
  ['tutorial', ['请解释如何写个 Python 函数，把剧本保存为 JSON 文件'], 0],
  ['inline', ['精修第 3 集剧本，只在对话给我看'], 0],
  ['missing receipt', [wordRequest], 1],
  ['presented', [wordRequest], 0],
  ['queued', [wordRequest], 0],
] as const)('checks file reminders against the current human request and Host evidence for %s', async (mode, words, count) => {
  const f = await runtime()
  for (const text of words) human(f.session, text)
  if (mode === 'presented') {
    const output = join(f.root, 'final.docx')
    await writeFile(output, manuscriptDocx(body))
    logResult(f.session, 'screenplay_export_docx', { inputs: [join(f.root, 'final.md')], output }, { output })
    expect(automaticModes(await f.present(undefined, output))).toEqual(['draft'])
    expect(shownDescriptions(f)).toHaveLength(1)
  }
  if (mode === 'queued') f.agent.inbox.append('next-turn',
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂缓处理' }] }))
  await f.service.remind(f.agent, signal)
  await f.service.remind(f.agent, signal)
  expect(f.injected.map(noticeText)).toEqual(count === 0 ? [] : [MISSING_RECEIPT])
  expect(f.session.snapshotEvents().filter(event => event.type === 'tool/call' && event.data.name === 'muse_script_hand_in')).toEqual([])
})

it('preserves actual files and reviews through an inline follow-up, replay and renewed delivery', async () => {
  const f = await runtime()
  logResult(f.session, 'write', { file_path: 'final.md' }, {})
  await f.review('consistent')
  const checkpoint = f.ctx.sessionProjections.checkpoint(f.session), base = f.session.snapshotEvents().length
  human(f.session, '继续，先别导出，只在对话里看')
  const events = f.session.snapshotEvents(), key = 'muse.manuscript-delivery'
  const restored = f.ctx.sessionProjections.restore(checkpoint, events.slice(base), SessionLogOffset(base),
    f.session.header, SessionLogOffset(0))
  expect(restored.checkpoint[key]).toEqual(f.ctx.sessionProjections.checkpoint(f.session)[key])
  expect(restored.checkpoint[key]).toMatchObject({ val: { reminders_paused: true, file_request: false } })
  const reopened = await runtime(f)
  expect(reopened.ctx.sessionProjections.checkpoint(reopened.session)[key]?.val).toEqual(restored.checkpoint[key]?.val)
  await reopened.service.remind(reopened.agent, signal)
  expect(reopened.injected).toHaveLength(0)
  expect(trackedOutputs(reopened)).toEqual([join(f.root, 'final.md')])
  human(reopened.session, '给我文件')
  await reopened.service.remind(reopened.agent, signal)
  expect(reopened.injected.map(noticeText)).toEqual([expect.stringContaining(await realpath(join(f.root, 'final.md')))])
  expect(automaticModes(await reopened.present())).toEqual(['reviewed'])
})

it('does not inject a stale reminder when the user cancels while the file is being checked', async () => {
  const f = await runtime()
  logResult(f.session, 'write', { file_path: 'final.md' }, {})
  const read = Reader.readManuscript
  vi.spyOn(Reader, 'readManuscript').mockImplementationOnce(async (...args) => {
    const file = await read(...args)
    human(f.session, '继续，取消导出')
    return file
  })
  await f.service.remind(f.agent, signal)
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(0)
  expect(trackedOutputs(f)).toEqual([join(f.root, 'final.md')])
})

it('resumes a file request after a single inline episode without changing the prior revision basis', async () => {
  const f = await runtime()
  human(f.session, '精修第 3 集剧本，只在对话给我看')
  human(f.session, '导出 Word')
  await f.review('consistent', undefined, undefined, true)
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_BASELINE_REQUIRED')
  await f.service.remind(f.agent, signal)
  expect(f.injected.map(noticeText)).toEqual([MISSING_RECEIPT])
})

it('rebuilds a stale version-thirteen checkpoint after a user changes to explanation only', async () => {
  const f = await runtime()
  human(f.session, '继续，只解释改动原因')
  const key = 'muse.manuscript-delivery'
  const current = f.ctx.sessionProjections.checkpoint(f.session)[key]!
  const stale = { ...current, ver: 13,
    val: { ...z.record(z.string(), z.unknown()).parse(current.val), file_request: true, reminders_paused: false } }
  const restored = f.ctx.sessionProjections.restore({ [key]: stale }, f.session.snapshotEvents(),
    SessionLogOffset(0), f.session.header, SessionLogOffset(0))
  expect(restored.checkpoint[key]).toMatchObject({ ver: 14, val: { reminders_paused: true, file_request: false } })
})

it('keeps the current writing task when a later continuation explicitly asks for its file', async () => {
  const f = await runtime()
  human(f.session, '重写剧本，不要文件，只给聊天正文。')
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(0)
  human(f.session, '给我文件')
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(1)
})

it.each(['我的文件呢', '你给我文件', '把文件给我啊，混蛋', '现在把修改好的本子给我'])(
  'keeps the writing task and reminds once when the user only asks where the file is: %s', async (request) => {
    const f = await runtime()
    human(f.session, '重写剧本，不要文件，只给聊天正文。')
    await f.service.remind(f.agent, signal)
    expect(f.injected).toHaveLength(0)
    human(f.session, request)
    await f.service.remind(f.agent, signal)
    await f.service.remind(f.agent, signal)
    expect(f.injected).toHaveLength(1)
    expect(f.injected[0]!.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
      .toContain('当前没有已核实的本机文件交付回执')
  })

it.each([
  '重写剧本，不需要生成文件，只给聊天正文。',
  '仅解释这段外部执行标签 code_stdout 的含义。',
  '仅翻译剧本对白并导出Word，不改写剧情。',
  '整理本季采购情况，生成普通 Word 报告，不涉及剧本创作。',
])('does not continue ordinary explanations, inline writing or translation as missing files: %s', async (request) => {
  const f = await runtime()
  human(f.session, request)
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(0)
})

it('replays an older delivery checkpoint instead of retaining its report misclassification', async () => {
  const f = await runtime()
  human(f.session, '整理本季采购情况，生成普通 Word 报告，不涉及剧本创作。')
  const key = 'muse.manuscript-delivery'
  const current = f.ctx.sessionProjections.checkpoint(f.session)[key]!
  const stale = { ...current, ver: 2,
    val: { ...z.record(z.string(), z.unknown()).parse(current.val), writing: true, file_request: true } }
  const restored = f.ctx.sessionProjections.restore({ [key]: stale }, f.session.snapshotEvents(),
    SessionLogOffset(0), f.session.header, SessionLogOffset(0))
  expect(restored.checkpoint[key]).toMatchObject({ ver: 14, val: { writing: false, file_request: false } })
})

it('registers an undeclared or changed file as a draft at present and shows each file with its label', async () => {
  const f = await runtime()
  const direct = await f.present('最终稿')
  expect(direct.isError).toBe(false)
  expect(automaticModes(direct)).toEqual(['draft'])
  expect(shownDescriptions(f)).toEqual(['草稿：这版还没完成通读审校'])
  await expect(f.declare('draft')).rejects.toThrow('草稿交付必须说明')
  const declaration = await f.declare('draft', ['final.md'], '剧情尚未复核。')
  const declared = await f.present('模型自己写的说明')
  expect(declared.isError).toBe(false)
  expect(automaticModes(declared)).toEqual([])
  expect(shownDescriptions(f).at(-1)).toBe(declaration.files[0]!.label)
  await writeFile(join(f.root, 'final.md'), body + '\n甲：稍等。')
  const changed = await f.present(declaration.files[0]!.label)
  expect(changed.isError).toBe(false)
  expect(automaticModes(changed)).toEqual(['draft'])
})

it('names the call that clears each declaration refusal, and present registers a consistently reviewed file as reviewed', async () => {
  const f = await runtime()
  await expect(f.declare('reviewed')).rejects.toThrow('下一步：「final.md」的当前版本还没有 continuity 审校结果')
  await expect(f.declare('reviewed')).rejects.toThrow('manuscript_revision {"action":"continuity","task":')
  await f.review('issues')
  await expect(f.declare('reviewed')).rejects.toThrow('审校还有未解决的问题')
  await f.review('consistent')
  const presented = await f.present()
  expect(presented.isError).toBe(false)
  expect(automaticModes(presented)).toEqual(['reviewed'])
  expect(shownDescriptions(f)).toEqual(['已复核本文件全部提取正文（仅当前版本）'])
})

it('refuses to declare or present a script that carries writing-process leftovers, naming the lines', async () => {
  const f = await runtime()
  await writeFile(join(f.root, 'final.md'), body + '\nEOF\n```')
  await expect(f.declare('draft', ['final.md'], '未复核')).rejects.toThrow(/MANUSCRIPT_DELIVERY_CONTAMINATED: 没有登记交付。final\.md .*共 2 行：第12–13行/u)
  const presented = await f.present()
  expect(presented.isError).toBe(true)
  expect(JSON.stringify(presented.content)).toContain('第12行（heredoc 标记）「EOF」')
  await writeFile(join(f.root, 'final.md'), body)
  expect((await f.present()).isError).toBe(false)
})

it('requires fresh review dependencies and canonical uniqueness before declaring reviewed delivery', async () => {
  const f = await runtime()
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
  await f.review('consistent')
  const declaration = await f.declare('reviewed')
  expect(declaration.files[0]!.label).toBe('已复核本文件全部提取正文（仅当前版本）')
  expect((await f.present(declaration.files[0]!.label)).isError).toBe(false)
  await expect(f.declare('draft', ['final.md', './final.md'], '未复核')).rejects.toThrow('同一规范路径')
  await expect(f.declare('draft', Array.from({ length: 5 }, () => 'final.md'), '未复核')).rejects.toThrow('分批交付')
})

it('requires selected original and candidate materials before a continued revision can be declared reviewed', async () => {
  const f = await runtime()
  human(f.session, '继续')
  await f.review('consistent', undefined, undefined, true)
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_BASELINE_REQUIRED')
  const draft = await f.declare('draft', ['final.md'], '只完成最终稿内部核对，尚未对照原稿。')
  expect((await f.present(draft.files[0]!.label)).isError).toBe(false)
  await f.review('consistent')
  const reviewed = await f.declare('reviewed')
  expect((await f.present(reviewed.files[0]!.label)).isError).toBe(false)
})

it('permits a new screenplay to use a full internal review without inventing an original draft', async () => {
  const f = await runtime()
  human(f.session, '创作全新的三集短剧并交付文件。')
  await f.review('consistent', undefined, undefined, true)
  const declaration = await f.declare('reviewed')
  expect((await f.present(declaration.files[0]!.label)).isError).toBe(false)
})

it.each(['修改下剧本，保留新增台词并导出Word。', '帮我改一下这个剧本，保留新增台词并导出Word。'])('ordinary affirmative revisions reject a final-only review: %s', async (request) => {
  const f = await runtime()
  human(f.session, request)
  await f.review('consistent', undefined, undefined, true)
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_BASELINE_REQUIRED')
})

it.each(['修改下剧本，保留新增台词并导出Word。', '帮我改一下这个剧本，保留新增台词并导出Word。',
  'Edit the screenplay and give me a Word file.'])('ordinary affirmative revisions accept a separate current and candidate review: %s', async (request) => {
  const f = await runtime()
  human(f.session, request)
  await f.review('consistent')
  const declaration = await f.declare('reviewed')
  expect(declaration).toMatchObject({ mode: 'reviewed', files: [{ path: await realpath(join(f.root, 'final.md')) }] })
  expect((await f.present(declaration.files[0]!.label)).isError).toBe(false)
})

it('ordinary affirmative English editing registers a direct present as a draft', async () => {
  const f = await runtime()
  human(f.session, 'Edit the screenplay and give me a Word file.')
  expect(automaticModes(await f.present())).toEqual(['draft'])
})

it('ordinary affirmative English file delivery retains a missing-receipt reminder after a prose claim', async () => {
  const f = await runtime()
  human(f.session, 'Edit the screenplay and give me a Word file.')
  const text = 'The screenplay Word file is ready.'
  f.session.append('assistant/message', { turn: 1, step: 1,
    stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: [text] }],
    message: createAssistantMessage({ source: { provider: 'mock', model: 'writer' },
      content: [{ type: 'text', text }] }) }, { surfaceOp: 'append' })
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(1)
  expect(f.injected[0]!.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
    .toContain('当前没有已核实的本机文件交付回执')
})

it('ordinary affirmative intent refolds stale version-four false flags before the actual present guard', async () => {
  const f = await runtime()
  human(f.session, 'Edit the screenplay and give me a Word file.')
  const key = 'muse.manuscript-delivery'
  const current = f.ctx.sessionProjections.checkpoint(f.session)[key]!
  const stale = { ...current, ver: 4,
    val: { ...z.record(z.string(), z.unknown()).parse(current.val), writing: false, file_request: false } }
  const events = f.session.snapshotEvents()
  const restored = Session.create(f.session.id, events, f.session.header)
  f.ctx.sessionProjections.hydrate(restored, { [key]: stale }, events, SessionLogOffset(0))
  const agent: Agent = { ...f.agent, session: restored }
  const result = await executeModelToolFixture(f.ctx, { callId: ToolCallId(`restored-present-${++serial}`), name: 'present',
    arguments: { files: [{ path: 'final.md' }] }, agent, signal })
  expect(automaticModes(result)).toEqual(['draft'])
  expect(f.ctx.sessionProjections.checkpoint(restored)[key]).toMatchObject({ ver: 14, val: { writing: true, file_request: true } })
})

it('does not infer a new creation when only a continuation remains in restored human context', async () => {
  const previous = await runtime()
  const id = SessionId(`orphan-continuation-${++serial}`)
  const session = Session.create(id, [], { ...previous.session.header, id })
  session.append('turn/start', { turn: 1 })
  const f = await runtime({ root: previous.root, session })
  human(f.session, '继续')
  await f.review('consistent', undefined, undefined, true)
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_BASELINE_REQUIRED')
  const draft = await f.declare('draft', ['final.md'], '原任务要求不可恢复，暂交草稿。')
  expect((await f.present(draft.files[0]!.label)).isError).toBe(false)
})

it('rejects a persisted reviewed declaration that used only the final draft for a revision', async () => {
  const f = await runtime()
  await f.review('consistent', undefined, undefined, true)
  const legacy = { ...await f.declare('draft', ['final.md'], '旧版收据对照。'), mode: 'reviewed' }
  logResult(f.session, 'manuscript_revision', { action: 'delivery' }, legacy)
  expect(await f.present(legacy.files[0]!.label)).toMatchObject({ isError: true,
    error: { info: { code: 'MANUSCRIPT_DELIVERY_BASELINE_REQUIRED' } } })
})

it.each(['issues', 'unknown'] as const)('does not clear earlier %s with an unrelated partial consistent review', async (status) => {
  const f = await runtime()
  await f.review(status, { start: 1, end: 4 })
  await f.review('consistent', { start: 5, end: 8 })
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
  await f.review('consistent', { start: 1, end: 4 })
  const result = await f.declare('reviewed')
  expect(result.files[0]!.label).toBe('已复核正文第1–4行（仅此范围）')
})

it('recovers valid reviewed receipts by replay and ignores a truncated compaction replacement', async () => {
  const f = await runtime()
  const original = await f.review('consistent')
  f.session.append('tool/result', { ...original.data, message: { ...original.data.message, content: [{ type: 'text', text: '[compacted]' }] } },
    { surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq }, sourceEventSeqs: [original.seq] })
  const recovered = await runtime({ session: f.session, root: f.root })
  expect((await recovered.declare('reviewed')).files[0]!.file_sha256).toBe((await f.declare('reviewed')).files[0]!.file_sha256)
  expect((await recovered.present((await recovered.declare('reviewed')).files[0]!.label)).isError).toBe(false)
})

it('joins the actual presented event before the logged result and does not remind after success', async () => {
  const f = await runtime()
  logResult(f.session, 'write', { file_path: 'final.md' }, {})
  const result = await f.declare('draft', ['final.md'], '未复核')
  expect((await f.present(result.files[0]!.label)).isError).toBe(false)
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(0)
})

it('logs a bounded reminder, gives new human input priority and clears an unrelated task', async () => {
  const f = await runtime()
  logResult(f.session, 'write', { file_path: 'final.md' }, {})
  const newer = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '仅转换文件，不改写剧情。' }] })
  f.agent.inbox.append('next-step', newer)
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(0)
  f.agent.inbox.clear()
  await f.service.remind(f.agent, signal)
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(1)
  expect(f.injected[0]!.source).toMatchObject({ kind: 'muse-manuscript', form: 'notice' })
  human(f.session, '仅把已有剧本转换为Word，不创作或修订剧情。')
  expect((await f.present()).isError).toBe(false)
})

it('drains an in-flight read on owner unload and refuses new operations', async () => {
  const f = await runtime()
  let entered!: () => void
  const reading = new Promise<void>((resolveEntered) => { entered = resolveEntered })
  vi.spyOn(Reader, 'readManuscript').mockImplementation(async (_path, _cwd, _limits, readSignal) => {
    entered()
    await new Promise<void>((_resolve, reject) => {
      readSignal.addEventListener('abort', () => { reject(new Error('Manuscript delivery owner was disposed')) }, { once: true })
    })
    throw Error('unreachable')
  })
  const request = f.service.declare(['final.md'], 'draft', '未复核', f.agent, signal)
  const rejected = expect(request).rejects.toThrow('owner was disposed')
  await reading
  await f.owner.dispose()
  await rejected
  await expect(f.service.declare(['final.md'], 'draft', '未复核', f.agent, signal)).rejects.toThrow('owner was disposed')
})

it('does not reuse another Session declaration in the same working directory', async () => {
  const f = await runtime()
  await f.declare('draft', ['final.md'], '未复核')
  const id = SessionId(`delivery-independent-${++serial}`)
  const session = Session.create(id, [], { ...f.session.header, id })
  const independent = await runtime({ session, root: f.root })
  independent.session.append('turn/start', { turn: 1 })
  human(independent.session, '重写三集短剧剧本，交付最终文件。')
  // The other Session's draft declaration is not reused: this present registers the file itself.
  expect(automaticModes(await independent.present())).toEqual(['draft'])
})


it('bounds unresolved reference versions conservatively until the target bytes change', async () => {
  const f = await runtime()
  for (let index = 1; index <= 12; index++) await f.review('unknown', undefined, index.toString(16).padStart(64, '0'))
  expect(f.ctx.sessionProjections.checkpoint(f.session)['muse.manuscript-delivery']?.val)
    .toMatchObject({ rows: [{ unresolved_overflow: true }] })
  const checkpoint = z.object({ rows: z.array(z.object({ unresolved: z.array(z.unknown()) })) })
    .parse(f.ctx.sessionProjections.checkpoint(f.session)['muse.manuscript-delivery']?.val)
  expect(checkpoint.rows[0]!.unresolved.length).toBeLessThanOrEqual(config.maxDocuments)
  await f.review('consistent')
  await expect(f.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
  expect((await f.declare('draft', ['final.md'], '审校历史超过当前可合并范围，尚未核实。')).mode).toBe('draft')
  await writeFile(join(f.root, 'final.md'), body + '\n甲：再见。')
  await f.review('consistent')
  expect((await f.declare('reviewed')).mode).toBe('reviewed')
})

it('restores its checkpoint suffix with delivery completion and reminder counts unchanged', async () => {
  const f = await runtime()
  logResult(f.session, 'write', { file_path: 'final.md' }, {})
  await f.service.remind(f.agent, signal)
  const checkpoint = f.ctx.sessionProjections.checkpoint(f.session)
  const base = f.session.snapshotEvents().length
  const declared = await f.declare('draft', ['final.md'], '未复核')
  await f.present(declared.files[0]!.label)
  const events = f.session.snapshotEvents()
  const { SessionLogOffset } = await import('@deepseek-ai/dsh-session')
  const restored = f.ctx.sessionProjections.restore(checkpoint, events.slice(base), SessionLogOffset(base),
    f.session.header, SessionLogOffset(0))
  expect(restored.checkpoint['muse.manuscript-delivery']).toEqual(f.ctx.sessionProjections.checkpoint(f.session)['muse.manuscript-delivery'])
  expect(restored.checkpoint['muse.manuscript-delivery']?.val).toMatchObject({ corrections: 1, rows: [{ presented: true }] })
})

it('also pairs a logged successful result with its later actual presented event', async () => {
  const f = await runtime()
  const declared = await f.declare('draft', ['final.md'], '未复核')
  const id = ToolCallId('reverse-order-present')
  f.session.append('tool/call', { turn: 1, step: 1, callId: id, name: 'present', arguments: JSON.stringify({ files: [{ path: 'final.md' }] }) })
  f.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId: id, isError: false,
    content: [{ type: 'text', text: JSON.stringify({ manuscript_delivery_receipt: { task_id: declared.task_id, call_id: id, mode: declared.mode, files: declared.files } }) }] }) }, { surfaceOp: 'append' })
  expect(f.ctx.sessionProjections.checkpoint(f.session)['muse.manuscript-delivery']?.val).toMatchObject({ rows: [{ presented: false }] })
  f.session.append('deliverables/presented', { turn: 1, callId: id, files: [{ path: 'final.md', description: declared.files[0]!.label }] })
  expect(f.ctx.sessionProjections.checkpoint(f.session)['muse.manuscript-delivery']?.val).toMatchObject({ rows: [{ presented: true }] })
})


it.each(['delayed', 'rejected', 'disposed'] as const)('handles %s projection readiness before exposing hooks', async (mode) => {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  // The spy calls the method with its actual registry receiver.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const original = SessionProjectionRegistry.prototype.register
  let entered!: () => void
  let release!: () => void
  const started = new Promise<void>((resolveStarted) => { entered = resolveStarted })
  const released = new Promise<void>((resolveReleased) => { release = resolveReleased })
  vi.spyOn(SessionProjectionRegistry.prototype, 'register').mockImplementationOnce(async function (this: SessionProjectionRegistry, definition) {
    entered()
    await released
    if (mode === 'rejected') throw Error('Controlled registration failure')
    return original.call(this, definition)
  })
  let ready = false
  let failure: unknown
  let service: ManuscriptDelivery | undefined
  const owner = ctx.plugin(Object.assign(async (inner: Context) => {
    try { service = await createManuscriptDelivery(inner, config); ready = true }
    catch (error) { failure = error; throw error }
  }, { inject: ['tools', 'sessionProjections'] }))
  await started
  expect(ready).toBe(false)
  const unloading = mode === 'disposed' ? owner.dispose() : undefined
  release()
  try { await owner } catch (error) { expect(error).toBeInstanceOf(Error) }
  await unloading
  if (mode === 'delayed') {
    expect(ready).toBe(true)
    await service?.dispose()
  } else {
    expect(ready).toBe(false)
    expect(failure).toBeInstanceOf(Error)
  }
})


it('retains a protected present execution until owner unload cancels its actual body', async () => {
  const f = await runtime()
  const declaration = await f.declare('draft', ['final.md'], '未复核')
  let entered!: () => void
  let release!: () => void
  const bodyEntered = new Promise<void>((resolveEntered) => { entered = resolveEntered })
  const released = new Promise<void>((resolveReleased) => { release = resolveReleased })
  f.ctx.on('tools/execute', async (exec, next) => {
    if (exec.name === 'present') { entered(); await released }
    return next()
  })
  const request = f.present(declaration.files[0]!.label)
  await bodyEntered
  const unloading = f.owner.dispose()
  await writeFile(join(f.root, 'final.md'), body + '\n甲：改稿。')
  release()
  expect((await request).isError).toBe(true)
  await unloading
  expect(f.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(0)
})

it('recovers reviewed PTC facts from canonical metadata while preview-only text cannot approve delivery', async () => {
  const source = await runtime()
  const baseline = source.session.snapshotEvents()
  const reviewed = await source.review('consistent')
  const text = reviewed.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  const metadata = manuscriptDeliveryMetadata(text)
  expect(metadata).not.toBeNull()
  const fresh = () => Session.create(source.session.id, baseline, source.session.header)
  const f = await runtime({ session: fresh(), root: source.root })
  const negative = await runtime({ session: fresh(), root: source.root })
  const parent = ToolCallId('ptc-root')
  const reviewId = ToolCallId('ptc-root:ptc:1')
  for (const current of [f, negative]) {
    const data = { rootCallId: parent, parentCallId: parent, subCallId: reviewId, name: 'manuscript_revision', arguments: { action: 'continuity' } }
    current.session.append('tool/ptc-dispatch-start', data)
    current.session.append('tool/ptc-dispatch', { ...data, isError: false, content: [{ type: 'text', text: '[spilled preview]' }],
      ...(current === f && metadata !== null ? { meta: metadata } : {}) })
  }
  await expect(negative.declare('reviewed')).rejects.toThrow('MANUSCRIPT_DELIVERY_REVIEW_REQUIRED')
  const declaration = await f.service.declare(['final.md'], 'reviewed', undefined, f.agent, signal)
  const declarationMeta = manuscriptDeliveryMetadata(JSON.stringify(declaration))
  const declarationId = ToolCallId('ptc-root:ptc:2')
  const data = { rootCallId: parent, parentCallId: parent, subCallId: declarationId, name: 'manuscript_revision', arguments: { action: 'delivery' } }
  f.session.append('tool/ptc-dispatch-start', data)
  f.session.append('tool/ptc-dispatch', { ...data, isError: false, content: [{ type: 'text', text: '[spilled preview]' }],
    ...(declarationMeta === null ? {} : { meta: declarationMeta }) })
  const recovered = await runtime({ session: f.session, root: f.root })
  expect((await recovered.present(declaration.files[0]!.label)).isError).toBe(false)
})

const REMINDER_TAIL = '请核对最终文件后用 present 交付：未声明的文字稿会在 present 时按实际核对结果自动登记（当前版本有一致审校的登记为已复核，否则为草稿），文件交付说明由程序按标签填写；视频转写先用 manuscript_revision delivery（source_mode: video，给出 video_dir）登记再 present。局部审校只能注明实际范围，不需逐项请用户批准。不要凭回复文字声称文件已完成交付。'
const MISSING_RECEIPT = '本轮用户要求实际剧本文件，但当前没有已核实的本机文件交付回执。请先确认已有执行或任务的结果，再实际生成、回读并交付文件；不要重复启动已有任务。代码块、外部执行标签和文本链接不代表 Muse 已在本机执行或生成文件。文件不存在时如实说明，不猜测路径或声称文件已完成；能够继续时完成真实工具调用，核对最终版本后 present，未登记的文件会按核对结果自动登记。'

function noticeText(message: UserMessage | undefined): string | undefined {
  return message?.content.filter(block => block.type === 'text')[0]?.text
}

/** A delegated child of the runtime's Session, in the same owner, with the parent's working directory. */
async function subagent(f: Awaited<ReturnType<typeof runtime>>, task = '写第2集短剧剧本，保存为 Markdown 文件。') {
  const id = SessionId(`delivery-child-${++serial}`)
  const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd: f.root, isSeeded: false,
    origin: 'subagent', parentSession: f.session.id, delegationDepth: 1 })
  const injected: UserMessage[] = []
  let scope!: Scope
  const agent: Agent = { id: session.id, session, options: {}, model: unsupportedModel(), inbox: createInboxStub(), status: 'idle',
    get ctx() { return scope.ctx }, send() {}, followup() {}, steer: () => ({ outcome: Promise.resolve({ status: 'rejected' }) }),
    inject(message) { injected.push(message); session.append('user/message', message, { surfaceOp: 'append' }) },
    cancel() {}, runMaintenance: work => work(signal), whenIdle: () => Promise.resolve() }
  await f.ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, agent) }, { inject: ['tools'] }))
  await f.ctx.agents.register(agent)
  session.append('turn/start', { turn: 1 })
  human(session, task)
  return { agent, session, injected }
}

/** The modes of the files a present call registered itself, from its logged receipt. */
function automaticModes(result: { content: readonly { type: string; text?: string }[] }): string[] {
  const receipt = result.content.flatMap(block => block.type === 'text' && block.text?.includes('manuscript_delivery_receipt') ? [block.text] : [])[0]
  if (receipt === undefined) return []
  return z.object({ manuscript_delivery_receipt: z.object({ automatic: z.array(z.object({ mode: z.string() })).optional() }) })
    .parse(JSON.parse(receipt)).manuscript_delivery_receipt.automatic?.map(entry => entry.mode) ?? []
}

function shownDescriptions(f: Awaited<ReturnType<typeof runtime>>): (string | undefined)[] {
  return f.session.snapshotEvents().flatMap(event => event.type === 'deliverables/presented' ? event.data.files.map(file => file.description) : [])
}

function trackedOutputs(f: Awaited<ReturnType<typeof runtime>>): string[] {
  return z.object({ outputs: z.array(z.string()) }).parse(f.ctx.sessionProjections.checkpoint(f.session)['muse.manuscript-delivery']?.val).outputs
}

it.each([
  ['单集精修第10集\n第10集\n10-1 站台 日 外\n▲甲来到站台。\n甲：到了。', 0],
  ['精修第10集，写回正文', 1],
] as const)('reminds about a written screenplay only when a single-episode request also asks to write it back: %s', async (request, reminders) => {
  const f = await runtime()
  human(f.session, request)
  logResult(f.session, 'write', { file_path: 'final.md' }, {})
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(reminders)
})

it('names only the main Session outputs in the unchanged reminder text when no sub-agent reported files', async () => {
  const f = await runtime()
  logResult(f.session, 'write', { file_path: 'final.md' }, {})
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(1)
  expect(noticeText(f.injected[0])).toBe(`以下明确输出的剧本文件尚未成功 present：${await realpath(join(f.root, 'final.md'))}。${REMINDER_TAIL}`)
})

it('gives sub-agents no reminder and lists their undelivered workspace files once in the main Session reminder', async () => {
  const f = await runtime()
  await writeFile(join(f.root, 'ep2.md'), body)
  logResult(f.session, 'write', { file_path: 'final.md' }, {})
  const first = await subagent(f), second = await subagent(f, '写第2集短剧剧本，另存一份。')
  logResult(first.session, 'write', { file_path: 'ep2.md' }, {})
  logResult(first.session, 'write', { file_path: 'final.md' }, {})
  logResult(second.session, 'write', { file_path: join(f.root, 'ep2.md') }, {})
  await f.service.remind(first.agent, signal)
  await f.service.remind(second.agent, signal)
  expect(first.injected).toHaveLength(0)
  expect(second.injected).toHaveLength(0)
  await f.service.remind(f.agent, signal)
  expect(f.injected).toHaveLength(1)
  expect(noticeText(f.injected[0])).toBe(`以下明确输出的剧本文件尚未成功 present：${await realpath(join(f.root, 'final.md'))}。`
    + `子代理在本工作区写出、尚未 present 的剧本文件：${await realpath(join(f.root, 'ep2.md'))}。${REMINDER_TAIL}`)
})

it('does not list own or sub-agent outputs outside the Session workspace root', async () => {
  const f = await runtime()
  const other = await mkdtemp(join(tmpdir(), 'muse-delivery-other-drama-'))
  cleanups.push(() => rm(other, { recursive: true, force: true }))
  await writeFile(join(other, 'ep1.md'), body)
  logResult(f.session, 'write', { file_path: join(other, 'ep1.md') }, {})
  const child = await subagent(f)
  logResult(child.session, 'write', { file_path: join(other, 'ep1.md') }, {})
  await f.service.remind(child.agent, signal)
  await f.service.remind(f.agent, signal)
  expect(f.injected.map(noticeText)).toEqual([MISSING_RECEIPT])
})

it('drops sub-agent reports made for an earlier task of the main Session', async () => {
  const f = await runtime()
  await writeFile(join(f.root, 'ep2.md'), body)
  const child = await subagent(f)
  logResult(child.session, 'write', { file_path: 'ep2.md' }, {})
  await f.service.remind(child.agent, signal)
  human(f.session, '重写另一部短剧剧本，交付最终文件。')
  await f.service.remind(f.agent, signal)
  expect(f.injected.map(noticeText)).toEqual([MISSING_RECEIPT])
})

it('starts a new output list when a continuation names another drama, and keeps it for the same drama or a bare continuation', async () => {
  const f = await runtime()
  await mkdir(join(f.root, '剧A'))
  await writeFile(join(f.root, '剧A', 'ep1.md'), body)
  const tracked = join(f.root, '剧A', 'ep1.md')
  logResult(f.session, 'write', { file_path: '剧A/ep1.md' }, {})
  for (const text of ['继续', '继续，把《剧A》第2集也写完', `继续：${join(f.root, '剧A', 'ep2.md')}`]) {
    human(f.session, text)
    expect(trackedOutputs(f)).toEqual([tracked])
  }
  human(f.session, '继续，写《剧B》第1集')
  expect(trackedOutputs(f)).toEqual([])
  logResult(f.session, 'write', { file_path: '剧A/ep1.md' }, {})
  human(f.session, '继续：剧B/ep1.md')
  expect(trackedOutputs(f)).toEqual([])
  await f.service.remind(f.agent, signal)
  expect(f.injected.map(noticeText)).toEqual([MISSING_RECEIPT])
})

it('tracks a Word export by default and leaves an export with register false untracked and unreminded', async () => {
  const f = await runtime()
  const output = join(f.root, 'final.docx')
  logResult(f.session, 'screenplay_export_docx', { inputs: [join(f.root, 'final.md')], output, register: false }, { output })
  expect(trackedOutputs(f)).toEqual([])
  logResult(f.session, 'screenplay_export_docx', { inputs: [join(f.root, 'final.md')], output, register: true }, { output })
  expect(trackedOutputs(f)).toEqual([output])
  const defaulted = await runtime()
  const word = join(defaulted.root, 'final.docx')
  logResult(defaulted.session, 'screenplay_export_docx', { inputs: [join(defaulted.root, 'final.md')], output: word }, { output: word })
  expect(trackedOutputs(defaulted)).toEqual([word])
})
