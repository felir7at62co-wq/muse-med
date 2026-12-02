/** Grounded citations, real isolated review loops, bounded requests and awaited cancellation. */
import { unlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import { createUserMessage, ReasoningEffortId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Subagents from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { ManuscriptNotes } from '../src/manuscript-notes.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { continuityFilesUnchanged, installManuscriptContinuityPreset, ManuscriptContinuity,
  buildContinuityOutputSchema, CONTINUITY_OUTPUT_SCHEMA, CONTINUITY_REVIEW_PRESET,
  validateContinuityAssessment, type ContinuityAssessment, type ContinuityTarget,
  type ManuscriptContinuityConfig } from '../src/manuscript-continuity.ts'
import * as ReviewPreset from '../src/manuscript-continuity-preset.ts'
import * as Reader from '../src/manuscript-document.ts'
import { buildEpisodePlan } from '../src/manuscript-episode-checks.ts'
import { readManuscriptMaterials, type ManuscriptMaterialsDocument } from '../src/manuscript-materials.ts'

const contexts: Context[] = [], roots: string[] = []
const signal = new AbortController().signal
const config: ManuscriptContinuityConfig = { maxFileBytes: 65536, maxTextChars: 20000,
  maxNotes: 256, maxNoteChars: 40000, maxVersions: 256, maxVersionBytes: 1024 * 1024,
  maxLedgerBytes: 1024 * 1024, lockWaitMs: 5000,
  maxDocuments: 8, maxMaterialChars: 40000, continuityMaxRequests: 3,
  continuityMaxOutputTokens: 4096, continuityTimeoutMs: 120000, continuityMaxFindings: 8,
  continuityMaxCorrections: 1, continuityMaxEpisodeChecks: 12, continuityMaxConcurrentReviews: 4, continuityMaxWindowRetries: 0,
  videoEvidenceWindowSeconds: 8, videoEvidenceMaxScenes: 4, videoEvidenceMaxFrames: 4,
  videoEvidenceMaxBytes: 256 * 1024, videoEvidenceMaxTranscriptBytes: 2 * 1024 * 1024,
  repeatMinChars: 32, repeatMaxSeedPairs: 50000, repeatMaxCandidates: 12, repeatMaxOutputChars: 20000 }
const text = '第1集\n1-1 门口 日 外\n▲甲尚未进门。\n第2集\n2-1 主卧 日 内\n▲甲已经拆开旧床。'

afterEach(async () => {
  vi.useRealTimers()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function materialFixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-continuity-')); roots.push(root)
  await writeFile(join(root, 'current.md'), text)
  const materials = await readManuscriptMaterials([{ role: 'current', path: 'current.md' }], root, config, signal)
  const current = materials.documents[0]!
  const target: ContinuityTarget = { role: current.role, path: current.path,
    file_sha256: current.file_sha256, text_sha256: current.text_sha256 }
  return { root, materials, current, target }
}

function issue(document: ManuscriptMaterialsDocument): ContinuityAssessment {
  return { status: 'issues', unknowns: [], findings: [{ category: 'character_state', description: '进门前后的人物位置缺少衔接。',
    evidence: [3, 6].map(line => ({ role: document.role, path: document.path,
      file_sha256: document.file_sha256, text_sha256: document.text_sha256,
      line, quote: document.lines.find(value => value.number === line)!.text })) }] }
}

function reasoningResponse(finish: 'stop' | 'max-tokens' = 'stop'): StreamChunk[] {
  return [{ type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'I have reviewed the supplied lines but have not submitted the tool result.' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Review analysis remains separate from the result.' } },
    { type: 'finish', reason: { kind: finish } }]
}

it('accepts two exact target locations and keeps the assessment limited to the supplied material', async () => {
  const { materials, current, target } = await materialFixture()
  expect(validateContinuityAssessment(issue(current), materials, target, 8)).toMatchObject({ status: 'issues', reason: 'reviewed' })
  expect(validateContinuityAssessment({ status: 'consistent', findings: [], unknowns: [] }, materials, target, 8))
    .toEqual({ status: 'consistent', findings: [], unknowns: [], reason: 'reviewed' })
})

it('keeps waived look and prop differences beside a consistent judgment without turning them into issues', async () => {
  const { materials, target } = await materialFixture()
  const waived = ['颈圈正中前一场写金色饰片，后一场写灰白纱花。']
  expect(validateContinuityAssessment({ status: 'consistent', findings: [], unknowns: [], waived }, materials, target, 8))
    .toEqual({ status: 'consistent', findings: [], unknowns: [], waived, reason: 'reviewed' })
  expect(validateContinuityAssessment({ status: 'issues', findings: [], unknowns: [], waived }, materials, target, 8).status)
    .toBe('unknown')
  expect(validateContinuityAssessment({ status: 'consistent', findings: [], unknowns: [], waived: [' '] }, materials, target, 8))
    .toMatchObject({ status: 'unknown', reason: 'invalid_result' })
})

function episodeCheck(document: ManuscriptMaterialsDocument) {
  return { from_episode: 1, to_episode: 2, status: 'consistent' as const,
    explanation: '普通场景切换未构成有证据的矛盾；人物此前尚未进门、后续已在室内，不据此强加过场戏。',
    evidence: [3, 6].map(line => ({ role: document.role, path: document.path, file_sha256: document.file_sha256,
      text_sha256: document.text_sha256, line, quote: document.lines.find(item => item.number === line)!.text })) }
}

it('requires exact pair coverage instead of accepting an empty global consistent assessment', async () => {
  const { materials, current, target } = await materialFixture(), plan = buildEpisodePlan(current)
  const empty = { status: 'consistent', findings: [], unknowns: [] }
  expect(validateContinuityAssessment(empty, materials, target, 8, plan).status).toBe('unknown')
  const report = { ...empty, episode_checks: [episodeCheck(current)] }
  expect(validateContinuityAssessment(report, materials, target, 8, plan)).toMatchObject({ status: 'consistent', reason: 'reviewed' })
  expect(validateContinuityAssessment(report, materials, target, 8).status).toBe('unknown')
  expect(validateJsonSchemaValue(buildContinuityOutputSchema(materials, plan), empty).length).toBeGreaterThan(0)
  expect(validateJsonSchemaValue(buildContinuityOutputSchema(materials, plan), report)).toEqual([])
})

it('records the Host pair schedule and both-side assessment in the real isolated review', async () => {
  let request: GenerateOptions | undefined
  const fixture = await runtime([(options) => {
    request = options
    return toolCallResponse('episode-result', 'structured_output', { status: 'consistent', findings: [], unknowns: [],
      episode_checks: [episodeCheck(fixture.current)] })
  }])
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对集间实际承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', episode_plan: { checks: [{ from_episode: 1, to_episode: 2 }] },
    episode_checks: [{ status: 'consistent', evidence: [{ line: 3 }, { line: 6 }] }] })
  expect(request?.tools?.[0]?.parameters.required).toContain('episode_checks')
  expect(JSON.stringify(request?.messages)).toContain('For changed events, check later references visible in the supplied ranges')
  expect(fixture.childSessions[0]?.snapshotEvents().some(event => event.type === 'user/message'
    && JSON.stringify(event.data).includes('episode_plan'))).toBe(true)
})

it('returns unknown without starting a reviewer when no complete adjacent episode pair was read', async () => {
  const fixture = await runtime([])
  expect(await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md', lines: { start: 1, end: 2 } }],
    '只读前两行', fixture.parent, signal)).toMatchObject({ status: 'unknown', reason: 'cross_episode_scope', reviewer: { requests: 0 } })
  expect(fixture.childSessions).toEqual([])
})

it('reviews complete selected text in a real child even when the literal scan has no candidates', async () => {
  let request: GenerateOptions | undefined
  const fixture = await runtime([(options) => {
    request = options
    return toolCallResponse('semantic-zero-literal', 'structured_output', { status: 'consistent', findings: [], unknowns: [], repeat_checks: [] })
  }])
  const result = await fixture.service.reviewRepetitions([{ role: 'current', path: 'current.md' }], '检查换词重演', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', repetition_review: true,
    repeat_scan: { candidates: [], coverage: { complete: true } }, reviewer: { requests: 1 } })
  expect(JSON.stringify(request?.messages)).toContain('▲甲尚未进门。')
  expect(JSON.stringify(request?.messages)).toContain('▲甲已经拆开旧床。')
  expect(request?.tools?.[0]?.parameters.required).toContain('repeat_checks')
})

it('returns unknown without spending a model request when literal pair enumeration exceeds its budget', async () => {
  const fixture = await runtime([], { repeatMaxSeedPairs: 1 })
  await writeFile(join(fixture.root, 'current.md'), '甲乙丙丁'.repeat(80))
  expect(await fixture.service.reviewRepetitions([{ role: 'current', path: 'current.md' }], '检查重复剧情', fixture.parent, signal))
    .toMatchObject({ status: 'unknown', reason: 'repetition_scan_incomplete', repeat_scan: { coverage: { complete: false } }, reviewer: { requests: 0 } })
  expect(fixture.childSessions).toEqual([])
})

it.each(['quote', 'line', 'file_sha256', 'text_sha256', 'role'] as const)('rejects the entire result when %s is fabricated', async (key) => {
  const { materials, current, target } = await materialFixture()
  const report = issue(current), evidence = report.findings[0]!.evidence[0]!
  if (key === 'line') evidence.line = 99
  else if (key === 'role') evidence.role = 'candidate'
  else if (key === 'quote') evidence.quote = '没有出现在原稿的描述。'
  else evidence[key] = '0'.repeat(64)
  const rejected = validateContinuityAssessment(report, materials, target, 8)
  expect(rejected).toMatchObject({ status: 'unknown', reason: 'invalid_evidence', findings: [] })
  // 2026-12-01 adaptation team: a rejection that repeated the reviewer's quotation looked like manuscript text. It names the
  // location and what the file says there instead.
  expect(rejected.unknowns[0]).toContain('the reviewer\'s quotation is not repeated here')
  expect(rejected.unknowns[0]).not.toContain('没有出现在原稿的描述')
  if (key === 'quote') expect(rejected.unknowns[0]).toMatch(/line \d+, which actually reads "/u)
  if (key === 'line') expect(rejected.unknowns[0]).toContain('line 99, which is not among the supplied lines')
})

it('rejects duplicate anchors, missing target evidence, excess findings and inconsistent status', async () => {
  const { materials, current, target } = await materialFixture()
  const repeated = issue(current)
  repeated.findings[0]!.evidence[1] = repeated.findings[0]!.evidence[0]!
  expect(validateContinuityAssessment(repeated, materials, target, 8).reason).toBe('invalid_evidence')
  const unrelatedTarget = { ...target, role: 'candidate' as const, path: `${target.path}.candidate.md` }
  expect(validateContinuityAssessment(issue(current), materials, unrelatedTarget, 8).reason).toBe('invalid_evidence')
  expect(validateContinuityAssessment(issue(current), materials, target, 0).reason).toBe('invalid_result')
  expect(validateContinuityAssessment({ ...issue(current), status: 'consistent' }, materials, target, 8).status).toBe('unknown')
  expect(validateContinuityAssessment({ status: 'unknown', findings: [], unknowns: [] }, materials, target, 8).reason).toBe('invalid_result')
  expect(validateContinuityAssessment(undefined, materials, target, 8).reason).toBe('invalid_result')
})

it('does not accept a quote from an unread line and invalidates raw file changes after a receipt', async () => {
  const { root, materials, current, target } = await materialFixture()
  const partial = { ...materials, documents: [{ ...current, lines: current.lines.filter(line => line.number <= 3) }] }
  expect(validateContinuityAssessment(issue(current), partial, target, 8).reason).toBe('invalid_evidence')
  expect(await continuityFilesUnchanged(materials.documents, config, signal)).toBe(true)
  await writeFile(join(root, 'current.md'), text.replace('尚未', '已经'))
  expect(await continuityFilesUnchanged(materials.documents, config, signal)).toBe(false)
})

it('restricts the real tool schema to supplied identities without changing the static result vocabulary', async () => {
  const { materials, current } = await materialFixture()
  const wrong = issue(current)
  wrong.findings[0]!.evidence[0]!.role = 'reference'
  expect(validateJsonSchemaValue(CONTINUITY_OUTPUT_SCHEMA, wrong)).toEqual([])
  expect(validateJsonSchemaValue(buildContinuityOutputSchema(materials), wrong).length).toBeGreaterThan(0)
  expect(validateJsonSchemaValue(buildContinuityOutputSchema(materials), issue(current))).toEqual([])
  expect(validateJsonSchemaValue(CONTINUITY_OUTPUT_SCHEMA, wrong)).toEqual([])
})

it.each(['role', 'quote'] as const)('keeps strict Host %s checks when all three document roles are actually supplied', async (field) => {
  const { root } = await materialFixture()
  await writeFile(join(root, 'reference.md'), text)
  await writeFile(join(root, 'candidate.md'), text)
  const materials = await readManuscriptMaterials([
    { role: 'current', path: 'current.md' }, { role: 'reference', path: 'reference.md' }, { role: 'candidate', path: 'candidate.md' },
  ], root, config, signal)
  const candidate = materials.documents.find(document => document.role === 'candidate')!
  const report = issue(candidate), anchor = report.findings[0]!.evidence[0]!
  if (field === 'role') anchor.role = 'reference'
  else anchor.quote = '这句在对应行中不存在。'
  expect(validateJsonSchemaValue(buildContinuityOutputSchema(materials), report)).toEqual([])
  expect(validateContinuityAssessment(report, materials, candidate, 8))
    .toMatchObject({ status: 'unknown', reason: 'invalid_evidence', findings: [] })
})

async function runtime(script: ConstructorParameters<typeof MockAdapter>[0], overrides: Partial<ManuscriptContinuityConfig> = {},
  modelMaxTokens?: number) {
  const fixture = await materialFixture(), ctx = new Context(); contexts.push(ctx)
  ctx.baseUrl = pathToFileURL(fixture.root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.internal = { version: 'v2', loadCache: new Map(),
    register() { throw Error('Unexpected loader hooks') }, getOrCreateModuleJob() { throw Error('Unexpected loader job') },
    resolveSync() { throw Error('Unexpected loader resolution') }, load() { throw Error('Unexpected loader load') },
    async import(specifier: string) {
      if (specifier === new URL('../src/manuscript-continuity-preset.ts', import.meta.url).href) return ReviewPreset
      throw Error(`Unexpected review module ${specifier}`)
    } }
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(Persistence, { root: join(fixture.root, 'sessions') })
  await ctx.plugin(Subagents)
  await ctx.plugin(Spawn)
  await ctx.plugin(AgentPresets, { default: 'editing-parent' })
  await ctx.agentPresets.register({ id: 'editing-parent', plugins: [] })
  const removePreset = await installManuscriptContinuityPreset(ctx, { ...config, ...overrides })
  const adapter = new MockAdapter([textResponse('Parent-only history.'), ...script], {
    efforts: [{ id: ReasoningEffortId('high'), name: 'High' }], defaultEffort: ReasoningEffortId('high'),
  }, modelMaxTokens)
  ctx.llm.registerAdapter(['mock'], adapter)
  const handle = await ctx.agents.create({ sessionId: SessionId('editing-parent'),
    meta: { cwd: fixture.root, agentPreset: 'editing-parent' }, agentOptions: { provider: 'mock', model: 'old-route' },
    setup: async (agentCtx) => {
      await ctx.agentPresets.mount(agentCtx, 'editing-parent')
      agentCtx.tools.restrict({ futureAllow: ['parent_tool'], includeOwn: true })
    } })
  const parent = handle.agent
  parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '保持原有事实，检查事件先后。' }] }))
  await parent.whenIdle()
  parent.model.select({ provider: 'mock', model: 'selected-review-model', reasoningEffort: ReasoningEffortId('high') })
  const childSessions: Session[] = []
  ctx.on('session/created', (session) => { if (session.header.parentSession === parent.id) childSessions.push(session) })
  let service: ManuscriptContinuity | undefined
  const owner = await ctx.plugin(Object.assign((ownerCtx: Context) => {
    const instance = new ManuscriptContinuity(ownerCtx, { ...config, ...overrides })
    service = instance
    ownerCtx.effect(() => () => instance.dispose())
  }, { inject: ['agents', 'subagents'] }))
  if (service === undefined) throw Error('Review service did not initialize')
  return { ...fixture, ctx, parent, adapter, childSessions, service, owner, removePreset }
}

it('provides retained earlier human requirements to the isolated reviewer after a different later request', async () => {
  let encoded = ''
  const fixture = await runtime([(options) => {
    encoded = JSON.stringify(options.messages)
    return toolCallResponse('notes-review', 'structured_output', { status: 'consistent', findings: [], unknowns: [] })
  }])
  const notes = await new ManuscriptNotes(config).capture(['current.md'], fixture.parent, signal)
  const later = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '把第一集对白润色自然，第三集不要动。' }] })
  fixture.parent.session.append('user/message', later, { surfaceOp: 'append' })
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '核对当前范围', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', notes_sha256: notes.notes_sha256 })
  expect(encoded).toContain('revision_notes')
  expect(encoded).toContain('保持原有事实，检查事件先后。')
  expect(encoded).toContain('把第一集对白润色自然，第三集不要动。')
  expect(encoded).not.toContain('Parent-only history.')
})

it('returns unknown if retained notes are first captured during an in-flight review', async () => {
  const fixture = await runtime([toolCallResponse('stale-notes-review', 'structured_output', { status: 'consistent', findings: [], unknowns: [] })])
  fixture.ctx.on('llm/stream', async function* (options, next) {
    if (options.sessionId !== fixture.parent.id) await new ManuscriptNotes(config).capture(['current.md'], fixture.parent, signal)
    yield* next()
  })
  expect(await fixture.service.review([{ role: 'current', path: 'current.md' }], '核对当前范围', fixture.parent, signal))
    .toMatchObject({ status: 'unknown', reason: 'notes_changed' })
})

it('uses the newly selected model in a real isolated child and records its material prompt and structured result', async () => {
  let request: GenerateOptions | undefined
  const fixture = await runtime([(options) => {
    request = options
    return toolCallResponse('review-result', 'structured_output', { status: 'consistent', findings: [], unknowns: [] })
  }])
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查前后衔接', fixture.parent, signal)
  expect(request?.tools?.map(tool => tool.name)).toEqual(['structured_output'])
  const encoded = request?.messages.flatMap(message => message.role === 'user'
    ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []).join('\n')
  expect(encoded).toContain('保持原有事实，检查事件先后。')
  expect(encoded).not.toContain('Parent-only history.')
  expect(encoded).toContain('whose cited statements cannot both be true in the relevant time and circumstances')
  expect(encoded).toContain('An omitted routine action, an ordinary scene cut, or one location contained in another')
  expect(encoded).toContain('do not require extra scenes for ordinary transitions')
  expect(encoded).toContain('lie or deliberate concealment as an established narrated fact without supporting text')
  expect(encoded).toContain('Evaluate explicitly timed recollections in their own time')
  expect(encoded).toContain('Do not invent findings to cover every category; combine findings with the same underlying conflict')
  expect(encoded).toContain('Put substantive missing information in unknowns')
  expect(encoded).toContain('list it in waived, never in findings or unknowns, unless the plot depends on that look')
  expect(encoded).toContain('Do not record as an unknown only that other episodes, scenes or files were not supplied')
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', scope: 'returned_text_lines_only',
    file_verification: 'verified', reviewer: { requests: 1, selection: { provider: 'mock', model: 'selected-review-model', reasoningEffort: 'high' } } })
  const child = fixture.adapter.requests.filter(request => request.sessionId !== fixture.parent.id)
  expect(child).toHaveLength(1)
  expect(child[0]).toMatchObject({ model: 'selected-review-model', reasoningEffort: 'high', maxTokens: 4096 })
  const events = fixture.childSessions[0]!.snapshotEvents()
  expect(events.some(event => event.type === 'user/message' && JSON.stringify(event.data).includes(fixture.current.file_sha256))).toBe(true)
  expect(events.some(event => event.type === 'tool/call' && event.data.name === 'structured_output')).toBe(true)
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

it.each(['继续', '继续，另外第三集不要动'])('records the original human requirement and complete continuation %s in the isolated reviewer prompt', async (followup) => {
  let encoded = ''
  const fixture = await runtime([(options) => {
    encoded = options.messages.flatMap(message => message.role === 'user'
      ? message.content.flatMap(block => block.type === 'text' && block.text.startsWith('{"task"') ? [block.text] : []) : []).join('\n')
    return toolCallResponse('continued-review', 'structured_output', { status: 'consistent', findings: [], unknowns: [] })
  }])
  const text = '请修正 candidate.md 的剧情前后混乱，遵守 mainline.md 的已认可要求并保留用户新增台词，输出真实 final.md。先实际完整读取两份文件；下一次模型请求读到正文后再生成最终稿。随后独立审校最终文件，按真实结论声明交付并 present；未核实或仍有问题时如实说明。不要只写代码示例、外部执行标签或下载链接。'
  const request = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const continuation = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: followup }] })
  fixture.parent.session.append('user/message', request, { surfaceOp: 'append' })
  fixture.parent.session.append('user/message', continuation, { surfaceOp: 'append' })
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '核对最终稿', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', reviewer: { requests: 1 } })
  expect(JSON.parse(encoded)).toMatchObject({ user_request: { message_id: request.id, text },
    user_continuations: [{ message_id: continuation.id, text: followup }] })
  expect(fixture.childSessions[0]!.snapshotEvents().some(event => event.type === 'user/message'
    && JSON.stringify(event.data.content).includes(text))).toBe(true)
  expect(encoded).not.toContain('Parent-only history.')
})

it('returns unknown without spawning when complete human requirements exceed the configured material limit', async () => {
  const fixture = await runtime([], { maxMaterialChars: 150 })
  fixture.parent.session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '修正剧情并保留台词。'.repeat(20) }] }), { surfaceOp: 'append' })
  fixture.parent.session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '继续' }] }), { surfaceOp: 'append' })
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '核对最终稿', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'task_context_limit', file_verification: 'verified',
    reviewer: { requests: 0, session_id: null } })
  expect(result.unknowns[0]).toContain('configured character limit')
  expect(fixture.childSessions).toHaveLength(0)
})

it('returns unknown without a child when a retained continuation has no recoverable human requirement', async () => {
  const fixture = await runtime([])
  const continuation = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] })
  vi.spyOn(fixture.parent.session, 'deriveMessages').mockReturnValue([continuation])
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '核对最终稿', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'task_context_missing', file_verification: 'verified',
    reviewer: { requests: 0, session_id: null } })
  expect(result.unknowns).toEqual(['The continued human requirement is unavailable; restate it before reviewing.'])
  expect(fixture.childSessions).toHaveLength(0)
})

it('rejects reference as an identity in a current-only child through the actual structured tool', async () => {
  const fixture = await runtime([
    (options) => {
      const wrong = issue(current)
      wrong.findings[0]!.evidence[0]!.role = 'reference'
      const schema = options.tools!.find(tool => tool.name === 'structured_output')!.parameters
      expect(validateJsonSchemaValue(schema, wrong).length).toBeGreaterThan(0)
      return toolCallResponse('wrong-identity', 'structured_output', wrong)
    },
    () => {
      return toolCallResponse('corrected-identity', 'structured_output', issue(current))
    },
  ])
  const current = fixture.current
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '核对因果并原样引用材料身份', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'issues', reason: 'reviewed', reviewer: { requests: 2 } })
  const results = fixture.childSessions[0]!.snapshotEvents().filter(event => event.type === 'tool/result')
  expect(results).toHaveLength(2)
  expect(results[0]?.data.message.isError).toBe(true)
  expect(results[1]?.data.message.isError ?? false).toBe(false)
})

it('refuses using the internal reviewer preset as an ordinary root conversation before any model request', async () => {
  const fixture = await runtime([])
  const handle = await fixture.ctx.agents.create({ sessionId: SessionId('invalid-review-entry'),
    meta: { cwd: fixture.root, agentPreset: CONTINUITY_REVIEW_PRESET },
    agentOptions: { provider: 'mock', model: 'selected-review-model' },
    setup: async (childCtx) => { await fixture.ctx.agentPresets.mount(childCtx, CONTINUITY_REVIEW_PRESET) } })
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Start a normal chat.' }] }))
  await handle.agent.whenIdle()
  expect(fixture.adapter.requests).toHaveLength(1)
  expect(JSON.stringify(handle.agent.session.snapshotEvents())).toContain('CONTINUITY_REVIEW_ONLY')
})

it('returns unknown when the child stops with prose instead of structured output', async () => {
  const fixture = await runtime([textResponse('Everything is fine, without a structured result.')], { continuityMaxCorrections: 0 })
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'reviewer_failed', findings: [] })
})

it('distinguishes child setup failure from a semantic judgment without exposing exception contents', async () => {
  const fixture = await runtime([])
  await fixture.removePreset()
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'setup_failed', reviewer: { requests: 0 } })
  expect(result.unknowns).toEqual(['Reviewer setup failed; application logs identify this child session and preset module.'])
  expect(fixture.adapter.requests).toHaveLength(1)
})

it.each(['reasoning', 'text'] as const)('requests one logged structured submission after a %s-only normal stop', async (kind) => {
  const first = kind === 'reasoning' ? reasoningResponse() : textResponse('The review is ready, without a tool submission.')
  const fixture = await runtime([first,
    toolCallResponse('submitted-after-notice', 'structured_output', { status: 'consistent', findings: [], unknowns: [] })])
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', reviewer: { requests: 2 } })
  expect(fixture.childSessions).toHaveLength(1)
  const notices = fixture.childSessions[0]!.snapshotEvents().filter(event => event.type === 'user/message'
    && event.data.source.kind === 'muse-manuscript')
  expect(notices).toHaveLength(1)
  expect(JSON.stringify(notices)).toContain('No structured result was submitted')
  const child = fixture.adapter.requests.filter(request => request.sessionId !== fixture.parent.id)
  expect(child.map(request => ({ model: request.model, effort: request.reasoningEffort, maxTokens: request.maxTokens })))
    .toEqual([{ model: 'selected-review-model', effort: 'high', maxTokens: 4096 },
      { model: 'selected-review-model', effort: 'high', maxTokens: 4096 }])
})

it('does not continue indefinitely when the one correction still has no structured submission', async () => {
  const fixture = await runtime([reasoningResponse(), textResponse('Still no structured submission.')])
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'reviewer_failed', reviewer: { requests: 2 } })
  expect(fixture.adapter.requests).toHaveLength(3)
})

it('does not issue a normal-stop correction for an output-limited response', async () => {
  const fixture = await runtime([reasoningResponse('max-tokens')])
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result.status).toBe('unknown')
  expect(result.reviewer.requests).toBe(1)
})

it('tells the writer plainly when the reviewer reaches its output limit, with the limit, use and next step', async () => {
  const limited = reasoningResponse('max-tokens')
  limited.splice(-1, 0, { type: 'usage', usage: { inputTokens: 10, outputTokens: 4096 } })
  const fixture = await runtime([limited], {}, 8192)
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'output_limit', reviewer: { requests: 1 } })
  const explanation = result.unknowns.join(' ')
  expect(explanation).toContain('reached its 4096-token output limit (used 4096) before submitting a result')
  expect(explanation).toContain('The selected model allows 8192')
  expect(explanation).toContain('tell the user the read-through check was not done')
})

it('never asks the reviewer for more output than the selected model allows', async () => {
  const fixture = await runtime([toolCallResponse('review-result', 'structured_output',
    { status: 'consistent', findings: [], unknowns: [] })], {}, 2048)
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed' })
  expect(fixture.adapter.requests.filter(request => request.sessionId !== fixture.parent.id)
    .map(request => request.maxTokens)).toEqual([2048])
})

it('says how many requests a reviewer made when it stops without a result', async () => {
  const fixture = await runtime([reasoningResponse(), textResponse('Still no structured submission.')])
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result.unknowns.join(' ')).toMatch(/the reviewer stopped \(\S+\) after 2 model request\(s\) without submitting a result\. Run this review again/)
})

it('keeps the total request cap even when a normal-stop correction asks for another submission', async () => {
  const fixture = await runtime([reasoningResponse()], { continuityMaxRequests: 1 })
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'budget', reviewer: { requests: 1 } })
  expect(fixture.adapter.requests).toHaveLength(2)
})

it('counts a failed tool call against the request cap and blocks the next model request', async () => {
  const fixture = await runtime([toolCallResponse('denied-write', 'write', { path: 'forbidden.md', content: 'bad' })], { continuityMaxRequests: 1 })
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'budget', reviewer: { requests: 1 } })
  expect(fixture.adapter.requests).toHaveLength(2)
  await expect(readFile(join(fixture.root, 'forbidden.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('times out a pending child request and waits until the child is released', async () => {
  const fixture = await runtime(['hang'], { continuityTimeoutMs: 20 })
  const entered = Promise.withResolvers<undefined>()
  fixture.ctx.on('llm/stream', (options, next) => { if (options.sessionId !== fixture.parent.id) entered.resolve(undefined); return next() })
  vi.useFakeTimers()
  const reviewing = fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  await entered.promise
  await vi.advanceTimersByTimeAsync(20)
  const result = await reviewing
  expect(result).toMatchObject({ status: 'unknown', reason: 'timeout', reviewer: { requests: 1 } })
  // A started reviewer that runs out of time is told apart from waiting for a free reviewer.
  expect(result.unknowns[0]).toMatch(/^Timed out: the reviewer ran for the 1-second limit .*not waiting for a slot/u)
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

it('propagates user cancellation after releasing the child rather than returning an unknown success', async () => {
  const fixture = await runtime(['hang']), controller = new AbortController()
  const entered = Promise.withResolvers<undefined>()
  fixture.ctx.on('llm/stream', (options, next) => { if (options.sessionId !== fixture.parent.id) entered.resolve(undefined); return next() })
  const reviewing = fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, controller.signal)
  const rejected = expect(reviewing).rejects.toThrow('User cancelled review')
  await entered.promise
  controller.abort(Error('User cancelled review'))
  await rejected
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

it('drains an active review before its owning plugin finishes unloading and stops new admission', async () => {
  const fixture = await runtime(['hang'])
  const entered = Promise.withResolvers<undefined>()
  fixture.ctx.on('llm/stream', (options, next) => { if (options.sessionId !== fixture.parent.id) entered.resolve(undefined); return next() })
  const reviewing = fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  const rejected = expect(reviewing).rejects.toMatchObject({ code: 'CONTINUITY_OWNER_DISPOSED' })
  await entered.promise
  await fixture.owner.dispose()
  await rejected
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
  expect(fixture.adapter.requests).toHaveLength(2)
  await expect(fixture.service.review([{ role: 'current', path: 'missing.md' }], '检查', fixture.parent, signal))
    .rejects.toMatchObject({ code: 'CONTINUITY_OWNER_DISPOSED' })
  expect(fixture.adapter.requests).toHaveLength(2)
})

it.each([1, 3])('owns extraction and final file verification while read number %s overlaps plugin unload', async (readNumber) => {
  const fixture = await runtime([toolCallResponse('review-result', 'structured_output', { status: 'consistent', findings: [], unknowns: [] })])
  const paused = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<undefined>()
  const read = Reader.readManuscript
  let reads = 0
  vi.spyOn(Reader, 'readManuscript').mockImplementation(async (...args) => {
    if (++reads === readNumber) { paused.resolve(args[3]); await release.promise }
    return read(...args)
  })
  const reviewing = fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
  const rejected = expect(reviewing).rejects.toMatchObject({ code: 'CONTINUITY_OWNER_DISPOSED' })
  const readingSignal = await paused.promise
  const aborted = readingSignal.aborted ? Promise.resolve() : new Promise<void>((resolve) => {
    readingSignal.addEventListener('abort', () => { resolve() }, { once: true })
  })
  const closing = fixture.owner.dispose()
  try { await aborted }
  finally { release.resolve(undefined) }
  await closing
  await rejected
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
  expect(fixture.adapter.requests).toHaveLength(readNumber === 1 ? 1 : 2)
})

it('keeps denying requests if a faulty child disposal rejects while the child remains resident', async () => {
  const fixture = await runtime(['hang'], { continuityTimeoutMs: 20 })
  const start = fixture.ctx.subagents.startActivation.bind(fixture.ctx.subagents)
  let release: (() => Promise<void>) | undefined
  const starting = vi.spyOn(fixture.ctx.subagents, 'startActivation').mockImplementation(async (spec) => {
    // Model a backend that ignores cancellation and then fails its disposal obligation.
    const activation = await start({ ...spec, signal: new AbortController().signal })
    release = () => activation.dispose()
    if (activation.messageId === undefined) throw Error('Expected a local child inbox receipt')
    return { ...activation, messageId: activation.messageId, dispose: () => Promise.reject(Error('Injected disposal failure')) }
  })
  const entered = Promise.withResolvers<undefined>()
  fixture.ctx.on('llm/stream', (options, next) => { if (options.sessionId !== fixture.parent.id) entered.resolve(undefined); return next() })
  vi.useFakeTimers()
  try {
    const reviewing = fixture.service.review([{ role: 'current', path: 'current.md' }], '检查', fixture.parent, signal)
    await entered.promise
    await vi.advanceTimersByTimeAsync(20)
    const result = await reviewing
    expect(result).toMatchObject({ status: 'unknown', reason: 'cleanup_failed' })
    expect(fixture.ctx.agents.get(result.reviewer.session_id!)).toBeDefined()
    const originalRequest = fixture.adapter.requests[1]!
    await expect(async () => {
      for await (const _chunk of fixture.ctx.llm.stream({ ...originalRequest, signal: new AbortController().signal })) {
        throw Error('Stopped child must not reach the adapter')
      }
    }).rejects.toThrow('no longer active')
    expect(fixture.adapter.requests).toHaveLength(2)
  } finally {
    starting.mockRestore()
    await release?.()
  }
})

it.each(['consistent', 'issues', 'unknown'] as const)('rejects invalid structured status %s before commit and accepts uncertain resubmission', async (status) => {
  const unknowns = ['材料没有明确给出该事件的时间。', '所给范围不足以确认人物已获知该消息。']
  const fixture = await runtime([
    (options) => {
      const submitted = { status, findings: [], unknowns: status === 'consistent' ? unknowns : [] }
      const tool = options.tools!.find(tool => tool.name === 'structured_output')!
      expect(validateJsonSchemaValue(tool.parameters, submitted)).toEqual([])
      return toolCallResponse('invalid-status', 'structured_output', submitted)
    },
    (options) => {
      const feedback = options.messages.filter(message => message.role === 'tool').flatMap(message => message.content)
      expect(JSON.stringify(feedback)).toContain('CONTINUITY_INVALID_SUBMISSION')
      if (status === 'consistent') expect(JSON.stringify(feedback)).toContain('Do not discard actual unknowns')
      return toolCallResponse('corrected-status', 'structured_output', { status: 'unknown', findings: [], unknowns })
    },
  ])
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '如实保留待核实项', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'reviewed', unknowns, file_verification: 'verified', reviewer: { requests: 2 } })
  const events = fixture.childSessions[0]!.snapshotEvents().filter(event => event.type === 'tool/result')
  expect(events).toHaveLength(2)
  expect(events[0]?.data.message.isError).toBe(true)
  expect(events[1]?.data.message.isError ?? false).toBe(false)
  expect(fixture.adapter.requests).toHaveLength(3)
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

it('keeps an invalid structured submission within the same total request cap', async () => {
  const fixture = await runtime([toolCallResponse('invalid-status', 'structured_output', {
    status: 'consistent', findings: [], unknowns: ['仍有实质问题需要核实。'],
  })], { continuityMaxRequests: 1 })
  const result = await fixture.service.review([{ role: 'current', path: 'current.md' }], '核对并保留不确定项', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'budget', reviewer: { requests: 1 } })
  expect(fixture.adapter.requests).toHaveLength(2)
  const events = fixture.childSessions[0]!.snapshotEvents().filter(event => event.type === 'tool/result')
  expect(events[0]?.data.message.isError).toBe(true)
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

const fourEpisodes = ['第1集', '1-1 门口 日 外', '▲甲在门口等候。', '第2集', '2-1 走廊 日 内', '▲甲走进走廊。',
  '第3集', '3-1 客厅 日 内', '▲甲坐进客厅。', '第4集', '4-1 卧室 夜 内', '▲甲关灯睡下。'].join('\n')

interface WindowPrompt {
  episode_plan: { checks: { from_episode: number; to_episode: number }[] }
  materials: { documents: ManuscriptMaterialsDocument[] }
}

function windowPrompt(options: GenerateOptions): WindowPrompt {
  const prompt = options.messages.flatMap(message => message.role === 'user' ? message.content : [])
    .flatMap(block => block.type === 'text' && block.text.includes('"episode_plan"') ? [block.text] : [])[0]
  if (prompt === undefined) throw Error('Window reviewer prompt is missing its episode plan')
  return JSON.parse(prompt) as WindowPrompt
}

/** Each episode's action line is its third line, so both sides of every scheduled pair are quoted. */
function windowAnswer(options: GenerateOptions): StreamChunk[] {
  const prompt = windowPrompt(options), document = prompt.materials.documents[0]!
  const quote = (episode: number) => ({ role: document.role, path: document.path, file_sha256: document.file_sha256,
    text_sha256: document.text_sha256, line: episode * 3, quote: document.lines.find(line => line.number === episode * 3)!.text })
  return toolCallResponse(`window-${prompt.episode_plan.checks[0]!.from_episode}`, 'structured_output', {
    status: 'consistent', findings: [], unknowns: [], episode_checks: prompt.episode_plan.checks.map(pair => ({ ...pair,
      status: 'consistent', explanation: '前集结尾与后集开场的人物位置顺次推进。', evidence: [quote(pair.from_episode), quote(pair.to_episode)] })) })
}

type StartActivation = Context['subagents']['startActivation']

/** Delays the first window's result until a second reviewer starts, so only overlapping windows can finish. */
function holdFirstActivation(fixture: Awaited<ReturnType<typeof runtime>>, second: (call: number) => Promise<void> | void) {
  const start: StartActivation = fixture.ctx.subagents.startActivation.bind(fixture.ctx.subagents)
  const started = Promise.withResolvers<undefined>()
  let calls = 0
  vi.spyOn(fixture.ctx.subagents, 'startActivation').mockImplementation(async (spec) => {
    const call = ++calls
    if (call === 2) { started.resolve(undefined); await second(call) }
    const activation = await start(spec)
    if (activation.messageId === undefined) throw Error('Expected a local child inbox receipt')
    return call === 1 ? { ...activation, messageId: activation.messageId, result: started.promise.then(() => activation.result) }
      : { ...activation, messageId: activation.messageId }
  })
  return { calls: () => calls }
}

it('splits an oversized schedule into bounded concurrent windows and merges one passing result', async () => {
  const alive: number[] = []
  const fixture = await runtime([0, 1, 2].map(() => (options: GenerateOptions) => {
    alive.push(fixture.ctx.agents.list().length - 1)
    return windowAnswer(options)
  }), { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 2 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  holdFirstActivation(fixture, () => undefined)
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', findings: [], unknowns: [], file_verification: 'verified',
    reviewer: { session_id: null, requests: 3 },
    episode_plan: { checks: [{ from_episode: 1, to_episode: 2 }, { from_episode: 2, to_episode: 3 }, { from_episode: 3, to_episode: 4 }] },
    windows: [{ checks: [{ from_episode: 1, to_episode: 2 }], lines: { start: 1, end: 6 }, status: 'consistent', reason: 'reviewed' },
      { checks: [{ from_episode: 2, to_episode: 3 }], lines: { start: 4, end: 9 }, status: 'consistent', reason: 'reviewed' },
      { checks: [{ from_episode: 3, to_episode: 4 }], lines: { start: 7, end: 12 }, status: 'consistent', reason: 'reviewed' }] })
  expect(result.episode_checks?.map(check => [check.from_episode, check.to_episode])).toEqual([[1, 2], [2, 3], [3, 4]])
  expect(new Set(result.windows?.map(window => window.reviewer.session_id)).size).toBe(3)
  expect(result.documents[0]?.coverage.full_document).toBe(true)
  expect(Math.max(...alive)).toBeLessThanOrEqual(2)
  expect(fixture.childSessions).toHaveLength(3)
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

it('keeps the merged result unknown and names the window when one window has no structured result', async () => {
  const fixture = await runtime([windowAnswer, textResponse('The handoff looks fine.'), windowAnswer],
    { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 1, continuityMaxCorrections: 0 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'reviewer_failed', findings: [],
    unknowns: [expect.stringMatching(/^第2–3集：/u)],
    windows: [{ status: 'consistent' }, { status: 'unknown', reason: 'reviewer_failed' }, { status: 'consistent' }] })
  expect(result.episode_checks?.map(check => check.from_episode)).toEqual([1, 3])
})

it('returns unknown when the manuscript changes while its windows are reviewed', async () => {
  const fixture = await runtime([(options) => {
    writeFileSync(join(fixture.root, 'current.md'), fourEpisodes.replace('等候', '徘徊'))
    return windowAnswer(options)
  }, windowAnswer, windowAnswer], { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 1 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'file_changed', findings: [], file_verification: 'changed' })
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

it('names the rejected fields so the reviewer corrects an extra per-pair key and a missing status', async () => {
  const fixture = await runtime([
    () => toolCallResponse('extra-key', 'structured_output', { findings: [], unknowns: [],
      episode_checks: [{ ...episodeCheck(fixture.current), unknowns: [] }] }),
    (options) => {
      const feedback = options.messages.filter(message => message.role === 'tool').flatMap(message => message.content)
        .flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
      expect(feedback).toContain('CONTINUITY_INVALID_SUBMISSION')
      expect(feedback).toContain('episode_checks[]: Unrecognized key: "unknowns"')
      expect(feedback).toMatch(/status: /u)
      return toolCallResponse('corrected', 'structured_output', { status: 'consistent', findings: [], unknowns: [],
        episode_checks: [episodeCheck(fixture.current)] })
    },
  ])
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对集间实际承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', reviewer: { requests: 2 } })
})

it('retries a window that found no free subagent slot after another window of the same call finishes', async () => {
  const fixture = await runtime([windowAnswer, windowAnswer, windowAnswer],
    { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 2 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  const starts = holdFirstActivation(fixture, () => { throw Object.assign(Error('subagent limit reached'), { code: 'ACTIVATION_LIMIT_REACHED' }) })
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', reviewer: { requests: 3 },
    windows: [{ reason: 'reviewed' }, { reason: 'reviewed' }, { reason: 'reviewed' }] })
  expect(starts.calls()).toBe(4)
})

it('reports capacity instead of a setup failure when no window of the call can release a slot', async () => {
  const fixture = await runtime([], { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 1 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  vi.spyOn(fixture.ctx.subagents, 'startActivation').mockRejectedValue(
    Object.assign(Error('subagent limit reached'), { code: 'ACTIVATION_LIMIT_REACHED' }))
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'capacity',
    windows: [{ reason: 'capacity' }, { reason: 'capacity' }, { reason: 'capacity' }] })
  expect(result.unknowns[0]).toContain('Waiting for a reviewer: every subagent slot was busy, so this review did not start (not a timeout)')
})

it('keeps a window that cannot reread a shortened manuscript unknown instead of failing the whole call', async () => {
  const fixture = await runtime([(options) => {
    writeFileSync(join(fixture.root, 'current.md'), fourEpisodes.split('\n').slice(0, 9).join('\n'))
    return windowAnswer(options)
  }, windowAnswer], { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 1 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'file_changed', file_verification: 'changed' })
  expect(result.windows?.[2]).toMatchObject({ status: 'unknown', reason: 'file_changed', reviewer: { requests: 0 } })
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

it('keeps the merged status unknown when one window found issues and another was not reviewed', async () => {
  const conflict = (options: GenerateOptions): StreamChunk[] => {
    const prompt = windowPrompt(options), document = prompt.materials.documents[0]!
    const quote = (line: number) => ({ role: document.role, path: document.path, file_sha256: document.file_sha256,
      text_sha256: document.text_sha256, line, quote: document.lines.find(item => item.number === line)!.text })
    return toolCallResponse('window-conflict', 'structured_output', { status: 'issues', unknowns: [],
      findings: [{ category: 'character_state', description: '人物位置前后矛盾。', evidence: [quote(3), quote(6)] }],
      episode_checks: [{ from_episode: 1, to_episode: 2, status: 'issues', explanation: '门口与走廊衔接矛盾。', evidence: [quote(3), quote(6)] }] })
  }
  const fixture = await runtime([conflict, textResponse('No structured result.'), windowAnswer],
    { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 1, continuityMaxCorrections: 0 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', reason: 'reviewer_failed', findings: [{ category: 'character_state' }],
    windows: [{ status: 'issues' }, { status: 'unknown' }, { status: 'consistent' }] })
})

it('keeps a window unknown when the manuscript disappears before its reread', async () => {
  const fixture = await runtime([(options) => {
    unlinkSync(join(fixture.root, 'current.md'))
    return windowAnswer(options)
  }], { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 1 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'unknown', file_verification: 'changed' })
  expect(result.windows?.slice(1)).toMatchObject([{ reason: 'file_unavailable' }, { reason: 'file_unavailable' }])
  expect(fixture.ctx.agents.list().map(agent => agent.id)).toEqual([fixture.parent.id])
})

it('runs a failed window again with a fresh reviewer and counts every attempt', async () => {
  const fixture = await runtime([windowAnswer, textResponse('The handoff looks fine.'), windowAnswer, windowAnswer],
    { continuityMaxEpisodeChecks: 1, continuityMaxConcurrentReviews: 1, continuityMaxCorrections: 0, continuityMaxWindowRetries: 1 })
  await writeFile(join(fixture.root, 'current.md'), fourEpisodes)
  const result = await fixture.service.reviewCrossEpisode([{ role: 'current', path: 'current.md' }], '核对整剧集间承接', fixture.parent, signal)
  expect(result).toMatchObject({ status: 'consistent', reason: 'reviewed', reviewer: { requests: 4 },
    windows: [{ attempts: 1 }, { attempts: 2, reason: 'reviewed', reviewer: { requests: 2 } }, { attempts: 1 }] })
  expect(fixture.childSessions).toHaveLength(4)
})
