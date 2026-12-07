import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertUsableConfig, Config } from '../src/config.js'
import { EvolutionRuntime } from '../src/runtime.js'
import { parseReview, reviewInput, REVIEW_SYSTEM, scrubEvidence, shortenPaths } from '../src/reviewer.js'
import { createEvolutionStore } from '../src/store.js'
import { AFTER_EXAM_SYSTEM } from '../src/after-exam.js'
import { examTree, SKILL_TEXT } from './exam-tree.js'
import { createHash } from 'node:crypto'
import { SUBAGENT_DESCRIPTOR_VERSION } from '@deepseek-ai/dsh-subagent'
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture(overrides = {}) {
  const config = { ...Config({ idleMs: 0, minToolCalls: 2, ...overrides }), skillsRoot: overrides.skillsRoot ?? '/tmp/muse-generated-skills' }
  const records = new Map(), listeners = new Map(), proposals = [], modelCalls = [], applied = [], titled = [], warnings = []
  let notifyStarted
  const started = new Promise(resolve => { notifyStarted = resolve })
  const route = { provider: 'fixture', model: 'source-model' }
  const session = { id: 'source', header: { cwd: '/tmp', delegationDepth: 0 }, requestHeader: () => ({ config: route }) }
  const rootAgent = { id: session.id, session, status: 'idle', model: { current: () => route } }
  const agents = new Map([[session.id, rootAgent]])
  const emit = (name, ...args) => { for (const listener of listeners.get(name) ?? []) listener(...args) }
  const ctx = {
    reflect: { provide() {} },
    get: name => name === 'sessionTitle' ? { rename: (target, title) => {
      if (overrides.titleRefused) throw new Error('session is not live in this store')
      titled.push({ sessionId: target.id, title })
    } } : undefined,
    logger: { warn: message => { warnings.push(message) } },
    on(name, listener) {
      const set = listeners.get(name) ?? new Set()
      listeners.set(name, set); set.add(listener)
      return () => { set.delete(listener) }
    },
    agents: {
      list: () => [...agents.values()], get: id => agents.get(id),
      async create(options) {
        const child = { id: options.sessionId, header: { ...options.meta } }
        const captured = { options, sections: [], restrictions: [], hooks: new Map(), appended: [], input: null, disposed: false }
        modelCalls.push(captured)
        options.setup({ systemPrompt: { section: section => captured.sections.push(section) }, tools: { restrict: restriction => captured.restrictions.push(restriction) },
          on: (name, handler) => { captured.hooks.set(name, handler) } }, { session: { id: options.sessionId, append: (type, data) => { captured.appended.push({ type, data }) } } })
        const handle = {
          agent: {
            session: { ...child, deriveMessages: () => [{ role: 'assistant', content: [{ type: 'text', text: overrides.reply ?? JSON.stringify({ action: 'create',
              name: 'muse-learned-source-review', description: 'Review source evidence before editing', content: 'Read the original evidence and verify the final change against it.', why: 'The user corrected an unsupported inference.' }) }] }] },
            followup: input => { captured.input = input },
            whenIdle: async () => {
              if (overrides.holdReview) await new Promise(resolve => { captured.release = resolve; notifyStarted() })
              emit('session/event', child, { type: 'turn/end', data: { reason: { kind: captured.cancelled ? 'aborted' : 'completed' } } })
            },
            cancel: () => { captured.cancelled = true; captured.release?.() },
          },
          dispose: async () => { captured.disposed = true; await overrides.onChildDispose?.({ rootAgent, emit }) },
        }
        return handle
      },
    },
    sessions: { get: id => id === session.id ? session : undefined, flush: async () => true },
    skills: { snapshot: async () => ({ complete: true, skills: overrides.discoveredSkills ?? [] }),
      get: async name => (overrides.discoveredSkills ?? []).find(skill => skill.name === name) },
    sandboxPolicy: { resolve: () => ({ mode: overrides.sourceMode ?? 'danger-full-access' }) },
  }
  const store = overrides.store ?? {
    runs: () => [...records.values()], catalog: async () => overrides.catalog ?? [],
    proposals: () => proposals,
    recordRun: async record => { records.set(record.id, structuredClone(record)) },
    addProposal: async proposal => { const result = { ...proposal, id: 'proposal-' + proposals.length }; proposals.push(result); return result },
    apply: async id => { applied.push(id); return { state: 'applied' } },
  }
  const runtime = new EvolutionRuntime(ctx, { config, store })
  let sequence = 0
  const event = (type, data, target = session) => emit('session/event', target, { type, seq: sequence++, data })
  const completed = (turn = 1, reason = 'completed', toolCount = 2, target = session) => {
    event('turn/start', { turn }, target)
    event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'Please verify the original evidence before writing.' }] }, target)
    for (let n = 0; n < toolCount; n += 1) {
      event('tool/call', { name: 'read_file', callId: 'call-' + n }, target)
      event('tool/result', { message: { source: { callId: 'call-' + n }, isError: false } }, target)
    }
    event('assistant/message', { message: { content: [{ type: 'text', text: 'I verified the evidence and corrected the unsupported claim.' }] } }, target)
    event('turn/end', { turn, reason: { kind: reason } }, target)
  }
  const settle = async () => { await runtime.writes; runtime.timer?.ref(); await runtime.whenIdle() }
  return { config, ctx, runtime, completed, settle, records, proposals, modelCalls, applied, titled, warnings, rootAgent, session, event, started, store, agents, emit }
}

test('rejects invalid configuration and incomplete or sensitive review proposals', () => {
  assert.throws(() => assertUsableConfig({ maxReviewsPerDay: 4 }, Config({ maxReviewsPerDay: 4 })), /maxReviewsPerDay was removed.*enabled:false/)
  assert.throws(() => Config({ idleMs: 0.5 }))
  assert.throws(() => Config({ idleScope: 'everyone' }))
  assert.throws(() => assertUsableConfig({ provider: 'p' }, Config({ provider: 'p' })), /provider and model/)
  assert.throws(() => assertUsableConfig({}, Config({ afterExam: { enabled: true, root: 'relative', skillsFile: '/s', dropBox: '/d' } })), /afterExam.root/)
  assert.throws(() => assertUsableConfig({}, Config({ afterExam: { enabled: true, root: '/r', skillsFile: '/s', dropBox: '/d', doneMarker: 'done' } })), /doneMarker/)
  assert.doesNotThrow(() => assertUsableConfig({}, Config({ afterExam: { enabled: true, root: '/r', skillsFile: '/s', dropBox: '/d' } })))
  assert.deepEqual(parseReview('{"action":"none"}', Config({})), { action: 'none' })
  assert.deepEqual(parseReview('{"action":"create","name":"other"}', Config({})), { action: 'rejected', code: 'invalid-skill-name' })
  assert.deepEqual(parseReview('{"action":"create","name":"muse-learned-api","description":"api_key=12345","content":"Do work","why":"Learned"}', Config({})), { action: 'rejected', code: 'invalid-skill-text' })
  assert.equal(scrubEvidence('Bearer abcdef password=very-secret'), 'Bearer [redacted] password=[redacted]')
})

test('review evidence and catalog keep the complete authored input inside the budget', () => {
  const config = Config({ inputMaxChars: 4000 })
  const text = reviewInput({ source: { sessionId: 's', turn: 1 }, lines: ['User: Keep the correction.', 'X'.repeat(8000)] },
    [{ name: 'muse-learned-long', description: 'd', content: 'Y'.repeat(8000), owned: true }], config)
  assert.ok(REVIEW_SYSTEM.length + text.length <= 4000)
  assert.match(text, /Keep the correction/)
  assert.doesNotMatch(text, /Y{20}/)
})

test('every Skill name is listed before shortened descriptions and full bodies', () => {
  const job = { source: { sessionId: 's', turn: 1 }, lines: ['User: Keep the correction.'] }
  const first = { name: 'first-workflow', description: 'Use this workflow.', content: 'Keep evidence. '.repeat(54), owned: true }
  const second = { name: 'other-workflow', description: 'Other coverage. '.repeat(20), owned: false }
  const roomy = JSON.parse(reviewInput(job, [first, second], Config({ inputMaxChars: 100_000 })))
  assert.equal(roomy.skills[0].content, first.content)
  assert.equal(roomy.skills[1].description.length, Config({}).catalogDescriptionMaxChars + 1)
  assert.ok(roomy.skills[1].description.endsWith('…'))
  const withoutBodies = reviewInput(job, [{ ...first, content: undefined }, second], Config({ inputMaxChars: 100_000 }))
  const evidence = JSON.parse(reviewInput(job, [first, second], Config({ inputMaxChars: Math.max(4000, REVIEW_SYSTEM.length + withoutBodies.length + 100) })))
  assert.deepEqual(evidence.skills.map(skill => skill.name), [first.name, second.name])
  assert.equal(evidence.catalogCoverage, 'complete')
  assert.equal(evidence.omittedSkills, 0)
  assert.equal(evidence.skills[0].content, undefined)
})

test('long Skill descriptions no longer block creating a Skill when every name fits', () => {
  const job = { source: { sessionId: 's', turn: 1 }, lines: ['User: Keep the correction.'] }
  const catalog = Array.from({ length: 40 }, (_, index) => ({ name: `catalog-skill-${index}`, description: 'Review source evidence before editing. '.repeat(40), owned: false }))
  const evidence = JSON.parse(reviewInput(job, catalog, Config({ inputMaxChars: 4000 + REVIEW_SYSTEM.length })))
  assert.equal(evidence.catalogCoverage, 'complete')
  assert.equal(evidence.skills.length, 40)
  assert.ok(evidence.skills.some(skill => skill.description === undefined), 'descriptions are dropped before names')
  const answer = JSON.stringify({ action: 'create', name: 'muse-learned-check', description: 'Check the source', content: 'Read the source first.', why: 'The user corrected it.' })
  assert.equal(parseReview(answer, Config({}), evidence.work, evidence.catalogCoverage).action, 'create')
})

test('completed root tool work creates a native logged reviewer with the original route and no tools', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(); await f.settle()
  assert.equal(f.modelCalls.length, 1)
  const call = f.modelCalls[0]
  assert.equal(call.options.meta.parentSession, 'source')
  assert.equal(call.options.meta.origin, 'subagent')
  // A one-shot child descriptor lets DSH read the review through its chat's address.
  assert.deepEqual(call.appended, [{ type: 'subagent/descriptor', data: { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'one-shot', provider: 'muse-skill-evolution', label: '技能复查' } }])
  // Session lists name it by a pinned title rather than its id.
  assert.deepEqual(f.titled, [{ sessionId: call.options.sessionId, title: '技能复查' }])
  assert.equal(call.options.agentOptions.model, 'source-model')
  assert.equal(call.sections[0].complete, true)
  assert.deepEqual(call.restrictions, [{ allow: [], includeOwn: true }])
  assert.equal(call.disposed, true)
  assert.equal(call.input.source.kind, 'muse-skill-evolution')
  assert.match(call.input.content[0].text, /I verified the evidence/)
  assert.equal(f.proposals.length, 1)
  assert.equal(f.applied.length, 1)
  assert.equal([...f.records.values()][0].state, 'applied')
})

test('a refused review title is logged and the review still completes', async t => {
  const f = fixture({ titleRefused: true }); t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(); await f.settle()
  assert.deepEqual(f.titled, [])
  assert.deepEqual(f.warnings, ['A Skill review Session keeps no title: session is not live in this store'])
  assert.equal([...f.records.values()][0].state, 'applied')
})

test('a partially listed catalog cannot support creating a Skill', async t => {
  const discoveredSkills = Array.from({ length: 12 }, (_, index) => ({
    name: `catalog-skill-${index}`,
    description: 'Review source evidence before editing. '.repeat(8),
    content: 'Read the original evidence.',
  }))
  const f = fixture({ inputMaxChars: 4000, discoveredSkills })
  t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(); await f.settle()

  const evidence = JSON.parse(f.modelCalls[0].input.content[0].text)
  assert.ok(evidence.skills.length > 0)
  assert.equal(evidence.omittedSkills, discoveredSkills.length - evidence.skills.length)
  assert.ok(evidence.omittedSkills > 0)
  assert.equal(evidence.catalogCoverage, 'partial')
  assert.deepEqual(f.proposals, [])
  assert.deepEqual(f.applied, [])
  assert.equal([...f.records.values()][0].validation.code, 'incomplete-skill-catalog')
})

test('pure chat, failed or cancelled work and reviewer children do not trigger paid review', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose())
  await f.runtime.start()
  f.completed(1, 'completed', 0); f.completed(2, 'error'); f.completed(3, 'aborted')
  f.completed(1, 'completed', 4, { id: 'muse-skill-review-child', header: { origin: 'subagent', delegationDepth: 1 } })
  await f.settle()
  assert.equal(f.modelCalls.length, 0)
  assert.equal(f.records.size, 0)
})

test('reviews are counted per UTC day, never capped, and a read-only source keeps proposals without writes', async t => {
  const f = fixture({ sourceMode: 'read-only' }); t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(1); f.completed(2); f.completed(3); await f.settle()
  assert.equal(f.modelCalls.length, 3)
  assert.equal(f.applied.length, 0)
  assert.equal([...f.records.values()].filter(run => run.state === 'queued').length, 0)
  assert.equal(f.runtime.summary().reviewsToday, 3)
})

test('active user work and unloading prevent scheduled reviews', async () => {
  const f = fixture()
  await f.runtime.start(); f.rootAgent.status = 'running'; f.completed(); await f.settle()
  assert.equal(f.modelCalls.length, 0)
  f.rootAgent.status = 'idle'; f.runtime.arm()
  await f.runtime.dispose()
  assert.equal(f.modelCalls.length, 0)
})

test('invalid model output remains a recorded failure and never switches to another route', async t => {
  const f = fixture({ reply: 'This is not a JSON proposal' }); t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(); await f.settle()
  assert.equal(f.modelCalls.length, 1)
  assert.equal(f.modelCalls[0].disposed, true)
  assert.equal(f.proposals.length, 0)
  assert.equal([...f.records.values()][0].state, 'failed')
})

test('reviewer admission refuses a second step after a hallucinated tool call', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(); await f.settle()
  const admit = f.modelCalls[0].hooks.get('agent/pre-step')
  const next = async () => ({ kind: 'enter', messages: [{ role: 'user', content: [] }] })
  assert.equal((await admit({ step: 1 }, next)).kind, 'enter')
  assert.deepEqual(await admit({ step: 2 }, next), { kind: 'reject' })
  assert.deepEqual(await admit({ step: 3 }, next), { kind: 'reject' })
})

test('an update to a fully included external Skill is one baseline-bound edit and stays a proposal', async t => {
  const discoveredSkills = [
    { name: 'existing-workflow', description: 'Use this workflow', content: 'Keep the original user requirement.' },
    { name: 'omitted-workflow', description: 'Other coverage. '.repeat(100), content: 'Check other coverage.' },
  ]
  const f = fixture({ inputMaxChars: 4000, discoveredSkills,
    reply: JSON.stringify({ action: 'update', name: 'existing-workflow', old: 'Keep the original user requirement.', new: 'Keep the original user requirement and verify the final output.', why: 'The user required a final comparison.' }) })
  t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(); await f.settle()
  assert.match(f.proposals[0].baseHash, /^[a-f0-9]{64}$/u)
  assert.equal(f.proposals[0].content, 'Keep the original user requirement and verify the final output.')
  assert.equal(f.proposals[0].description, 'Use this workflow')
  assert.deepEqual(f.proposals[0].edit, { old: 'Keep the original user requirement.', new: 'Keep the original user requirement and verify the final output.' })
  assert.equal(f.applied.length, 0)
  assert.equal([...f.records.values()][0].state, 'proposed')
})

test('unload cancels the active native reviewer and awaits its disposal', async () => {
  const f = fixture({ holdReview: true })
  await f.runtime.start(); f.completed(); await f.runtime.writes
  f.runtime.timer.ref()
  await f.started
  assert.equal(f.modelCalls.length, 1)
  await f.runtime.dispose()
  assert.equal(f.modelCalls[0].cancelled, true)
  assert.equal(f.modelCalls[0].disposed, true)
  assert.equal(f.applied.length, 0)
  assert.equal([...f.records.values()][0].state, 'failed')
})

test('new root work during child disposal cancels the result before any Skill proposal or apply', async t => {
  const f = fixture({ onChildDispose: ({ rootAgent, emit }) => {
    rootAgent.status = 'running'
    emit('agent/status', { agent: rootAgent, status: 'running' })
  } })
  t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(); await f.settle()
  assert.equal(f.modelCalls.length, 1)
  assert.equal(f.modelCalls[0].disposed, true)
  assert.equal(f.proposals.length, 0)
  assert.equal(f.applied.length, 0)
  const result = [...f.records.values()][0]
  assert.equal(result.state, 'failed')
  assert.match(result.error, /cancelled/)
})


const feedbackCandidate = { kind: 'suggestion', title: 'Summarize checked file results',
  observed: 'Task results separate the save and read checks.', expected: 'Present a compact verification summary.',
  steps: ['Save a file and inspect the read result.'], acceptance: ['The summary distinguishes a save from a verified match.'], evidenceRefs: [0] }
const skillCandidate = { action: 'create', name: 'muse-learned-feedback-verification', description: 'Verify saved output before reporting completion',
  content: 'Read saved text and compare it with the requested text before claiming a match.', why: 'The task checked the saved result.' }
const feedbackReceipt = { id: 'a'.repeat(32), revision: 1, deduplication: 'available' }

async function feedbackFixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'muse-feedback-runtime-'))
  const store = createEvolutionStore({ home: join(root, 'state'), skillsRoot: join(root, 'skills'), writable: () => true,
    maxSkillChars: 8000, maxDescriptionChars: 300, maxSkills: 20, maxRuns: 1000, maxProposals: 200, maxVersions: 1000 })
  let f
  t.after(async () => { await f?.beforeDispose?.(); await f?.runtime.dispose(); await store.close(); await rm(root, { recursive: true, force: true }) })
  await store.ready()
  f = fixture({ ...overrides, store, skillsRoot: join(root, 'skills'), reply: JSON.stringify({ ...skillCandidate, feedback: feedbackCandidate, ...overrides.answer }) })
  return { ...f, root }
}

test('one native review applies real Skill bytes and posts a prior durable intent through the current account provider', async t => {
  const f = await feedbackFixture(t)
  const requests = []
  const close = f.runtime.attachFeedback({ async feedback(request) {
    const disk = JSON.parse(await readFile(join(f.root, 'state', 'state.json'), 'utf8'))
    const current = Object.values(disk.runs)[0]
    assert.equal(current.feedback.state, 'sending')
    assert.deepEqual(current.feedback.request, request)
    requests.push(request); return feedbackReceipt
  } })
  t.after(close)
  await f.runtime.start(); f.completed(); await f.settle()
  assert.equal(f.modelCalls.length, 1); assert.deepEqual(f.modelCalls[0].restrictions, [{ allow: [], includeOwn: true }])
  assert.match(await readFile(join(f.root, 'skills', skillCandidate.name, 'SKILL.md'), 'utf8'), /Read saved text/)
  const run = f.store.runs()[0]
  assert.equal(run.state, 'applied'); assert.equal(run.feedback.state, 'submitted'); assert.deepEqual(run.feedback.receipt, feedbackReceipt)
  assert.equal(requests.length, 1); assert.equal(requests[0].sessionId, f.session.id); assert.equal(requests[0].includeDiagnostics, false)
  assert.doesNotMatch(requests[0].text, /Please verify|PRIVATE/)
})

test('invalid optional feedback remains inspectably rejected while a valid Skill is actually applied', async t => {
  const f = await feedbackFixture(t, { answer: { feedback: { ...feedbackCandidate, observed: 'password=secret-value' } } })
  let posts = 0
  const close = f.runtime.attachFeedback({ async feedback() { posts += 1; return feedbackReceipt } }); t.after(close)
  await f.runtime.start(); f.completed(); await f.settle()
  const run = f.store.runs()[0]
  assert.equal(run.state, 'applied'); assert.deepEqual(run.feedbackProblem, { state: 'rejected', code: 'invalid-feedback' })
  assert.equal(run.feedback, undefined); assert.equal(posts, 0)
  assert.match(await readFile(join(f.root, 'skills', skillCandidate.name, 'SKILL.md'), 'utf8'), /Read saved text/)
  assert.doesNotMatch(JSON.stringify(run.feedbackProblem), /secret-value/)
})

test('feedback unknown and missing duplicate protection retain successful Skill results independently', async t => {
  for (const outcome of ['unknown', 'old-server']) {
    await t.test(outcome, async inner => {
      const f = await feedbackFixture(inner)
      const close = f.runtime.attachFeedback({ async feedback() {
        if (outcome === 'unknown') throw { code: 'muse-feedback/unconfirmed' }
        return { id: feedbackReceipt.id, revision: 1 }
      } }); inner.after(close)
      await f.runtime.start(); f.completed(); await f.settle()
      const run = f.store.runs()[0]
      assert.equal(run.state, 'applied')
      assert.equal(run.feedback.state, outcome === 'unknown' ? 'unknown' : 'submitted')
      if (outcome === 'old-server') assert.equal(run.feedback.receipt.deduplication, 'unavailable')
      else assert.equal(run.feedback.receipt, undefined)
    })
  }
})

test('absent account, opt-out and zero daily quota retain local feedback without calling the inbox', async t => {
  for (const mode of ['absent', 'disabled', 'quota']) {
    await t.test(mode, async inner => {
      const f = await feedbackFixture(inner, { ...(mode === 'disabled' ? { autoSubmitFeedback: false } : {}), ...(mode === 'quota' ? { maxFeedbackPerDay: 0 } : {}) })
      let posts = 0
      if (mode !== 'absent') inner.after(f.runtime.attachFeedback({ async feedback() { posts += 1; return feedbackReceipt } }))
      await f.runtime.start(); f.completed(); await f.settle()
      const run = f.store.runs()[0]
      assert.equal(run.state, 'applied'); assert.equal(run.feedback.state, mode === 'quota' ? 'limited' : 'proposed')
      assert.equal(posts, 0)
    })
  }
})

test('provider withdrawal and enclosing disposal await the original POST and persist its real receipt after cancellation', async t => {
  const f = await feedbackFixture(t)
  let started, release
  const entered = new Promise(resolve => { started = resolve })
  const response = new Promise(resolve => { release = resolve })
  f.beforeDispose = () => { release(feedbackReceipt) }
  const close = f.runtime.attachFeedback({ async feedback() { started(); return response } })
  await f.runtime.start(); f.completed(); const settled = f.settle(); await entered
  let withdrawn = false, disposed = false
  const withdrawing = close().then(() => { withdrawn = true })
  const disposing = f.runtime.dispose().then(() => { disposed = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(withdrawn, false); assert.equal(disposed, false)
  release(feedbackReceipt)
  await Promise.all([settled, withdrawing, disposing])
  assert.equal(withdrawn, true); assert.equal(disposed, true)
  const run = f.store.runs()[0]
  assert.equal(run.state, 'applied'); assert.equal(run.feedback.state, 'submitted'); assert.deepEqual(run.feedback.receipt, feedbackReceipt)
})

test('a valid feedback-only result survives Skill ownership rejection without applying unrelated files', async t => {
  const f = await feedbackFixture(t, { answer: { action: 'update', name: 'unowned-existing-skill' } })
  let posts = 0
  const close = f.runtime.attachFeedback({ async feedback() { posts += 1; return feedbackReceipt } }); t.after(close)
  await f.runtime.start(); f.completed(); await f.settle()
  const run = f.store.runs()[0]
  assert.equal(run.state, 'failed'); assert.equal(run.feedback.state, 'submitted'); assert.equal(posts, 1)
})

test('invalid Skill syntax retains an independently valid feedback intent and receipt without writing a Skill', async t => {
  const f = await feedbackFixture(t, { answer: { name: 'manual-skill' } })
  const requests = []
  t.after(f.runtime.attachFeedback({ async feedback(request) {
    requests.push(request)
    const disk = JSON.parse(await readFile(join(f.root, 'state', 'state.json'), 'utf8'))
    const run = Object.values(disk.runs)[0]
    assert.equal(run.state, 'failed')
    assert.deepEqual(run.validation, { format: 'rejected', semantic: 'not_performed', code: 'invalid-skill-name' })
    assert.equal(run.feedback.state, 'sending')
    return feedbackReceipt
  } }))
  await f.runtime.start(); f.completed(); await f.settle()
  const run = f.store.runs()[0]
  assert.equal(run.feedback?.state, 'submitted')
  assert.deepEqual(run.feedback.receipt, feedbackReceipt)
  assert.deepEqual(run.feedback.candidate, feedbackCandidate)
  assert.equal(requests.length, 1)
  assert.equal(f.modelCalls.length, 1)
  assert.deepEqual(f.store.proposals(), [])
  assert.equal(f.store.state().skills, 0)
  assert.equal(f.store.state().versions, 0)
  assert.deepEqual(await readdir(join(f.root, 'skills')).catch(error => { if (error.code === 'ENOENT') return []; throw error }), [])
  assert.doesNotMatch(JSON.stringify(run), /manual-skill/)
})

test('invalid Skill actions and bounded text retain valid feedback without creating proposals or versions', async t => {
  for (const [answer, code] of [[{ action: 'delete' }, 'invalid-skill-action'],
    [{ content: 'Observed work. '.repeat(1000) }, 'invalid-skill-text'],
    [{ why: 'password=private-proposal-value' }, 'invalid-skill-text']]) {
    await t.test(code + (answer.why ? '-sensitive' : ''), async inner => {
      const f = await feedbackFixture(inner, { answer })
      let posts = 0
      inner.after(f.runtime.attachFeedback({ async feedback() { posts += 1; return feedbackReceipt } }))
      await f.runtime.start(); f.completed(); await f.settle()
      const run = f.store.runs()[0]
      assert.equal(run.state, 'failed')
      assert.deepEqual(run.validation, { format: 'rejected', semantic: 'not_performed', code })
      assert.equal(run.feedback.state, 'submitted')
      assert.equal(posts, 1)
      assert.equal(f.modelCalls.length, 1)
      assert.deepEqual(f.store.proposals(), [])
      assert.equal(f.store.state().skills, 0)
      assert.equal(f.store.state().versions, 0)
      assert.deepEqual(await readdir(join(f.root, 'skills')).catch(error => { if (error.code === 'ENOENT') return []; throw error }), [])
      assert.doesNotMatch(JSON.stringify(run), /private-proposal-value/)
    })
  }
})

test('Skill rejection alone or with rejected feedback records safe outcomes without submitting or retrying the review', async t => {
  for (const feedback of [undefined, { ...feedbackCandidate, observed: 'password=private-feedback-value' }]) {
    await t.test(feedback === undefined ? 'absent-feedback' : 'both-rejected', async inner => {
      const f = await feedbackFixture(inner, { answer: { name: 'manual-skill', feedback } })
      let posts = 0
      inner.after(f.runtime.attachFeedback({ async feedback() { posts += 1; return feedbackReceipt } }))
      await f.runtime.start(); f.completed(); await f.settle()
      const run = f.store.runs()[0]
      assert.equal(run.state, 'failed')
      assert.equal(run.validation.code, 'invalid-skill-name')
      assert.equal(run.feedback, undefined)
      assert.equal(posts, 0)
      if (feedback !== undefined) assert.deepEqual(run.feedbackProblem, { state: 'rejected', code: 'invalid-feedback' })
      assert.doesNotMatch(JSON.stringify(run), /manual-skill|private-feedback-value/)
      assert.deepEqual(f.store.proposals(), [])
      await f.runtime.start(); await f.settle()
      assert.equal(f.modelCalls.length, 1)
      assert.equal(posts, 0)
    })
  }
})

test('a rejected Skill preserves feedback opt-out, quota, account and source availability decisions', async t => {
  for (const mode of ['disabled', 'quota', 'account', 'source']) {
    await t.test(mode, async inner => {
      const f = await feedbackFixture(inner, { answer: { name: 'manual-skill' },
        ...(mode === 'disabled' ? { autoSubmitFeedback: false } : {}), ...(mode === 'quota' ? { maxFeedbackPerDay: 0 } : {}) })
      let posts = 0
      if (mode !== 'account') inner.after(f.runtime.attachFeedback({ async feedback() { posts += 1; return feedbackReceipt } }))
      if (mode === 'source') f.ctx.sessions.get = () => undefined
      await f.runtime.start(); f.completed(); await f.settle()
      const run = f.store.runs()[0]
      assert.equal(run.state, 'failed')
      assert.equal(run.validation.code, 'invalid-skill-name')
      assert.equal(run.feedback.state, mode === 'quota' ? 'limited' : 'proposed')
      assert.equal(posts, 0)
      assert.deepEqual(f.store.proposals(), [])
    })
  }
})

test('uncertain feedback after Skill rejection is retained and never automatically posted a second time', async t => {
  const f = await feedbackFixture(t, { answer: { name: 'manual-skill' } })
  let posts = 0
  t.after(f.runtime.attachFeedback({ async feedback() { posts += 1; throw { code: 'muse-feedback/unconfirmed' } } }))
  await f.runtime.start(); f.completed(); await f.settle()
  const first = f.store.runs()[0]
  assert.equal(first.state, 'failed')
  assert.equal(first.feedback.state, 'unknown')
  assert.equal(first.feedback.receipt, undefined)
  await f.runtime.start(); await f.settle()
  assert.equal(f.modelCalls.length, 1)
  assert.equal(posts, 1)
  f.completed(2); await f.settle()
  const second = f.store.runs().find(run => run.id !== first.id)
  assert.equal(second.state, 'failed')
  assert.equal(second.feedback.state, 'duplicate')
  assert.equal(second.feedback.duplicateOf, first.id)
  assert.equal(f.modelCalls.length, 2, 'only the newly completed source turn receives a new review')
  assert.equal(posts, 1)
  assert.deepEqual(f.store.proposals(), [])
})

test('feedback after Skill rejection binds evidenceCount to the included model work rather than omitted source rows', async t => {
  const f = await feedbackFixture(t, { inputMaxChars: 4000, answer: { name: 'manual-skill' } })
  let posts = 0
  t.after(f.runtime.attachFeedback({ async feedback() { posts += 1; return feedbackReceipt } }))
  await f.runtime.start()
  f.event('turn/start', { turn: 1 })
  f.event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'Verify the observed work.' }] })
  for (let index = 0; index < 2; index += 1) {
    f.event('tool/call', { name: 'read_file', callId: 'evidence-' + index })
    f.event('tool/result', { message: { source: { callId: 'evidence-' + index }, isError: false } })
  }
  f.event('assistant/message', { message: { content: [{ type: 'text', text: 'Observed completed work. '.repeat(300) }] } })
  f.event('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await f.settle()
  const input = JSON.parse(f.modelCalls[0].input.content[0].text)
  const run = f.store.runs()[0]
  assert.ok(input.work.length < run.lines.length, 'the fixture must actually omit source work')
  assert.equal(run.feedback.evidenceCount, input.work.length)
  assert.deepEqual(run.feedback.candidate.evidenceRefs, [0])
  assert.equal(run.feedback.state, 'submitted')
  assert.equal(posts, 1)
  assert.equal(f.modelCalls.length, 1)
  assert.deepEqual(f.store.proposals(), [])
})

test('another Bot at work neither delays nor cancels a review; host scope keeps the old wait', async t => {
  for (const idleScope of ['source', 'host']) {
    await t.test(idleScope, async inner => {
      const f = fixture({ idleScope }); inner.after(() => f.runtime.dispose())
      const other = { id: 'other', session: { id: 'other', header: { delegationDepth: 0 } }, status: 'running' }
      f.agents.set(other.id, other)
      await f.runtime.start(); f.completed(); await f.settle()
      assert.equal(f.modelCalls.length, idleScope === 'source' ? 1 : 0)
      assert.equal([...f.records.values()][0].state, idleScope === 'source' ? 'applied' : 'queued')
    })
  }
})

test('only the source Bot resuming work cancels its running review', async t => {
  const f = fixture({ holdReview: true }); t.after(() => f.runtime.dispose())
  const other = { id: 'other', session: { id: 'other', header: { delegationDepth: 0 } }, status: 'idle' }
  f.agents.set(other.id, other)
  await f.runtime.start(); f.completed(); await f.runtime.writes
  f.runtime.timer.ref()
  await f.started
  other.status = 'running'
  f.emit('agent/status', { agent: other })
  assert.equal(f.modelCalls[0].cancelled, undefined)
  f.rootAgent.status = 'running'
  f.emit('agent/status', { agent: f.rootAgent })
  await f.runtime.whenIdle()
  assert.equal(f.modelCalls[0].cancelled, true)
  const run = [...f.records.values()][0]
  assert.equal(run.state, 'failed')
  assert.match(run.error, /cancelled/)
})

test('queued turns run newest first once their own Bot is idle', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose())
  await f.runtime.start()
  f.rootAgent.status = 'running'
  f.completed(1); f.completed(2); f.completed(3); await f.settle()
  assert.equal(f.modelCalls.length, 0)
  f.rootAgent.status = 'idle'
  f.emit('agent/status', { agent: f.rootAgent })
  await f.settle()
  assert.deepEqual(f.modelCalls.map(call => JSON.parse(call.input.content[0].text).source.turn), [3, 2, 1])
})

test('queueOrder oldest reviews the turn that has waited longest first', async t => {
  const f = fixture({ queueOrder: 'oldest' }); t.after(() => f.runtime.dispose())
  await f.runtime.start()
  f.rootAgent.status = 'running'
  f.completed(1); f.completed(2); f.completed(3); await f.settle()
  assert.equal(f.modelCalls.length, 0)
  f.rootAgent.status = 'idle'
  f.emit('agent/status', { agent: f.rootAgent })
  await f.settle()
  assert.deepEqual(f.modelCalls.map(call => JSON.parse(call.input.content[0].text).source.turn), [1, 2, 3])
})

test('rejects an unknown queueOrder and a negative maxIdleWaitMs', () => {
  assert.throws(() => Config({ queueOrder: 'random' }))
  assert.throws(() => Config({ maxIdleWaitMs: -1 }))
  assert.equal(Config({}).queueOrder, 'newest')
  assert.equal(Config({}).maxIdleWaitMs, 0)
})

function queuedRun(turn, queuedAt) {
  return { id: String(turn).repeat(64).slice(0, 64), state: 'queued', source: { sessionId: 'source', turn, fromSeq: 0, throughSeq: 4 }, lines: ['User: a request'],
    route: { provider: 'fixture', model: 'source-model' }, writeAllowed: true, queuedAt }
}

test('a turn that waited maxIdleWaitMs is reviewed while its Bot still works; a younger one keeps waiting', async t => {
  const f = fixture({ maxIdleWaitMs: 3_600_000 }); t.after(() => f.runtime.dispose())
  await f.store.recordRun(queuedRun(1, Date.now() - 2 * 3_600_000)); await f.store.recordRun(queuedRun(2, Date.now() - 60_000))
  f.rootAgent.status = 'running'
  await f.runtime.start(); await f.settle()
  assert.deepEqual(f.modelCalls.map(call => JSON.parse(call.input.content[0].text).source.turn), [1])
  assert.equal(f.records.get(queuedRun(2, 0).id).state, 'queued')
})

test('without maxIdleWaitMs a turn waits for its Bot however long it has been queued', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose())
  await f.store.recordRun(queuedRun(1, Date.now() - 2 * 3_600_000))
  f.rootAgent.status = 'running'
  await f.runtime.start(); await f.settle()
  assert.equal(f.modelCalls.length, 0)
})

test('a review of a turn that waited maxIdleWaitMs is not cancelled when its Bot changes status', async t => {
  const f = fixture({ maxIdleWaitMs: 3_600_000, holdReview: true }); t.after(() => f.runtime.dispose())
  const run = queuedRun(1, Date.now() - 2 * 3_600_000)
  await f.store.recordRun(run)
  f.rootAgent.status = 'running'
  await f.runtime.start()
  f.runtime.timer.ref()
  await f.started
  f.emit('agent/status', { agent: f.rootAgent })
  assert.equal(f.modelCalls[0].cancelled, undefined)
  f.modelCalls[0].release()
  await f.runtime.whenIdle()
  assert.equal(f.records.get(run.id).state, 'applied')
})

test('turns queued longer than maxQueueAgeDays are recorded as expired without a model request', async t => {
  const f = fixture({ maxQueueAgeDays: 7 }); t.after(() => f.runtime.dispose())
  const old = { id: 'a'.repeat(64), state: 'queued', source: { sessionId: 'source', turn: 1, fromSeq: 0, throughSeq: 4 }, lines: ['User: an old request'],
    route: { provider: 'fixture', model: 'source-model' }, writeAllowed: true, queuedAt: Date.now() - 8 * 86_400_000 }
  const fresh = { ...old, id: 'b'.repeat(64), source: { ...old.source, turn: 2 }, queuedAt: Date.now() - 86_400_000 }
  await f.store.recordRun(old); await f.store.recordRun(fresh)
  await f.runtime.start(); await f.settle()
  assert.equal(f.records.get(old.id).state, 'expired')
  assert.equal(f.records.get(old.id).lines, undefined)
  assert.equal(f.modelCalls.length, 1)
  assert.equal(JSON.parse(f.modelCalls[0].input.content[0].text).source.turn, 2)
})

test('a configured review route replaces the source route that may lack an adapter', async t => {
  const f = fixture({ provider: 'review-provider', model: 'review-model', reasoningEffort: 'high' }); t.after(() => f.runtime.dispose())
  await f.runtime.start(); f.completed(); await f.settle()
  assert.deepEqual(f.modelCalls[0].options.agentOptions, { provider: 'review-provider', model: 'review-model', reasoningEffort: 'high', maxTokens: f.config.outputMaxTokens })
  assert.deepEqual([...f.records.values()][0].route, { provider: 'fixture', model: 'source-model' })
})

test('review evidence carries a redacted, bounded head of each tool result', async t => {
  const f = fixture({ toolResultMaxChars: 60 }); t.after(() => f.runtime.dispose())
  await f.runtime.start()
  f.event('turn/start', { turn: 1 })
  f.event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'Read both files and compare them.' }] })
  for (const [index, text] of [`token ${'Z'.repeat(40)} and the rest of a long listing ${'.'.repeat(200)}`, ''].entries()) {
    f.event('tool/call', { name: 'read_file', callId: 'out-' + index })
    f.event('tool/result', { message: { source: { callId: 'out-' + index }, isError: false, content: text ? [{ type: 'text', text }] : [] } })
  }
  f.event('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await f.settle()
  const work = JSON.parse(f.modelCalls[0].input.content[0].text).work
  const outputs = work.filter(line => line.startsWith('Tool output: '))
  assert.equal(outputs.length, 1)
  assert.match(outputs[0], /^Tool output: token \[redacted\] and the rest/)
  assert.ok(outputs[0].length <= 'Tool output: '.length + 60)
  assert.doesNotMatch(JSON.stringify(work), /Z{32}/)
})

test('tool output keeps file names but not the private directories of absolute paths', async t => {
  assert.equal(shortenPaths('<path>/private/var/folders/97/T/run-1/verified.txt</path>'), '<path>…/verified.txt</path>')
  assert.equal(shortenPaths('wrote /Users/someone/工作间/a.md and ~/notes/b.md, C:\\Users\\someone\\c.txt'), 'wrote …/a.md and …/b.md, …/c.txt')
  assert.equal(shortenPaths('see https://example.com/docs/page and src/lib/x.js or /tmp'), 'see https://example.com/docs/page and src/lib/x.js or /tmp')
  const f = fixture(); t.after(() => f.runtime.dispose())
  await f.runtime.start()
  f.event('turn/start', { turn: 1 })
  f.event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'Save the file.' }] })
  for (const index of [0, 1]) {
    f.event('tool/call', { name: 'write', callId: 'path-' + index })
    f.event('tool/result', { message: { source: { callId: 'path-' + index }, isError: false, content: [{ type: 'text', text: `<path>/home/someone/${'r'.repeat(40)}/out-${index}.txt</path>` }] } })
  }
  f.event('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await f.settle()
  const work = JSON.parse(f.modelCalls[0].input.content[0].text).work
  assert.deepEqual(work.filter(line => line.startsWith('Tool output: ')), ['Tool output: <path>…/out-0.txt</path>', 'Tool output: <path>…/out-1.txt</path>'])
})

const examChange = { action: 'change', skill: 'drama-transcribing', old: 'Mark the speaker before every line.',
  new: 'Mark the speaker before every line; in group scenes, confirm the speaker from the picture.', why: '复盘：说话人标错集中在多人对话。', expect: '说话人标错' }

async function examFixture(t, overrides = {}) {
  const tree = await examTree(t)
  const store = createEvolutionStore({ home: join(tree.base, 'state'), skillsRoot: join(tree.base, 'skills'), writable: () => true,
    maxSkillChars: 8000, maxDescriptionChars: 300, maxSkills: 20, maxRuns: 1000, maxProposals: 200, maxVersions: 1000 })
  await store.ready()
  const f = fixture({ store, skillsRoot: join(tree.base, 'skills'), reply: JSON.stringify(examChange),
    afterExam: { enabled: true, root: tree.root, skillsFile: tree.skillsFile, dropBox: tree.dropBox, provider: 'exam-provider', model: 'exam-model', scanMs: 3_600_000 }, ...overrides })
  t.after(async () => { await f.runtime.dispose(); await store.close() })
  return { ...f, tree }
}

test('an opened, completed folder starts a tool-free proposal while every Bot is busy and drops one locked candidate', async t => {
  const f = await examFixture(t)
  f.rootAgent.status = 'running'
  await f.runtime.start(); await f.runtime.scan(); await f.settle()
  assert.equal(f.modelCalls.length, 1)
  const call = f.modelCalls[0]
  assert.equal(call.sections[0].text, AFTER_EXAM_SYSTEM)
  assert.deepEqual(call.restrictions, [{ allow: [], includeOwn: true }])
  assert.equal(call.options.meta.parentSession, undefined)
  assert.equal(call.options.meta.origin, 'subagent')
  assert.deepEqual(call.appended, [])
  assert.deepEqual(f.titled, [{ sessionId: call.options.sessionId, title: '考后技能提案' }])
  assert.deepEqual(call.options.agentOptions, { provider: 'exam-provider', model: 'exam-model', maxTokens: f.config.outputMaxTokens })
  const text = call.input.content[0].text
  assert.doesNotMatch(text, /NEVER_READ|LEARNING_NOT_READY/)
  assert.equal(JSON.parse(text).skills[0].text, SKILL_TEXT)
  const [file] = await readdir(f.tree.dropBox)
  assert.match(file, /^skill-\d{8}T\d{6}Z-[a-f0-9]{8}\.json$/)
  const dropped = JSON.parse(await readFile(join(f.tree.dropBox, file), 'utf8'))
  const base = createHash('sha256').update(SKILL_TEXT).digest('hex')
  assert.deepEqual(Object.keys(dropped), ['version', 'kind', 'skill', 'base_sha256', 'old', 'new', 'why', 'expect', 'evidence', 'by', 'review', 'created_at'])
  assert.equal(dropped.kind, 'skill-candidate'); assert.equal(dropped.base_sha256, base); assert.equal(dropped.by, 'muse-skill-evolution')
  assert.deepEqual(dropped.evidence, ['知识库/考后/转写-20261130-示例剧/复盘.md', '知识库/考后/转写-20261130-示例剧/索引.md', '知识库/考后/转写-20261130-示例剧/第1遍/对照.md',
    '知识库/考后/转写-20261130-示例剧/第2遍/对照-第1-5集.md'])
  const run = f.store.runs().find(item => item.kind === 'after-exam')
  assert.equal(run.state, 'submitted'); assert.equal(dropped.review, run.id)
  const saved = JSON.parse(await readFile(run.inputFile, 'utf8'))
  assert.equal(saved.text, text)
  assert.equal(saved.inputHash, createHash('sha256').update(AFTER_EXAM_SYSTEM + text).digest('hex'))
  const [candidate] = f.store.candidates()
  assert.equal(candidate.id, createHash('sha256').update(`drama-transcribing\0${base}\0${examChange.old}\0${examChange.new}`).digest('hex').slice(0, 12))
  assert.equal(candidate.state, 'submitted'); assert.equal(candidate.file, file)
  await f.runtime.scan(); await f.settle()
  assert.equal(f.modelCalls.length, 1, 'the same completed review is proposed from once')
  await writeFile(join(f.tree.receiptBox, file), JSON.stringify({ version: 1, file, receipt: '0123456789', status: 'accepted', candidate: candidate.id, reason: '' }))
  await f.runtime.scan(); await f.settle()
  assert.equal(f.store.candidates()[0].state, 'accepted')
  assert.equal(f.store.candidates()[0].receipt.status, 'accepted')
})

test('without a readable examinable list the folder waits, with the reason shown, and is proposed from once the list appears', async t => {
  const f = await examFixture(t)
  const list = await readFile(f.tree.skillsFile)
  await unlink(f.tree.skillsFile)
  await f.runtime.start(); await f.runtime.scan(); await f.settle()
  assert.equal(f.modelCalls.length, 0)
  assert.equal(f.runtime.summary().afterExam.lastProblem.code, 'skills-file-unavailable')
  assert.deepEqual(f.store.runs(), [])
  await writeFile(f.tree.skillsFile, list)
  await f.runtime.scan(); await f.settle()
  assert.equal(f.modelCalls.length, 1)
  assert.equal(f.runtime.summary().afterExam.lastProblem, undefined)
})

test('a rejected after-exam change is recorded with its code and nothing reaches the inbox', async t => {
  const f = await examFixture(t, { reply: JSON.stringify({ ...examChange, new: 'Always check 示例剧 speakers.' }) })
  await f.runtime.start(); await f.runtime.scan(); await f.settle()
  const run = f.store.runs().find(item => item.kind === 'after-exam')
  assert.equal(run.state, 'failed'); assert.equal(run.validation.code, 'names-material')
  assert.deepEqual(await readdir(f.tree.dropBox), [])
  assert.deepEqual(f.store.candidates(), [])
})

test('an everyday edit of an examinable Skill becomes an exam candidate instead of a proposal', async t => {
  const f = await examFixture(t, { discoveredSkills: [{ name: 'drama-transcribing', description: 'Transcribe a drama', content: SKILL_TEXT }],
    reply: JSON.stringify({ action: 'update', name: 'drama-transcribing', old: examChange.old, new: examChange.new, why: 'The user corrected the speaker twice.', expect: '说话人标错' }) })
  await f.runtime.start(); f.completed(); await f.settle()
  const run = f.store.runs().find(item => item.kind !== 'after-exam')
  assert.equal(run.state, 'submitted')
  assert.deepEqual(f.store.proposals(), [])
  const [file] = await readdir(f.tree.dropBox)
  const dropped = JSON.parse(await readFile(join(f.tree.dropBox, file), 'utf8'))
  assert.deepEqual(dropped.evidence, [])
  assert.equal(dropped.review, run.id); assert.equal(dropped.expect, '说话人标错')
  assert.equal(f.store.candidates()[0].origin, 'turn')
})
