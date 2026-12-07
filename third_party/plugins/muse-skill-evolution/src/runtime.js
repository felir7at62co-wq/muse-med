/** Bounded completed-turn collection, after-exam proposals and one-at-a-time autonomous Skill reviews. */
import { Service } from '@deepseek-ai/cordis'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { applyEdit, reviewCompletedTurn, runToolFreeReview, scrubEvidence, shortenPaths } from './reviewer.js'
import { assertSkillWriteAllowed } from './permissions.js'
import { feedbackFailure, validateFeedbackRecord } from './feedback.js'
import { AFTER_EXAM_SYSTEM, AFTER_EXAM_TITLE, afterExamInput, candidateId, dropCandidate, examinableSkills, localIso, occurrences, parseChange, readReceipt, readyMaterial } from './after-exam.js'

const DAY_MS = 86_400_000
const sha256 = text => createHash('sha256').update(text).digest('hex')
const visibleText = message => (message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n')
const reviewId = id => typeof id === 'string' && id.startsWith('muse-skill-review-')
const utcDay = time => new Date(time).toISOString().slice(0, 10)

/**
 * Keep the newest evidence, including late user corrections, within the configured aggregate budget.
 * @param {object} turn - Process-local collector for one source turn.
 * @param {string} line - Visible task evidence or a tool-name outcome summary.
 * @param {number} maximum - Maximum stored character count.
 */
function keepLine(turn, line, maximum) {
  const text = scrubEvidence(line).slice(-maximum)
  turn.lines.push(text)
  turn.chars += text.length
  while (turn.chars > maximum && turn.lines.length > 1) turn.chars -= turn.lines.shift().length
}

/** One Host-owned queue; the service exposes observable quiescence for lifecycle consumers. */
export class EvolutionRuntime extends Service {
  constructor(ctx, { config, store }) {
    super(ctx, 'museSkillEvolution')
    this.config = config
    this.store = store
    this.turns = new Map()
    this.pending = new Map()
    this.exams = new Map()
    this.activity = new Map()
    this.controller = new AbortController()
    this.running = undefined
    this.writes = Promise.resolve()
    this.timer = undefined
    this.timerDone = undefined
    this.scanTimer = undefined
    this.scanning = undefined
    this.bootAt = Date.now()
    this.lastActivity = this.bootAt
    this.activeReview = undefined
    this.activeSource = undefined
    this.activeStale = false
    this.closed = false
    this.feedbackProvider = undefined
    this.defaultModel = undefined
    this.afterExamState = { lastScanAt: undefined, lastProblem: undefined }
    if (config.enabled) {
      ctx.on('session/event', (session, event) => { this.collect(session, event) })
      ctx.on('agent/status', ({ agent }) => {
        if (!this.normal(agent.session)) return
        this.touch(agent.session.id)
        if (agent.status !== 'idle' && !this.activeStale && (this.config.idleScope === 'host' || this.activeSource === agent.session.id)) this.activeReview?.abort()
        this.arm()
      })
    }
  }

  /**
   * Restore only already-collected pending batches; existing Session logs are never scanned.
   * @returns {Promise<void>} Completion after persisted queue metadata is checked.
   */
  async start() {
    await this.store.recoverFeedback?.()
    const now = Date.now()
    for (const run of await this.store.runs()) {
      if (run.state === 'queued' && Array.isArray(run.lines) && run.route && run.source) {
        if (this.expired(run, now)) await this.expire(run)
        else this.pending.set(run.id, run)
      } else if (run.state === 'running') await this.store.recordRun({ ...run, state: 'failed', error: 'A previous review was interrupted; no automatic retry was made.' })
    }
    if (this.config.enabled && this.config.afterExam.enabled) this.scheduleScan(0)
    this.arm()
  }

  normal(session) {
    return session.header.origin !== 'subagent' && (session.header.delegationDepth ?? 0) === 0 && !reviewId(session.id)
  }

  touch(sessionId) {
    const now = Date.now()
    this.lastActivity = now
    this.activity.set(sessionId, now)
  }

  idle() {
    return this.ctx.agents.list().every(agent => !this.normal(agent.session) || agent.status === 'idle')
  }

  sourceIdle(job) {
    const agent = this.ctx.agents.list().find(item => item.session.id === job.source.sessionId)
    return agent === undefined || agent.status === 'idle'
  }

  expired(job, now) {
    return typeof job.queuedAt !== 'number' || now - job.queuedAt > this.config.maxQueueAgeDays * DAY_MS
  }

  /**
   * Whether a queued turn has waited `maxIdleWaitMs` and may be reviewed whatever its Bot is doing.
   * @param {object} job - Queued completed turn.
   * @param {number} now - Current time.
   * @returns {boolean} True when the wait limit is set and reached.
   */
  stale(job, now) {
    return this.config.maxIdleWaitMs > 0 && typeof job.queuedAt === 'number' && now - job.queuedAt >= this.config.maxIdleWaitMs
  }

  /**
   * Remaining idle delay before a queued turn may be reviewed.
   * @param {object} job - Queued completed turn.
   * @param {number} now - Current time.
   * @returns {number | undefined} Milliseconds to wait (0 once the turn is stale), or undefined while its Bot (or, in host scope, any root Bot) is working.
   */
  legacyDelay(job, now) {
    if (this.stale(job, now)) return 0
    const host = this.config.idleScope === 'host'
    if (host ? !this.idle() : !this.sourceIdle(job)) return undefined
    const last = host ? this.lastActivity : (this.activity.get(job.source.sessionId) ?? this.bootAt)
    return Math.max(0, this.config.idleMs - (now - last))
  }

  /** The next job to run now: after-exam proposals first, then expired entries, then the ready completed turn that `queueOrder` names (newest by default). */
  nextJob(now) {
    const exam = this.exams.values().next().value
    if (exam !== undefined) return { kind: 'exam', job: exam }
    let newest
    for (const job of this.pending.values()) {
      if (this.expired(job, now)) return { kind: 'expire', job }
      if (this.legacyDelay(job, now) === 0 && (newest === undefined || (this.config.queueOrder === 'oldest' ? job.queuedAt < newest.queuedAt : job.queuedAt >= newest.queuedAt))) newest = job
    }
    return newest === undefined ? undefined : { kind: 'legacy', job: newest }
  }

  nextDelay(now) {
    if (this.exams.size > 0) return 0
    let delay
    for (const job of this.pending.values()) {
      if (this.expired(job, now)) return 0
      const wait = this.legacyDelay(job, now)
      if (wait !== undefined && (delay === undefined || wait < delay)) delay = wait
    }
    return delay
  }

  collect(session, event) {
    if (this.closed || !this.normal(session)) return
    if (event.type === 'turn/start') {
      this.touch(session.id)
      this.turns.set(session.id, { turn: event.data.turn, fromSeq: event.seq, lines: [], chars: 0, userLines: [], userChars: 0,
        toolIds: new Set(), toolCalls: 0, successfulTools: 0, human: false })
      return
    }
    const turn = this.turns.get(session.id)
    if (turn === undefined) return
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      turn.human = true
      const text = `User: ${scrubEvidence(visibleText(event.data)).slice(-Math.floor(this.config.inputMaxChars / 2))}`
      turn.userLines.push(text)
      turn.userChars += text.length
      while (turn.userChars > this.config.inputMaxChars / 2 && turn.userLines.length > 1) turn.userChars -= turn.userLines.shift().length
      keepLine(turn, text, this.config.inputMaxChars)
    } else if (event.type === 'assistant/message') {
      keepLine(turn, `Assistant: ${visibleText(event.data.message)}`, this.config.inputMaxChars)
    } else if (event.type === 'tool/call' && !['muse_skill_evolution', 'muse_feedback_submit', 'muse_feedback_status', 'show_view'].includes(event.data.name)) {
      turn.toolCalls += 1
      turn.toolIds.add(event.data.callId)
      keepLine(turn, `Tool: ${event.data.name}`, this.config.inputMaxChars)
    } else if (event.type === 'tool/result' && turn.toolIds.has(event.data.message.source.callId)) {
      if (event.data.message.isError !== true) turn.successfulTools += 1
      keepLine(turn, `Tool result: ${event.data.message.isError === true ? 'failed' : 'completed'}`, this.config.inputMaxChars)
      // Drop private directories, then redact, then shorten, so a cut cannot leave the visible half of a credential.
      const output = this.config.toolResultMaxChars > 0 ? scrubEvidence(shortenPaths(visibleText(event.data.message).trim())).slice(0, this.config.toolResultMaxChars) : ''
      if (output !== '') keepLine(turn, `Tool output: ${output}`, this.config.inputMaxChars)
    } else if (event.type === 'turn/end') {
      this.turns.delete(session.id)
      if (event.data.reason.kind !== 'completed' || !turn.human || turn.toolCalls < this.config.minToolCalls || turn.successfulTools === 0) return
      const agent = this.ctx.agents.get(session.id)
      const selected = session.requestHeader()?.config ?? agent?.model.current()
      if (!selected?.provider || !selected.model) return
      const id = createHash('sha256').update(`${session.id}:${turn.turn}:${event.seq}`).digest('hex')
      const job = { id, state: 'queued', source: { sessionId: session.id, turn: turn.turn, fromSeq: turn.fromSeq, throughSeq: event.seq,
        ...(session.header.cwd === undefined ? {} : { cwd: session.header.cwd }) },
      lines: [...new Set([...turn.userLines, ...turn.lines])], route: { provider: selected.provider, model: selected.model,
        ...(selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort }) },
      writeAllowed: this.ctx.sandboxPolicy.resolve({ session }).mode !== 'read-only', queuedAt: Date.now() }
      this.writes = this.writes.then(async () => {
        if (this.closed) return
        await this.store.recordRun(job)
        this.pending.set(job.id, job)
        this.arm()
      }).catch(() => { this.ctx.logger.warn('Skill learning could not save completed work; no review was started.') })
    }
  }

  arm() {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
      this.releaseTimer?.()
      this.timerDone = undefined
    }
    if (this.closed || !this.config.enabled || this.running !== undefined) return
    const delay = this.nextDelay(Date.now())
    if (delay === undefined) return
    this.timerDone = new Promise(resolve => { this.releaseTimer = resolve })
    this.timer = setTimeout(() => {
      this.timer = undefined
      const release = this.releaseTimer
      this.timerDone = undefined
      this.releaseTimer = undefined
      this.running = this.run().catch(() => { this.ctx.logger.warn('Skill learning stopped before its outcome could be recorded.') })
        .finally(() => { this.running = undefined; this.arm() })
      release()
    }, delay)
    this.timer.unref?.()
  }

  async catalog(job) {
    const own = (await this.store.catalog()).filter(skill => skill.owned === true)
    const byName = new Map(own.map(skill => [skill.name, skill]))
    const sourceAgent = this.ctx.agents.get(job.source.sessionId)
    const lookup = { cwd: job.source.cwd, signal: this.controller.signal, ...(sourceAgent === undefined ? {} : { scope: sourceAgent }) }
    const catalog = await this.ctx.skills.snapshot(lookup)
    if (!catalog.complete) throw new Error('Skill discovery was incomplete; no review was started')
    let bodyChars = own.reduce((size, skill) => size + skill.content.length, 0)
    for (const skill of catalog.skills) {
      if (byName.has(skill.name)) continue
      const row = { name: skill.name, description: skill.description, owned: false, path: skill.path }
      if (bodyChars < this.config.inputMaxChars) {
        const definition = await this.ctx.skills.get(skill.name, lookup)
        if (definition !== undefined && definition.content.trim().length > 0 && definition.content.length <= this.config.contentMaxChars) {
          row.content = definition.content
          row.currentHash = createHash('sha256').update(`${definition.description}\n${definition.content}`).digest('hex')
          bodyChars += definition.content.length
        }
      }
      byName.set(skill.name, row)
    }
    return [...byName.values()]
  }

  /**
   * Own one optional account provider until all started submissions and receipts settle.
   * @param {object} service - Existing account service; it owns authentication and bounded transport.
   * @returns {Function} Async disposer preventing admission and draining its submissions.
   */
  attachFeedback(service) {
    const provider = { service, pending: new Set(), closed: false }
    this.feedbackProvider = provider
    return async () => {
      provider.closed = true
      if (this.feedbackProvider === provider) this.feedbackProvider = undefined
      await Promise.allSettled([...provider.pending])
    }
  }

  /** Review route for completed turns: the configured route, else the source turn's own route. */
  legacyRoute(job) {
    return this.config.provider === undefined ? job.route : { provider: this.config.provider, model: this.config.model,
      ...(this.config.reasoningEffort === undefined ? {} : { reasoningEffort: this.config.reasoningEffort }) }
  }

  /** Route for after-exam proposals: its own setting, the review setting, then the Host default model. */
  examRoute() {
    const own = this.config.afterExam
    if (own.provider !== undefined) return { provider: own.provider, model: own.model, ...(own.reasoningEffort === undefined ? {} : { reasoningEffort: own.reasoningEffort }) }
    if (this.config.provider !== undefined) return { provider: this.config.provider, model: this.config.model, ...(this.config.reasoningEffort === undefined ? {} : { reasoningEffort: this.config.reasoningEffort }) }
    return this.defaultModel?.currentSelection()
  }

  async skillOutcome(job, result, catalog, signal) {
    const candidate = result.proposal
    if (candidate.action === 'rejected') return { state: 'failed',
      error: 'The Skill proposal was rejected without creating or applying a Skill; inspect its saved review Session. Feedback is evaluated independently.',
      validation: { format: 'rejected', semantic: 'not_performed', code: candidate.code } }
    if (candidate.action === 'none') return { state: 'none' }
    const previous = catalog.find(skill => skill.name === candidate.name)
    if (candidate.action === 'create' && previous !== undefined) throw new Error('A Skill with this name already exists')
    if (candidate.action === 'update' && (previous === undefined || previous.currentHash === undefined || typeof previous.content !== 'string'
      || !result.reviewedSkills.includes(candidate.name))) throw new Error('The proposed Skill lacks a complete reviewed baseline')
    if (candidate.action === 'update' && this.config.afterExam.enabled) {
      const routed = await this.examCandidateFromTurn(job, candidate, signal)
      if (routed !== undefined) return routed
    }
    let proposed = candidate
    if (candidate.action === 'update') {
      const content = applyEdit(previous.content, candidate)
      if (content === undefined || content.trim() === '' || content.length > this.config.contentMaxChars) return { state: 'failed',
        error: 'The Skill edit did not match exactly one passage of the reviewed Skill; no Skill was changed.',
        validation: { format: 'rejected', semantic: 'not_performed', code: 'invalid-skill-edit' } }
      proposed = { action: 'update', name: candidate.name, description: previous.description, content, why: candidate.why, edit: { old: candidate.old, new: candidate.new } }
    }
    const duplicate = (await this.store.proposals()).find(proposal => ['pending', 'blocked'].includes(proposal.state)
      && proposal.action === proposed.action && proposal.name === proposed.name && proposal.description === proposed.description && proposal.content === proposed.content)
    signal.throwIfAborted()
    const proposal = duplicate ?? await this.store.addProposal({ ...proposed, source: job.source, reviewSessionId: job.reviewSessionId,
      ...(previous?.currentHash === undefined ? {} : { baseHash: previous.currentHash }) })
    let state = 'proposed'
    if (this.config.autoApplyOwned && job.writeAllowed && (proposed.action === 'create' || previous?.owned === true)) {
      try {
        const sourceSession = this.ctx.sessions.get(job.source.sessionId)
        if (sourceSession === undefined) throw new Error('The source Session is no longer available')
        await assertSkillWriteAllowed(this.ctx, sourceSession, this.config.skillsRoot)
        signal.throwIfAborted()
        const applied = await this.store.apply(proposal.id, { automatic: true })
        state = applied.state === 'applied' ? 'applied' : 'blocked'
      } catch (error) {
        signal.throwIfAborted()
        state = 'blocked'
      }
    }
    return { state, proposalId: proposal.id, validation: { format: 'passed', semantic: 'not_performed' } }
  }

  /**
   * Send an edit of an examinable Skill to the exam inbox instead of the proposal list.
   * @returns {Promise<object | undefined>} Run outcome, or undefined when the Skill is not on the examinable list.
   */
  async examCandidateFromTurn(job, candidate, signal) {
    const listed = await examinableSkills(this.config.afterExam)
    if (!listed.ok) {
      this.problem(listed.code)
      return listed.code.startsWith('skills-file') ? undefined : { state: 'failed', error: 'The examinable Skill file could not be read; no candidate was sent.', validation: { format: 'passed', semantic: 'not_performed', code: listed.code } }
    }
    const skill = listed.skills.find(item => item.name === candidate.name)
    if (skill === undefined) return undefined
    if (occurrences(skill.text, candidate.old) !== 1) return { state: 'failed', error: 'The edit does not match exactly one passage of the examinable Skill text; no candidate was sent.',
      validation: { format: 'rejected', semantic: 'not_performed', code: 'invalid-skill-edit' } }
    signal.throwIfAborted()
    const outcome = await this.submitCandidate({ origin: 'turn', review: job.id, skill, old: candidate.old, next: candidate.new, why: candidate.why,
      expect: candidate.expect ?? '', evidence: [] })
    return { state: outcome.state === 'drop-failed' ? 'failed' : 'submitted', candidateId: outcome.id, ...(outcome.duplicate ? { duplicate: true } : {}),
      validation: { format: 'passed', semantic: 'exam' } }
  }

  /**
   * Lock one candidate by its inbox identity and drop it into the exam inbox once.
   * @returns {Promise<object>} The retained candidate record, flagged `duplicate` when it was already known.
   */
  async submitCandidate({ origin, review, skill, old, next, why, expect, evidence }) {
    const id = candidateId({ skill: skill.name, base: skill.base, old, next })
    const known = this.store.candidates().find(record => record.id === id)
    if (known !== undefined) return { ...known, duplicate: true }
    const record = { id, origin, review, skill: skill.name, base: skill.base, old, new: next, why, expect, evidence, state: 'drop-failed', at: new Date().toISOString() }
    return this.store.recordCandidate(await this.drop(record))
  }

  async drop(record) {
    const now = new Date()
    const body = { version: 1, kind: 'skill-candidate', skill: record.skill, base_sha256: record.base, old: record.old, new: record.new,
      why: record.why, expect: record.expect, evidence: record.evidence, by: this.config.afterExam.by, review: record.review, created_at: localIso(now) }
    try {
      const { file, receipt } = await dropCandidate(this.config.afterExam.dropBox, body, now)
      const { error: _error, ...rest } = record
      return { ...rest, state: 'submitted', file, inboxReceipt: receipt, droppedAt: now.toISOString() }
    } catch (error) {
      this.ctx.logger.warn('A Skill candidate could not be written into the exam inbox; it is retained and retried at the next scan.')
      return { ...record, state: 'drop-failed', error: typeof error?.code === 'string' ? error.code : 'write-failed' }
    }
  }

  problem(code) {
    if (this.afterExamState.lastProblem?.code !== code) this.ctx.logger.warn(`After-exam Skill proposals are waiting: ${code}`)
    this.afterExamState.lastProblem = { code, at: Date.now() }
  }

  scheduleScan(delay) {
    if (this.closed || !this.config.enabled || !this.config.afterExam.enabled) return
    clearTimeout(this.scanTimer)
    this.scanTimer = setTimeout(() => {
      this.scanTimer = undefined
      this.scanning = this.scan().catch(() => { this.ctx.logger.warn('After-exam material could not be scanned; the next scan retries.') })
        .finally(() => { this.scanning = undefined; this.scheduleScan(this.config.afterExam.scanMs) })
    }, delay)
    this.scanTimer.unref?.()
  }

  /**
   * Read inbox receipts, retry unsent candidates and queue newly completed opened folders.
   * @returns {Promise<void>} Completion after ready folders are queued; proposals run through the review queue.
   */
  async scan() {
    if (this.closed) return
    const options = this.config.afterExam
    this.afterExamState.lastScanAt = Date.now()
    const receipts = options.receiptBox ?? join(dirname(options.dropBox), '.exam-drop-done')
    for (const candidate of this.store.candidates()) {
      if (this.closed) return
      if (candidate.state === 'drop-failed') { await this.store.recordCandidate(await this.drop(candidate)); continue }
      if (candidate.state !== 'submitted' || candidate.file === undefined) continue
      const receipt = await readReceipt(receipts, candidate.file)
      if (receipt !== undefined) await this.store.recordCandidate({ ...candidate, state: receipt.status, receipt: { ...receipt, at: new Date().toISOString() } })
    }
    let folders
    try { folders = await readyMaterial(options) } catch (error) {
      this.problem(typeof error?.code === 'string' ? `material-${error.code}` : 'material-unreadable')
      return
    }
    const known = new Set((await this.store.runs()).map(run => run.id))
    for (const material of folders) {
      const id = sha256(`after-exam\n${material.folder}\n${material.reviewSha256}`)
      if (!known.has(id) && !this.exams.has(id)) this.exams.set(id, { id, material, queuedAt: Date.now() })
    }
    this.arm()
  }

  async run() {
    while (!this.closed) {
      const next = this.nextJob(Date.now())
      if (next === undefined) return
      if (next.kind === 'expire') await this.expire(next.job)
      else if (next.kind === 'exam') await this.runExam(next.job)
      else if (!await this.runLegacy(next.job)) return
    }
  }

  async expire(job) {
    const { lines: _lines, ...rest } = job
    this.pending.delete(job.id)
    await this.store.recordRun({ ...rest, state: 'expired', finishedAt: Date.now() })
  }

  /**
   * Propose one change from one opened folder. Other Bots' activity never cancels it.
   * @param {object} job - Ready folder and its run identity.
   * @returns {Promise<void>} Completion after the run outcome is recorded, or after a missing prerequisite leaves the folder for a later scan.
   */
  async runExam(job) {
    const options = this.config.afterExam
    let started
    try {
      const listed = await examinableSkills(options)
      if (!listed.ok) { this.problem(listed.code); return }
      const route = this.examRoute()
      if (route === undefined) { this.problem('no-route'); return }
      this.afterExamState.lastProblem = undefined
      const names = new Set(listed.skills.map(skill => skill.name))
      const proposed = this.store.candidates().filter(candidate => names.has(candidate.skill))
      const input = afterExamInput(job.material, listed.skills, proposed, options)
      started = { id: job.id, kind: 'after-exam', state: 'running', source: { material: job.material.folder, reviewSha256: job.material.reviewSha256 },
        reviewSessionId: `muse-skill-review-${randomUUID()}`, queuedAt: job.queuedAt, startedAt: Date.now() }
      if (input.code !== undefined) {
        await this.store.recordRun({ ...started, state: 'failed', finishedAt: Date.now(), error: 'The after-exam input does not fit its configured budget; no model request was made.',
          validation: { format: 'not_performed', semantic: 'not_performed', code: input.code } })
        return
      }
      const inputHash = sha256(AFTER_EXAM_SYSTEM + input.text)
      const inputFile = await this.store.saveInput(job.id, { version: 1, run: job.id, inputHash, system: AFTER_EXAM_SYSTEM, text: input.text, route,
        evidence: input.evidence, omitted: input.omitted, skills: listed.skills.map(skill => ({ name: skill.name, path: skill.path, base: skill.base })) })
      started = { ...started, inputHash, inputFile, evidence: input.evidence, ...(input.omitted.length ? { omitted: input.omitted } : {}) }
      await this.store.recordRun(started)
      const reply = await runToolFreeReview(this.ctx, this.config, { sessionId: started.reviewSessionId, system: AFTER_EXAM_SYSTEM, section: 'muse-skill-evolution:after-exam',
        text: input.text, route, meta: {}, source: { kind: 'muse-skill-evolution', form: 'notice', summary: 'Propose one Skill change from opened after-exam material', material: job.material.folder }, title: AFTER_EXAM_TITLE },
      this.controller.signal)
      const change = parseChange(reply, listed.skills, proposed, job.material.names, options)
      if (change.action === 'none') { await this.store.recordRun({ ...started, state: 'none', finishedAt: Date.now() }); return }
      if (change.action === 'rejected') {
        await this.store.recordRun({ ...started, state: 'failed', finishedAt: Date.now(), error: 'The after-exam change was rejected; no candidate was sent.',
          validation: { format: 'rejected', semantic: 'not_performed', code: change.code } })
        return
      }
      const skill = listed.skills.find(item => item.name === change.skill)
      const candidate = await this.submitCandidate({ origin: 'after-exam', review: job.id, skill, old: change.old, next: change.new, why: change.why, expect: change.expect,
        evidence: input.evidence.map(page => page.path) })
      await this.store.recordRun({ ...started, state: candidate.state === 'drop-failed' ? 'failed' : 'submitted', finishedAt: Date.now(), candidateId: candidate.id,
        ...(candidate.duplicate ? { duplicate: true } : {}), validation: { format: 'passed', semantic: 'exam' } })
    } catch (error) {
      if (started !== undefined) await this.store.recordRun({ ...started, state: 'failed', finishedAt: Date.now(),
        error: this.controller.signal.aborted ? 'The after-exam review was cancelled by shutdown. No automatic retry was made.' : 'The after-exam review failed validation or execution. Inspect its saved review Session and input.' })
      else throw error
    } finally { this.exams.delete(job.id) }
  }

  /**
   * Review one completed turn while its source Bot stays idle.
   * @param {object} queued - Persisted queued turn.
   * @returns {Promise<boolean>} False when the source Bot resumed before the review started; the turn stays queued.
   */
  async runLegacy(queued) {
    let job = queued, skillSettled = false, keep = false
    const review = new AbortController()
    const reviewSignal = AbortSignal.any([this.controller.signal, review.signal])
    this.activeReview = review
    this.activeSource = job.source.sessionId
    this.activeStale = this.stale(job, Date.now())
    try {
      const catalog = await this.catalog(job)
      this.controller.signal.throwIfAborted()
      if (review.signal.aborted || this.legacyDelay(job, Date.now()) !== 0) { keep = true; return false }
      job = { ...job, state: 'running', reviewSessionId: `muse-skill-review-${randomUUID()}`, startedAt: Date.now() }
      await this.store.recordRun(job)
      const reportedFeedback = (await this.store.runs()).filter(run => run.feedback !== undefined && run.feedback.state !== 'duplicate').map(run => run.feedback.candidate)
      const result = await reviewCompletedTurn(this.ctx, this.config, { ...job, route: this.legacyRoute(job), reportedFeedback }, catalog, reviewSignal)
      reviewSignal.throwIfAborted()
      let outcome
      try { outcome = await this.skillOutcome(job, result, catalog, reviewSignal) }
      catch (error) {
        reviewSignal.throwIfAborted()
        outcome = { state: 'failed', error: 'The Skill proposal could not be applied or validated; feedback is evaluated independently.' }
      }
      await this.store.recordRun({ ...job, ...outcome, finishedAt: Date.now(), inputHash: result.inputHash,
        ...(result.proposal.feedbackProblem === undefined ? {} : { feedbackProblem: result.proposal.feedbackProblem }) })
      skillSettled = true
      if (result.proposal.feedback !== undefined && !reviewSignal.aborted && !this.closed) {
        await this.submitFeedback(job, result.proposal.feedback, result.evidenceCount, reviewSignal)
      }
    } catch (error) {
      if (skillSettled) this.ctx.logger.warn('The product feedback outcome could not be recorded; inspect its retained intent before any further submission.')
      else await this.store.recordRun({ ...job, state: 'failed', finishedAt: Date.now(),
        error: reviewSignal.aborted ? 'Skill review was cancelled. No automatic retry was made.' : 'Skill review failed validation or execution. Inspect its saved review Session before retrying.' })
    } finally {
      this.activeReview = undefined
      this.activeSource = undefined
      this.activeStale = false
      if (!keep) this.pending.delete(queued.id)
    }
    return true
  }

  async deliverFeedback(job, candidate, evidenceCount, signal, provider) {
    signal.throwIfAborted()
    const sourceAvailable = this.ctx.sessions.get(job.source.sessionId) !== undefined
    const available = provider !== undefined && !provider.closed && provider === this.feedbackProvider
    const enabled = this.config.enabled && this.config.autoSubmitFeedback
    const claim = await this.store.claimFeedback(job.id, candidate, { evidenceCount,
      submit: enabled && available && sourceAvailable, maxPerDay: this.config.maxFeedbackPerDay, now: Date.now(),
      reason: !enabled ? 'disabled' : !sourceAvailable ? 'source-unavailable' : 'account-unavailable' })
    if (!claim.send) return
    const feedback = claim.feedback
    if (signal.aborted || this.closed || provider.closed || provider !== this.feedbackProvider) {
      await this.store.settleFeedback(job.id, feedback.hash, { state: 'blocked', code: 'cancelled-before-send' }, Date.now())
      return
    }
    let outcome
    try {
      const receipt = await provider.service.feedback(feedback.request)
      outcome = { state: 'submitted', receipt: { id: receipt.id, revision: receipt.revision, deduplication: receipt.deduplication ?? 'unavailable' } }
      validateFeedbackRecord({ ...feedback, ...outcome, finishedAt: Date.now() })
    } catch (error) { outcome = feedbackFailure(error) }
    // The account transport has its own deadline. Once started, retain its actual result even if activity resumed.
    await this.store.settleFeedback(job.id, feedback.hash, outcome, Date.now())
  }

  async submitFeedback(job, candidate, evidenceCount, signal) {
    const provider = this.feedbackProvider
    const task = this.deliverFeedback(job, candidate, evidenceCount, signal, provider)
    provider?.pending.add(task)
    try { await task } finally { provider?.pending.delete(task) }
  }

  /**
   * Counts shown by the management tool; nothing here limits reviews.
   * @returns {object} Today's started reviews, queue sizes and the after-exam scan state.
   */
  summary() {
    const today = utcDay(Date.now())
    const runs = this.store.runs()
    return { reviewsToday: runs.filter(run => typeof run.startedAt === 'number' && utcDay(run.startedAt) === today).length,
      queuedTurns: this.pending.size, idleScope: this.config.idleScope, maxQueueAgeDays: this.config.maxQueueAgeDays,
      afterExam: { enabled: this.config.afterExam.enabled, waiting: this.exams.size,
        ...(this.afterExamState.lastScanAt === undefined ? {} : { lastScanAt: this.afterExamState.lastScanAt }),
        ...(this.afterExamState.lastProblem === undefined ? {} : { lastProblem: this.afterExamState.lastProblem }) } }
  }

  /**
   * Wait for collected writes, an already-scheduled idle delay, an active scan and active reviews.
   * @returns {Promise<void>} Quiescence; queued work blocked by activity may remain.
   */
  async whenIdle() {
    await this.writes
    while (this.running !== undefined || this.timerDone !== undefined || this.scanning !== undefined) await (this.running ?? this.timerDone ?? this.scanning)
  }

  /**
   * Cancel and drain pending work before the owning store closes.
   * @returns {Promise<void>} All plugin-owned asynchronous work has settled.
   */
  async dispose() {
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.scanTimer)
    this.timer = undefined
    this.scanTimer = undefined
    this.releaseTimer?.()
    this.timerDone = undefined
    this.controller.abort()
    await this.writes
    await this.scanning
    await this.running
    this.turns.clear()
  }
}
