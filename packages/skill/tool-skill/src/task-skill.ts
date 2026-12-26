/** Restore the task skills in effect from their verified sources when their original messages leave the model's history. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { agentCarrier, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, HarnessError, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq, type SessionEvent, type UserMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import {
  isModelInvocable, isUserInvocable, renderSkillContent, type SkillDefinition, type SkillInvocationSource,
} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import { taskSources } from './task-sources.ts'

const version = z.string().regex(/^[a-f0-9]{64}$/u)
const loaded = z.object({ kind: z.literal('task-skill-loaded'), name: z.string(), provider: z.string().optional(), version })
const released = z.object({ kind: z.literal('task-skill-ended'), name: z.string(), activation: z.number().int().nonnegative() })
const activeSchema = z.object({
  name: z.string(), provider: z.string().optional(), version, seq: z.number().int().nonnegative(),
  explicit: z.boolean(), shownHash: version.nullable(),
})
const taskLabel = z.string().regex(/^[^\p{Cc}\p{Cf}<>]{1,80}$/u).refine(text => text.trim() === text)
const newLabel = taskLabel.refine(text => !text.startsWith('@'))
const selected = z.discriminatedUnion('action', [
  z.object({ action: z.literal('new'), task: newLabel, previous: newLabel.optional() }),
  z.object({ action: z.literal('resume'), task: taskLabel }),
])
type Selection = z.infer<typeof selected>
const projectSchema = z.object({
  start: z.number().int().nonnegative(), active: z.array(activeSchema), label: taskLabel,
})
const stateSchema = projectSchema.extend({
  label: taskLabel.optional(), paused: z.array(projectSchema).optional(),
})
type TaskState = z.infer<typeof stateSchema>
type ActiveSkill = z.infer<typeof activeSchema>
type VerifiedMethod = Pick<SkillDefinition, 'provider' | 'metadata'>
type PreparedSkill = { seq: number; text: string; complete: boolean; verified?: VerifiedMethod } | { seq: null; text: string }

/** Name in `taskSkills` that makes every skill the model or user loads a task skill. */
export const ANY_TASK_SKILL = '*'

/** Tool calls that run only while one task skill is in effect. Every rule matching a call applies. */
export interface ToolSkillRule {
  /** Exact tool names, or a prefix followed by `*`. */
  readonly tools: readonly string[]
  /** Task skill that must be in effect before those calls run. */
  readonly skill: string
  /**
   * Top-level arguments that narrow the rule to some calls of those tools: the rule applies only when each
   * named argument of the call is a string equal to one of its listed values.
   */
  readonly arguments?: Readonly<Record<string, readonly string[]>>
}

function matchesTool(pattern: string, tool: string): boolean {
  return pattern.endsWith('*') ? tool.startsWith(pattern.slice(0, -1)) : pattern === tool
}

function matchesCall(rule: ToolSkillRule, tool: string, args: unknown): boolean {
  if (!rule.tools.some(pattern => matchesTool(pattern, tool))) return false
  // Spreading copies the named values of an object and nothing from null or a number, so a rule that names
  // an argument does not apply to a call whose arguments are not an object.
  const given = new Map<string, unknown>(Object.entries({ ...(args as object) }))
  return Object.entries({ ...rule.arguments }).every(([name, values]) => {
    const value = given.get(name)
    return typeof value === 'string' && values.includes(value)
  })
}

/**
 * Count the task skills one tool can require at once. Argument conditions are ignored, so rules that
 * no single call satisfies together still count together.
 * @param rules - Tool requirements of one preset.
 * @returns The largest number of distinct skills required by rules that share a tool name.
 */
export function toolSkillDemand(rules: readonly ToolSkillRule[]): number {
  // A name equal to a prefix matches every rule that a longer name under that prefix could match by prefix.
  const names = new Set(rules.flatMap(rule => rule.tools.map(pattern => pattern.endsWith('*') ? pattern.slice(0, -1) : pattern)))
  return Math.max(0, ...[...names].map(name =>
    new Set(rules.filter(rule => rule.tools.some(pattern => matchesTool(pattern, name))).map(rule => rule.skill)).size))
}

/**
 * Choose the skills to load so that every required one is in effect afterwards. Loading releases the
 * oldest skills beyond the limit; a required skill that this loading would release is loaded again.
 * @param required - Distinct skills one call requires; no more than `limit`.
 * @param active - Skills in effect, oldest first.
 * @param limit - Task skills kept in effect at once.
 * @returns The skills to load, in loading order.
 */
function skillsToLoad(required: readonly string[], active: readonly string[], limit: number): string[] {
  let load = required.filter(name => !active.includes(name))
  for (;;) {
    const rest = active.filter(name => !load.includes(name))
    const kept = rest.slice(Math.max(0, rest.length - (limit - load.length)))
    const released = required.filter(name => !load.includes(name) && !kept.includes(name))
    if (released.length === 0) return load
    load = [...load, ...released]
  }
}

/** Put one activation last, replacing the same skill's earlier activation, and keep the newest `limit`. */
function activate(state: TaskState, next: ActiveSkill, limit: number): TaskState {
  return { ...state, active: [...state.active.filter(item => item.name !== next.name), next].slice(-limit) }
}

/**
 * Identify one provider's exact instructions independently of its installation directory.
 * @param skill - Selected skill owner, name and unmodified instructions.
 * @returns Lowercase SHA-256.
 */
export function taskSkillVersion(skill: Pick<SkillDefinition, 'name' | 'provider' | 'content'>): string {
  return createHash('sha256').update(JSON.stringify([skill.name, skill.provider, skill.content])).digest('hex')
}

function shownHash(content: readonly ContentBlock[]): string | null {
  const [block] = content
  return content.length === 1 && block?.type === 'text' ? createHash('sha256').update(block.text).digest('hex') : null
}


// A task's first event also selects its provider binding. A paused task keeps that exact
// position and its own activation order, including names shared with the selected task.
function taskLabelOf(state: TaskState): string {
  return state.label ?? `@${state.start}`
}

function rejectSelection(state: TaskState, choice: Selection): string | undefined {
  if (choice.action === 'resume') {
    if (taskLabelOf(state) !== choice.task && !state.paused?.some(item => item.label === choice.task)) {
      return 'Unknown task. List the tasks in this conversation and use an exact label.'
    }
    return undefined
  }
  const previous = choice.previous ?? taskLabelOf(state)
  if (choice.previous !== undefined && (state.active.length === 0 || state.label !== undefined)) {
    return 'Only an unnamed task with active skills needs a previous label.'
  }
  if (choice.task === previous || state.paused?.some(item => item.label === choice.task || item.label === previous)) {
    return 'Task labels must be distinct. Resume an existing task or use a new label.'
  }
  return undefined
}

function selectTask(state: TaskState, choice: Selection, nextStart: number): TaskState {
  if (rejectSelection(state, choice) !== undefined) return state
  if (choice.action === 'resume' && taskLabelOf(state) === choice.task) return state
  const paused = state.paused?.filter(item => item.label !== choice.task) ?? []
  if (state.active.length > 0) {
    paused.push({ start: state.start, active: state.active, label: choice.action === 'new' && choice.previous !== undefined
      ? choice.previous : taskLabelOf(state) })
  }
  const target = state.paused?.find(item => item.label === choice.task)
  return { ...(target ?? { start: nextStart, active: [], label: choice.task }), paused }
}

function describeTasks(state: TaskState): string {
  return JSON.stringify({
    current: { task: taskLabelOf(state), skills: state.active.map(item => item.name) },
    paused: state.paused?.map(item => ({ task: item.label, skills: item.active.map(skill => skill.name) })) ?? [],
  })
}

function advance(state: TaskState, event: SessionEvent, limit: number, admits: (name: string) => boolean): TaskState {
  if (event.seq < state.start || event.surfaceOp !== undefined && event.surfaceOp !== 'append') return state
  if (event.type === 'user/message') {
    const source = event.data.source
    if (source.kind === 'skill-invocation' && admits(source.name)
      && typeof source.taskVersion === 'string' && version.safeParse(source.taskVersion).success) {
      return activate(state, {
        name: source.name, ...source.taskProvider !== undefined ? { provider: source.taskProvider } : {},
        version: source.taskVersion, seq: event.seq, explicit: true, shownHash: shownHash(event.data.content),
      }, limit)
    }
  }
  if (event.type !== 'tool/result' || event.data.message.isError || event.data.meta === undefined) return state
  const envelope = event.data.meta
  if (envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) return state
  const meta = envelope[TOOL_BODY_META_KEY]
  if (meta === undefined || meta === null || typeof meta !== 'object' || Array.isArray(meta)) return state
  if (meta.kind === 'task-skill-selected') {
    const choice = selected.safeParse(meta)
    return choice.success ? selectTask(state, choice.data, event.seq + 1) : state
  }
  if (meta.kind === 'task-skill-loaded') {
    const parsed = loaded.safeParse(meta)
    if (parsed.success && admits(parsed.data.name)) {
      return activate(state, {
        name: parsed.data.name, ...parsed.data.provider !== undefined ? { provider: parsed.data.provider } : {},
        version: parsed.data.version, seq: event.seq, explicit: false,
        shownHash: shownHash(event.data.message.content),
      }, limit)
    }
  } else if (meta.kind === 'task-skill-ended') {
    const parsed = released.safeParse(meta)
    if (parsed.success && state.active.some(item => item.seq === parsed.data.activation && item.name === parsed.data.name)) {
      const active = state.active.filter(item => item.seq !== parsed.data.activation)
      return active.length ? { ...state, active } : { start: event.seq + 1, active, ...state.paused ? { paused: state.paused } : {} }
    }
  }
  return state
}

function reloadNotice(name: string): string {
  return `The current task skill "${name}" exceeds the recovery budget. Read the required instructions again before relying on them.`
}

function unavailableNotice(name: string): string {
  return `The previously loaded version of "${name}" is unavailable. Select an available skill for the current task before relying on it.`
}

/** Opaque resource descriptions can pin a release and its attachments. Local directories may move. */
function recoverBody(phase: ActiveSkill, skill: SkillDefinition): { body: string; complete: boolean } | undefined {
  if (phase.provider !== undefined && phase.provider !== skill.provider || taskSkillVersion(skill) !== phase.version) return undefined
  const body = renderSkillContent(skill)
  const complete = phase.shownHash === createHash('sha256').update(body).digest('hex')
  if (!complete && skill.resourceBase?.kind === 'opaque') return undefined
  return { body, complete }
}

/**
 * Register session-scoped task-skill selection, explicit completion, bounded prompt recovery, hand-over to a
 * continuation Session and tool requirements.
 * @param ctx - The preset owning the skill loader and the corresponding runtime context.
 * @param names - Skills that become task skills on successful activation; `*` admits every skill.
 * @param maxChars - Maximum length of each recovered skill's context contribution.
 * @param loader - The exact visible skill loader that owns these activations.
 * @param invokedSkillNames - Recognize direct user selections before a provider resolves a pending handoff.
 * @param limit - Task skills kept in effect at once; one more activation releases the oldest.
 * @param requirements - Tool calls refused until their task skills are in effect; every matching rule applies, and the
 * next admitted step loads the missing skills. Every rule names a task skill, and no tool requires more than `limit`.
 * @returns A check for explicit loads that would replace a selected provider or opaque edition.
 */
export async function installTaskSkillRecovery(
  ctx: Context, names: ReadonlySet<string>, maxChars: number, loader: ToolDefinition,
  invokedSkillNames: (messages: readonly UserMessage[]) => string[],
  limit = 1, requirements: readonly ToolSkillRule[] = [],
): Promise<(agent: Agent, skill: SkillDefinition) => boolean> {
  const admits = (name: string): boolean => names.has(ANY_TASK_SKILL) || names.has(name)
  for (const name of names) {
    if (name !== ANY_TASK_SKILL && reloadNotice(name).length > maxChars) throw new RangeError('taskSkillMaxChars must fit the reload notice for each task skill')
  }
  // Registrations with the same key share a fold, including its activation limit and eligible names.
  const policy = names.has(ANY_TASK_SKILL) ? ANY_TASK_SKILL : createHash('sha256').update(JSON.stringify([...names].sort())).digest('hex')
  const phases = await ctx.sessionProjections.register({
    key: `taskSkillPhase:${limit}:${policy}`, stateVersion: 4, stateSchema,
    init: (_header, inherited) => ({ start: inherited, active: [] }),
    apply: (state, event) => advance(state, event, limit, admits),
  })
  const inEffect = (agent: Agent): ActiveSkill[] => phases.stateOf(agent.session).active

  // The async lookup checks the current provider and permissions. Admission rechecks the
  // final surface synchronously, including compaction performed by request routing or retry.
  const prepared = new WeakMap<Agent, { signal: AbortSignal; skills: PreparedSkill[] }>()
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    prepared.delete(agent)
    if (decision.kind === 'reject' || ctx.tools.get('skill', agent) !== loader) return decision
    const incoming = new Set(decision.messages.flatMap(({ source }) =>
      source.kind === 'skill-invocation' && source.taskVersion !== undefined ? [source.name] : []))
    const remaining = limit - incoming.size
    if (remaining <= 0) return decision
    const active = inEffect(agent).filter(item => !incoming.has(item.name)).slice(-remaining)
    if (active.length === 0) return decision
    const cwd = await ctx.workingDirectory.ensure(agent, signal)
    const skills: PreparedSkill[] = []
    for (const phase of active) {
      const skill = await ctx.skills.get(phase.name, { cwd, scope: agent, signal })
      signal.throwIfAborted()
      const restored = skill && (phase.explicit ? isUserInvocable(skill) : isModelInvocable(skill))
        ? recoverBody(phase, skill) : undefined
      let text = restored ? `For the current task, resume these previously loaded instructions. The latest user request determines the scope.\n${restored.body}`
        : unavailableNotice(phase.name)
      if (text.length > maxChars) text = reloadNotice(phase.name)
      skills.push({
        seq: phase.seq, text, complete: restored?.complete === true,
        ...restored && skill ? { verified: { provider: skill.provider, ...skill.metadata ? { metadata: skill.metadata } : {} } } : {},
      })
    }
    prepared.set(agent, { signal, skills })
    return decision
  }, { prepend: true })
  const recovery = (agent: Agent, signal: AbortSignal | undefined) => {
    const ready = prepared.get(agent)
    if (!ready || ready.signal !== signal) return { active: [], verified: [], text: '' }
    const current = new Map(inEffect(agent).map(item => [item.seq, item.name]))
    const active: { name: string; seq: number }[] = []
    const verified: VerifiedMethod[] = []
    const fragments: string[] = []
    for (const item of ready.skills) {
      if (item.seq === null) { fragments.push(item.text); continue }
      const name = current.get(item.seq)
      if (name === undefined) continue
      if (item.verified) verified.push(item.verified)
      if (item.complete && agent.session.surface.nodes.includes(SessionSeq(item.seq))) active.push({ name, seq: item.seq })
      else fragments.push(item.text)
    }
    return { active, verified, text: fragments.join('\n\n') }
  }
  ctx.systemPrompt.context({
    name: 'task-skill', order: ctx.systemPrompt.getContextOrder('TASK_SKILL'), interpolate: false, required: true,
    text: ({ agent, signal }) => agent && ctx.tools.get('skill', agent) === loader ? recovery(agent, signal).text : '',
  })
  // Task skills moving to a continuation Session wait for that agent's next admitted step.
  const carried = new WeakMap<Agent, { skills: ActiveSkill[]; from: { id: SessionId; start: number }; selecting: boolean }>()
  // A tool requirement cannot choose a replacement for a failed transfer on the user's behalf.
  const untransferred = new WeakMap<Agent, Set<string>>()
  ctx.on('task-skill/carry', ({ from, to }) => {
    if (ctx.tools.get('skill', from) !== loader || ctx.tools.get('skill', to) !== loader) return
    const { active, start } = phases.stateOf(from.session)
    if (active.length > 0) carried.set(to, { skills: active, from: { id: from.id, start }, selecting: false })
    else carried.delete(to)
  })
  // The Host supplies the already authorized prefix. Looking up the live parent here would
  // accidentally include work completed after an earlier fork point, and exclude cold parents.
  ctx.on('session/fork-created', ({ from, inherited, agent: to, seed }) => {
    if (ctx.tools.get('skill', to) !== loader || !to.session.header.isSeeded
      || to.session.header.origin === 'subagent' || from === to.id) return
    const cut = to.session.inheritedEventCount
    if (cut <= inherited || cut > seed.length) return
    let phase: TaskState = { start: inherited, active: [] }
    for (const event of seed) {
      if (event.seq >= cut) break
      phase = advance(phase, event, limit, admits)
    }
    if (phase.active.length > 0) carried.set(to, { skills: phase.active, from: { id: from, start: phase.start }, selecting: false })
  })
  ctx.on('skills/task-boundary', ({ scope, id, provider }) => {
    const agent = ctx.agents.get(SessionId(id))
    if (!agent || agent !== scope || ctx.tools.get('skill', agent) !== loader) return undefined
    const { start, active } = phases.stateOf(agent.session)
    const pending = carried.get(agent)
    const boundary = { start, active: active.length > 0, ...provider === undefined ? {} : {
      selection: { names: active.filter(item => item.provider === provider).map(item => item.name), limit },
    } }
    if (!pending || pending.selecting) return boundary
    const providers = [...new Set(pending.skills.flatMap(item => item.provider === undefined ? [] : [item.provider]))]
    return { ...boundary, from: { ...pending.from, ...providers.length ? { providers } : {} } }
  })
  // Skills a refused tool call is waiting for; the agent's next admitted step loads them.
  const requested = new WeakMap<Agent, Set<string>>()
  // Requested skills that the last attempt could not add; the next refusal leaves loading them to the model.
  const unavailable = new WeakMap<Agent, ReadonlySet<string>>()
  ctx.on('agent/pre-step', async ({ agent, signal, messages: input }, next) => {
    const transfer = carried.get(agent)
    let decision: PreStepDecision
    // Discovery and explicit invocations run inside next(). They must see the destination task for a fresh selection.
    if (transfer && invokedSkillNames(input).some(name => transfer.skills.some(skill => skill.name === name))) {
      transfer.selecting = true
      try { decision = await next() } finally { transfer.selecting = false }
    } else decision = await next()
    const waiting = transfer?.skills ?? []
    const wanted = requested.get(agent) ?? new Set<string>()
    if (decision.kind === 'reject' || ctx.tools.get('skill', agent) !== loader) return decision
    // What could not be added is known only from the attempt of the step just before a refusal.
    unavailable.delete(agent)
    const missing = untransferred.get(agent)
    if (missing) {
      for (const skill of inEffect(agent)) missing.delete(skill.name)
      for (const { source } of decision.messages) if (source.kind === 'skill-invocation') missing.delete(source.name)
      if (missing.size === 0) untransferred.delete(agent)
    }
    if (waiting.length + wanted.size === 0) return decision
    const cwd = await ctx.workingDirectory.ensure(agent, signal)
    const injections: UserMessage[] = []
    const loadable = async (name: string, phase?: ActiveSkill): Promise<boolean> => {
      const skill = await ctx.skills.get(name, { cwd, scope: agent, signal })
      signal.throwIfAborted()
      // The injection is logged as a direct invocation, which recovery restores only for a user-invocable skill.
      if (skill === undefined || !isUserInvocable(skill) || (!phase?.explicit && !isModelInvocable(skill))) return false
      const text = phase ? recoverBody(phase, skill)?.body : renderSkillContent(skill)
      if (text === undefined) return false
      const source: SkillInvocationSource = { kind: 'skill-invocation', name, form: 'instructions', taskProvider: skill.provider, taskVersion: phase?.version ?? taskSkillVersion(skill) }
      injections.push(createUserMessage({ content: [{ type: 'text', text }], source }))
      return true
    }
    const selected = new Set(decision.messages.flatMap(({ source }) => source.kind === 'skill-invocation' ? [source.name] : []))
    const failed = new Set<string>()
    for (const phase of waiting) {
      if (selected.has(phase.name)) continue
      selected.add(phase.name)
      if (await loadable(phase.name, phase)) continue
      // A failed transfer has no activation in the destination Session. Only this step receives the notice.
      if (requirements.some(rule => rule.skill === phase.name)) failed.add(phase.name)
      const ready = prepared.get(agent) ?? { signal, skills: [] }
      ready.skills.push({ seq: null, text: unavailableNotice(phase.name) })
      prepared.set(agent, ready)
    }
    const gone = new Set<string>()
    // The Host adds a required skill only where the model may load it too.
    for (const name of wanted) {
      if (!selected.has(name) && !await loadable(name, inEffect(agent).find(item => item.name === name))) gone.add(name)
    }
    // A step that was refused or aborted keeps the skills waiting; an admitted one takes them once.
    if (transfer && carried.get(agent) === transfer) carried.delete(agent)
    if (failed.size > 0) untransferred.set(agent, failed)
    requested.delete(agent)
    if (gone.size > 0) unavailable.set(agent, gone)
    if (injections.length === 0) return decision
    // Resolve explicit invocations first and leave them last so they retain priority at the activation limit.
    const messages = [...decision.messages]
    const first = messages.findIndex(message => message.source.kind === 'skill-invocation')
    messages.splice(first < 0 ? messages.length : first, 0, ...injections)
    return { ...decision, messages }
  }, { prepend: true })
  if (requirements.length > 0) {
    const listed = (skills: readonly string[]): string => {
      const quoted = skills.map(name => `"${name}"`)
      return quoted.length === 1 ? `the ${quoted[0]} skill` : `the ${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)} skills`
    }
    ctx.effect(() => ctx.tools.guard((exec) => {
      const agent = exec.agent
      if (!agent || ctx.tools.get('skill', agent) !== loader) return undefined
      const required = [...new Set(requirements.filter(rule => matchesCall(rule, exec.name, exec.arguments)).map(rule => rule.skill))]
      if (!required.length) return undefined
      const selected = inEffect(agent)
      const active = selected.map(item => item.name)
      const missing = required.find((name) => {
        const phase = selected.find(item => item.name === name)
        if (!phase) return untransferred.get(agent)?.has(name)
        return prepared.get(agent)?.skills.some(item => item.seq === phase.seq && !item.verified)
      })
      if (missing) return {
        reason: `${exec.name} has not run. ${unavailableNotice(missing)}`,
        info: { name: 'TaskSkillUnavailable', code: 'TASK_SKILL_UNAVAILABLE' },
      }
      if (required.every(name => active.includes(name))) return undefined
      const load = skillsToLoad(required, active, limit)
      const wanted = requested.get(agent) ?? new Set<string>()
      for (const name of load) wanted.add(name)
      requested.set(agent, wanted)
      const gone = load.filter(name => unavailable.get(agent)?.has(name) === true)
      if (gone.length > 0) {
        const them = gone.length === 1 ? 'it' : 'them'
        return {
          reason: `${exec.name} has not run: its working method is in ${listed(gone)}, which could not be added to this conversation. Load ${them} with the skill tool (${gone.map(name => `name "${name}"`).join(' and ')}) if the skill catalog lists ${them}, then repeat this same call with the same arguments; otherwise tell the user that ${exec.name} cannot run.`,
          info: { name: 'TaskSkillUnavailable', code: 'TASK_SKILL_UNAVAILABLE' },
        }
      }
      return {
        reason: `${exec.name} has not run: its working method is in ${listed(load)}, now added to this conversation. Read ${load.length === 1 ? 'it' : 'them'}, then repeat this same call with the same arguments. The skill text arrives with your next step, so calls sent together with this one are refused the same way; send them again after reading.`,
        info: { name: 'TaskSkillRequired', code: 'TASK_SKILL_REQUIRED' },
      }
    }), 'tool-skill: tool calls that require task skills')
  }
  // A source selection takes effect only after the native executor commits its successful result.
  const sources = taskSources(ctx, (session) => {
    const { start, active, label, paused } = phases.stateOf(session)
    return [{ start, active, ...label === undefined ? {} : { label } }, ...(paused ?? [])]
  })
  const chosen = new WeakMap<Agent, { call: string; from: { id: SessionId; start: number }; skills: ActiveSkill[] }>()
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'tool/result' || event.surfaceOp !== 'append') return
    const agent = ctx.agents.get(session.id)
    if (!agent || agent.session !== session) return
    const pick = chosen.get(agent)
    if (!pick || pick.call !== event.data.message.toolCallId) return
    chosen.delete(agent)
    if (!event.data.message.isError) carried.set(agent, { from: pick.from, skills: pick.skills, selecting: false })
  })
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || ctx.tools.get('skill', agent) !== loader) return decision
    const { active, text, verified } = recovery(agent, signal)
    await ctx.serial(agentCarrier(agent), 'skills/task-history', {
      scope: agent, id: agent.id, active, recovery: text, messages: decision.messages,
      start: phases.stateOf(agent.session).start, verified,
    })
    return decision
  }, { prepend: true })
  ctx.tools.register(defineTool({
    name: 'select_skill_task',
    description: 'Keep separate projects in this conversation on their own skill versions. Before loading a skill for an independent project, use new. Use resume to return to a paused project, or list to find its label. Keep the current task for ordinary follow-ups. Only when asked to continue work from another conversation, use sources and then continue with the selected reference. Ask the user to identify the project if ambiguous.',
    parameters: {
      action: { type: 'string', enum: ['list', 'new', 'resume', 'sources', 'continue'], required: true, description: 'Use list, new or resume here. Use sources or continue for a previous conversation.' },
      task: { type: 'string', description: 'A new label, exact label to resume or the reference from the last sources page. Omit for list and sources.' },
      cursor: { type: 'string', description: 'Use nextCursor only to request the next sources page.' },
      previous: { type: 'string', description: 'Optional label for an unnamed current task when starting a new one.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text }],
      preserveBodyMeta: true,
      presentationMeta: args => args.action === 'new' || args.action === 'resume' ? { kind: 'task-skill-selected', ...args } : undefined,
    },
    async execute(args, { agent, signal, callId }) {
      if (!agent || ctx.tools.get('skill', agent) !== loader) throw new ToolContextUnavailableError('Task selection needs this conversation’s skill loader.')
      const current = phases.stateOf(agent.session)
      if (args.action === 'sources') {
        if (args.task !== undefined || args.previous !== undefined) throw new ToolArgsError(['Use only cursor with sources.'])
        return sources.list(agent, args.cursor, signal)
      }
      if (args.cursor !== undefined) throw new ToolArgsError(['Use cursor only with sources.'])
      if (args.action === 'continue') {
        if (args.previous !== undefined || args.task === undefined) throw new ToolArgsError(['Use one task reference from sources.'])
        if (current.active.length || current.start !== 0 || current.label !== undefined || carried.has(agent)) {
          throw new HarnessError('Continue a source task in a new conversation before selecting skills.', 'TASK_TARGET_NOT_EMPTY')
        }
        const { id, task } = await sources.resolve(agent, args.task, signal)
        chosen.set(agent, { call: callId, from: { id, start: task.start }, skills: task.active })
        return 'Source selected. Check the restored instructions or any version notice in the next step before proceeding.'
      }
      if (args.action === 'list' && args.task === undefined && args.previous === undefined) return describeTasks(current)
      const parsed = selected.safeParse(args)
      if (!parsed.success || args.action !== 'new' && args.previous !== undefined) {
        throw new ToolArgsError(['Use list without labels, new with a task and optional previous label, or resume with a task. Use labels of 1–80 characters without angle brackets, control characters or leading @.'])
      }
      const issue = rejectSelection(current, parsed.data)
      if (issue !== undefined) throw new ToolArgsError([issue])
      // The result commits before the next tool runs. Only the committed event supplies the new start offset.
      return describeTasks(selectTask(current, parsed.data, current.start))
    },
    presentCall() { return { card: 'generic', title: 'Select skill task', kind: 'other' } },
  }))
  ctx.tools.register(defineTool({
    name: 'end_task_skill',
    description: limit === 1
      ? 'Release the current task skill when its task is complete, cancelled or replaced. Loading another task skill switches phases automatically.'
      : `Release a task skill when its task is complete or cancelled. Up to ${limit} task skills stay in effect together and are restored after the conversation is condensed; loading one more releases the oldest.`,
    parameters: { name: { type: 'string', required: true, description: 'Name of the task skill being released.' } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        name: { type: 'string', required: true }, activation: { type: 'integer', required: true },
      } },
      render: (_args, result) => [{ type: 'text', text: `Ended task skill "${result.name}".` }],
      preserveBodyMeta: true,
      presentationMeta: (_args, result) => ({ kind: 'task-skill-ended', ...result }),
    },
    execute({ name }, { agent }) {
      const phase = agent && inEffect(agent).find(item => item.name === name)
      if (!phase) throw new HarnessError('The named task skill is not active.', 'TASK_SKILL_NOT_ACTIVE')
      return Promise.resolve({ name, activation: phase.seq })
    },
    presentCall({ name }) { return { card: 'generic', title: `End task skill ${name}`, kind: 'other' } },
  }))
  return (agent, skill) => {
    const phase = inEffect(agent).find(item => item.name === skill.name)
    if (!phase) return true
    if (phase.provider !== undefined && phase.provider !== skill.provider) return false
    return skill.resourceBase?.kind !== 'opaque' || recoverBody(phase, skill) !== undefined
  }
}
