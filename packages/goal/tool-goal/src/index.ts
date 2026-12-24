/**
 * Model-facing `get_goal`, `create_goal`, and `update_goal` tools over the
 * persisted same-session goal domain.
 * @module @deepseek-ai/dsh-tool-goal
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import z from '@deepseek-ai/schemastery'
import { GoalId } from '@deepseek-ai/dsh-goal'
import type { GoalRef, GoalView } from '@deepseek-ai/dsh-goal'
import { JobId } from '@deepseek-ai/dsh-jobs/brand'
import type { JobView } from '@deepseek-ai/dsh-jobs'
import { boundContextSummary, createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'tool-goal': { kind: 'tool-goal' } & ContextFormed
  }
}

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { GenericCallView } from '@deepseek-ai/dsh-tools'
import {
  completionAuthority,
  goalToolExecution,
  requireDirectHuman,
} from './authority.ts'
import { renderWrapupContext } from './wrapup.ts'

export const name = 'tool-goal'
export const inject = ['agents', 'goals', 'tools', 'systemPrompt']

/** Model policy and hard lower bounds for goal-state updates. */
export interface Config {
  /** Minimum admitted goal rounds before the model may self-report `blocked`. */
  blockedAfterConsecutiveRounds?: number
}

/** Schemastery config for the goal-tool policy. */
export const Config: z<Config> = z.object({
  blockedAfterConsecutiveRounds: z.number().step(1).min(1).default(3),
})

/** Fully materialized tool policy. */
interface ResolvedConfig {
  readonly blockedAfterConsecutiveRounds: number
}

type UpdateAction = 'edit' | 'pause' | 'resume' | 'complete' | 'blocked' | 'wait'

declare module '@deepseek-ai/cordis' {
  interface Context {
    goalReadObservationSource: (agent: Agent, events: readonly SessionEvent[]) => string | undefined
    goalReadProgressNote: (
      agent: Agent, ownerInput: string, after: readonly SessionEvent[], signal: AbortSignal,
    ) => Promise<string | undefined>
    goalLocalReadHandoff: (
      agent: Agent, ownerInput: string, after: readonly SessionEvent[], signal: AbortSignal, recovery?: 'goal-resume',
    ) => Promise<{ text: string; actionable: boolean } | undefined>
  }
}

const UPDATE_ACTIONS: UpdateAction[] = ['edit', 'pause', 'resume', 'complete', 'blocked', 'wait']

const CREATE_DESCRIPTION =
  'Create a persisted goal that keeps this session working across automatic continuation rounds. '
  + 'Use it when the direct human request is a long-running objective, even if the user did not say "goal"; '
  + 'not for single-turn work.'

const GET_DESCRIPTION = 'Read the current session goal, including the id and revision that update_goal requires.'

/** Canonical goal-tool output, matching the existing compact Native JSON. */
type GoalToolValue =
  | { goal: null }
  | {
    goal: {
      id: string
      revision: number
      objective: string
      phase: GoalView['phase']
      roundsStarted: number
      maxGoalRounds: number
      blockedReason?: { code: string; message: string }
    }
    activation: GoalView['activation']
    next_work?: string
    wait?: { reason: string; message: string; wakeAt?: number; jobId?: string }
  }

const GOAL_VALUE_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        goal: { type: 'null', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        goal: {
          type: 'object',
          additionalProperties: false,
          required: true,
          properties: {
            id: { type: 'string', required: true },
            revision: { type: 'integer', required: true },
            objective: { type: 'string', required: true },
            phase: { type: 'string', required: true, enum: ['active', 'paused', 'blocked', 'complete'] },
            roundsStarted: { type: 'integer', required: true },
            maxGoalRounds: { type: 'integer', required: true },
            blockedReason: {
              type: 'object',
              additionalProperties: false,
              properties: {
                code: { type: 'string', required: true },
                message: { type: 'string', required: true },
              },
            },
          },
        },
        activation: { type: 'string', required: true, enum: ['armed', 'disarmed'] },
        wait: {
          type: 'object',
          additionalProperties: false,
          properties: {
            reason: { type: 'string', required: true },
            message: { type: 'string', required: true },
            wakeAt: { type: 'integer' },
            jobId: { type: 'string' },
          },
        },
      },
    },
  ],
} as const

/** Render policy guidance with its deployment-selected blocked threshold. */
function guidance(blockedAfter: number): string {
  return 'create_goal may infer goal intent from a direct human request in any language. '
    + 'After session resume or fork, an active goal is disarmed: when '
    + 'a human asks to continue or resume in any wording or language, use update_goal action '
    + 'resume to rearm it. Mark complete only when the objective is actually achieved. Mark '
    + `blocked only after the same blocking condition persists for at least ${blockedAfter} `
    + 'consecutive goal rounds, and report that concrete condition in blocked_reason; difficulty, uncertainty, '
    + 'or useful remaining work is not blocked.'
}

/** Validate config even when apply is called directly outside Loader normalization. */
function resolveConfig(config: Config): ResolvedConfig {
  const blockedAfter = config.blockedAfterConsecutiveRounds ?? 3
  if (!Number.isSafeInteger(blockedAfter) || blockedAfter < 1) {
    throw new TypeError('blockedAfterConsecutiveRounds must be a positive safe integer')
  }
  return { blockedAfterConsecutiveRounds: blockedAfter }
}

/** Whether optional text is meaningful rather than a strict-schema empty filler. */
function hasText(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

/** Whether an optional round cap is meaningful rather than a strict-schema zero filler. */
function hasRoundCap(value: number | undefined): value is number {
  return value !== undefined && value !== 0
}

/** Build the exact compare-and-set ref from model arguments. */
function goalRef(goalId: string, revision: number): GoalRef {
  if (goalId.length === 0 || goalId !== goalId.trim()
    || !Number.isSafeInteger(revision) || revision < 1) {
    throw new HarnessError(
      'goal_id must be non-empty and revision must be a positive safe integer',
      'GOAL_TOOL_INVALID_UPDATE',
    )
  }
  return { id: GoalId(goalId), revision }
}

/** Stable compact model result; activation is an observation, not replay state. */
function goalValue(goal: GoalView | undefined): GoalToolValue {
  if (goal === undefined) return { goal: null }
  return {
    goal: {
      id: goal.id,
      revision: goal.revision,
      objective: goal.objective,
      phase: goal.phase,
      roundsStarted: goal.roundsStarted,
      maxGoalRounds: goal.maxGoalRounds,
      ...goal.blockedReason === undefined ? {} : {
        blockedReason: { code: goal.blockedReason.code, message: goal.blockedReason.message },
      },
    },
    activation: goal.activation,
    ...goal.wait === undefined ? {} : {
      wait: {
        reason: goal.wait.reason,
        message: goal.wait.message,
        ...goal.wait.wakeAt === undefined ? {} : { wakeAt: goal.wait.wakeAt },
        ...goal.wait.job === undefined ? {} : { jobId: goal.wait.job.id },
      },
    },
  }
}

/** Reusable canonical output declaration for all three goal controls. */
const GOAL_OUTPUT = {
  schema: GOAL_VALUE_SCHEMA,
  render: (_args: unknown, value: GoalToolValue) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

const [missingGoal, presentGoal] = GOAL_VALUE_SCHEMA.oneOf
const { wait, ...goalProperties } = presentGoal.properties
const GOAL_READ_OUTPUT = {
  ...GOAL_OUTPUT,
  schema: {
    oneOf: [
      missingGoal,
      { ...presentGoal, properties: { ...goalProperties, next_work: { type: 'string' }, wait } },
    ],
  } as const,
}

/** Generic, args-only pending presentation shared by the goal tools. */
function present(title: string, kind: 'read' | 'other', rawInput?: unknown): GenericCallView {
  return { card: 'generic', title, kind, ...rawInput === undefined ? {} : { rawInput } }
}

function resumedReadStart(events: readonly SessionEvent[], resume: number, owner: number, ref: GoalRef,
  retainedOwner: boolean): number | undefined {
  const history = events.slice(owner + 1, resume)
  const stopped = history.findLast(event => event.type === 'goal/change')
  const boundary = (event: SessionEvent) => event.type === 'turn/start' || event.type === 'turn/end'
  const closed = retainedOwner && stopped
    ? history.find(event => event.seq > stopped.seq && boundary(event)) : history.findLast(boundary)
  if (closed?.type !== 'turn/end' || stopped?.type !== 'goal/change' || closed.seq <= stopped.seq
    || (closed.data.reason.kind !== 'completed' && closed.data.reason.kind !== 'blocked')
    || stopped.data.operation !== 'block') return
  const { goal: blockedGoal, roundsStarted } = stopped.data
  if (blockedGoal.id !== ref.id || blockedGoal.revision + 1 !== ref.revision
    || blockedGoal.blockedReason?.code !== 'model-reported') return

  const before = history.slice(0, stopped.seq - owner - 1)
  const roundStart = before.findLast(event => event.type === 'turn/start' || event.type === 'turn/end')
  if (roundStart?.type !== 'turn/start' || roundStart.data.turn !== closed.data.turn
    || !events.slice(roundStart.seq + 1, stopped.seq).some(event => event.type === 'user/message'
      && event.data.source.kind === 'goal' && event.data.source.goalId === ref.id
      && event.data.source.revision === blockedGoal.revision - 1 && event.data.source.round === roundsStarted)) return

  const fence = before.findLast(event => event.type === 'goal/change')
  if (fence?.type === 'goal/change' && ((fence.data.operation !== 'create' && fence.data.operation !== 'resume'
    && fence.data.operation !== 'edit') || fence.data.goal.id !== ref.id)) return
  return (fence?.seq ?? owner) + 1
}

/** Register the three Codex-shaped goal tools and their shared policy section. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  const triedHandoff = new WeakMap<Agent, GoalRef['id']>()
  const triedResumeRead = new WeakMap<Agent, number>()
  ctx.systemPrompt.section({
    name: 'tool:goal',
    order: ctx.systemPrompt.getSectionOrder('TOOL_GOAL'),
    text: guidance(resolved.blockedAfterConsecutiveRounds),
  })

  ctx.tools.register(defineTool({
    name: 'get_goal',
    description: GET_DESCRIPTION,
    parameters: {},
    output: GOAL_READ_OUTPUT,
    async execute(_args, exec) {
      const { agent, events, openTurnStartSeq } = goalToolExecution(ctx, exec)
      const goal = ctx.goals.get(agent)
      const read = ctx.get('goalReadProgressNote')
      if (!read || goal?.phase !== 'active' || goal.activation !== 'armed' || goal.wait !== undefined) return goalValue(goal)
      const activation = events.findLast(event => event.type === 'goal/change'
        && (event.data.operation === 'create' || event.data.operation === 'resume') && event.data.goal.id === goal.id)
      const latestOwner = events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
      const result = goalValue(goal)
      if (!activation || latestOwner?.type !== 'user/message' || 'principal' in latestOwner.data.source) return result
      let source: string | undefined
      try { source = ctx.get('goalReadObservationSource')?.(agent, events) } catch { source = undefined }
      const retained = source && source !== latestOwner.data.id
        ? events.find(event => event.type === 'user/message' && event.data.id === source
          && event.data.source.kind === 'user' && !('principal' in event.data.source)) : undefined
      const owner = retained?.type === 'user/message' && retained.seq < latestOwner.seq
        && !events.slice(retained.seq + 1).some(event => event.type === 'goal/change'
          && (event.data.operation === 'clear' || event.data.goal.id !== goal.id
            || event.data.operation === 'pause' || event.data.operation === 'complete'))
        ? retained : latestOwner
      const after = events.slice(Math.max(activation.seq, owner.seq) + 1)
      const through = agent.session.seq
      let next = await read(agent, owner.data.id, after, exec.signal).catch(() => undefined)
      const recover = ctx.get('goalLocalReadHandoff')
      if (!next && recover && agent.session.header.origin !== 'subagent' && activation.type === 'goal/change'
        && activation.data.operation === 'resume' && activation.data.goal.revision === goal.revision
        && owner.seq < activation.seq && triedResumeRead.get(agent) !== activation.seq
        && !exec.signal.aborted && agent.session.seq === through && ctx.agents.get(agent.id) === agent
        && events.slice(openTurnStartSeq + 1).some(event => event.type === 'user/message' && event.data.source.kind === 'goal'
          && event.data.source.goalId === goal.id && event.data.source.revision === goal.revision
          && event.data.source.round === goal.roundsStarted)) {
        triedResumeRead.set(agent, activation.seq)
        const start = resumedReadStart(events, activation.seq, owner.seq, goal, owner !== latestOwner)
        if (start !== undefined) {
          const receipt = await recover(agent, owner.data.id, events.slice(start), exec.signal, 'goal-resume').catch(() => undefined)
          if (receipt?.actionable && agent.session.seq === through && ctx.agents.get(agent.id) === agent) next = receipt.text
        }
      }
      const latest = ctx.goals.get(agent)
      if (latest?.id !== goal.id || latest.revision !== goal.revision || latest.phase !== 'active'
        || latest.activation !== 'armed' || latest.wait !== undefined) return goalValue(latest)
      return next && !exec.signal.aborted && result.goal ? { ...result, next_work: next } : result
    },
    presentCall: () => present('Read current goal', 'read'),
  }))

  ctx.tools.register(defineTool({
    name: 'create_goal',
    description: CREATE_DESCRIPTION,
    parameters: {
      objective: {
        type: 'string',
        required: true,
        description: 'The concrete completion objective inferred from the direct human request.',
      },
      max_goal_rounds: {
        type: 'number',
        description: 'Optional positive safe-integer limit on automatic continuation rounds.',
      },
    },
    output: GOAL_OUTPUT,
    execute(args, exec) {
      const execution = goalToolExecution(ctx, exec)
      requireDirectHuman(ctx, execution)
      const goal = ctx.goals.create(execution.agent, {
        objective: args.objective,
        ...args.max_goal_rounds === undefined ? {} : { maxGoalRounds: args.max_goal_rounds },
      })
      return Promise.resolve(goalValue(goal))
    },
    presentCall: args => present('Create goal', 'other', args.objective),
  }))

  ctx.tools.register(defineTool({
    name: 'update_goal',
    description: 'Update the current goal.',
    parameters: {
      goal_id: { type: 'string', required: true, description: 'Exact id returned by get_goal.' },
      revision: { type: 'number', required: true, description: 'Exact positive revision returned by get_goal.' },
      action: {
        type: 'string',
        required: true,
        enum: UPDATE_ACTIONS,
        description: 'edit, pause, and resume require a direct top-level human request. complete and blocked are also allowed '
          + 'during an automatic continuation of this goal; blocked is rejected before the configured minimum round count. '
          + 'wait yields the foreground while keeping the goal active; resume on user input, watched job output, or a timer.',
      },
      objective: { type: 'string', description: 'Replacement objective; valid only with action edit.' },
      max_goal_rounds: { type: 'number', description: 'Replacement cap; valid only with action edit.' },
      blocked_reason: {
        type: 'string',
        description: 'Required only with action blocked: the concrete condition that persisted across rounds and blocks progress.',
      },
      wait_reason: { type: 'string', description: 'With action wait: describe what new information or event is needed.' },
      wake_after_seconds: { type: 'number', description: 'With action wait: optional positive whole seconds before continuing.' },
      job_id: { type: 'string', description: 'With action wait: optional owned job to watch for new output or settlement.' },
    },
    output: GOAL_OUTPUT,
    async execute(args, exec) {
      const execution = goalToolExecution(ctx, exec)
      const ref = goalRef(args.goal_id, args.revision)
      if (args.action !== 'wait' && (hasText(args.wait_reason) || hasText(args.job_id)
        || hasRoundCap(args.wake_after_seconds))) {
        throw new HarnessError('wait fields are valid only with action wait', 'GOAL_TOOL_INVALID_UPDATE')
      }
      if (args.action === 'wait') {
        completionAuthority(ctx, execution)
        if (hasText(args.objective) || hasRoundCap(args.max_goal_rounds) || hasText(args.blocked_reason)) {
          throw new HarnessError('wait cannot edit or complete the goal', 'GOAL_TOOL_INVALID_UPDATE')
        }
        const seconds = hasRoundCap(args.wake_after_seconds) ? args.wake_after_seconds : undefined
        if (seconds !== undefined && (!Number.isSafeInteger(seconds) || seconds < 1
          || !Number.isSafeInteger(Date.now() + seconds * 1000))) {
          throw new HarnessError('wake_after_seconds must be a positive safe whole number', 'GOAL_TOOL_INVALID_UPDATE')
        }
        let job: JobView | undefined
        if (hasText(args.job_id)) {
          const jobs = ctx.get('jobs')
          if (jobs === undefined) {
            throw new HarnessError('job waiting requires the jobs service', 'GOAL_TOOL_INVALID_UPDATE')
          }
          job = jobs.get(JobId(args.job_id), execution.agent.id)
        }
        return Promise.resolve(goalValue(ctx.goals.wait(execution.agent, ref, {
          reason: job !== undefined ? 'job' : seconds !== undefined ? 'timer' : 'input',
          message: args.wait_reason?.trim() || 'Waiting for new information before continuing.',
          ...seconds === undefined ? {} : { wakeAt: Date.now() + seconds * 1000 },
          ...job === undefined ? {} : { job: { id: job.id, outputOffset: job.output.total } },
        })))
      }
      if (args.action === 'edit') {
        requireDirectHuman(ctx, execution)
        const goal = ctx.goals.edit(execution.agent, ref, {
          ...hasText(args.objective) ? { objective: args.objective } : {},
          ...hasRoundCap(args.max_goal_rounds) ? { maxGoalRounds: args.max_goal_rounds } : {},
        })
        return Promise.resolve(goalValue(goal))
      }
      if (args.action === 'pause' || args.action === 'resume') {
        requireDirectHuman(ctx, execution)
        const current = ctx.goals.get(execution.agent)
        if (args.action === 'resume' && current?.id === ref.id && current.revision === ref.revision
          && current.phase === 'paused') {
          throw new HarnessError(
            'the model cannot resume a paused goal; the user must resume it',
            'GOAL_TOOL_RESUME_PAUSED',
          )
        }
        const goal = args.action === 'pause'
          ? ctx.goals.pause(execution.agent, ref)
          : ctx.goals.resume(execution.agent, ref)
        return Promise.resolve(goalValue(goal))
      }
      const authority = completionAuthority(ctx, execution)
      if (args.action === 'blocked'
        && (args.blocked_reason === undefined || args.blocked_reason.trim().length === 0)) {
        throw new HarnessError('blocked_reason is required with action blocked', 'GOAL_TOOL_INVALID_UPDATE')
      }
      if (args.action === 'blocked' && authority.kind === 'goal-round'
        && authority.goal.roundsStarted < resolved.blockedAfterConsecutiveRounds) {
        throw new HarnessError(
          `blocked requires at least ${resolved.blockedAfterConsecutiveRounds} consecutive goal rounds; `
          + `current round is ${authority.goal.roundsStarted}`,
          'GOAL_TOOL_BLOCK_THRESHOLD',
        )
      }
      let readOnlyNote: string | undefined
      if (args.action === 'blocked' && authority.kind === 'goal-round') {
        const { agent, events } = execution
        const current = authority.goal
        const read = ctx.get('goalLocalReadHandoff')
        if (read && current.id === ref.id && current.revision === ref.revision && current.phase === 'active'
          && current.activation === 'armed' && current.wait === undefined && current.roundsStarted < current.maxGoalRounds
          && triedHandoff.get(agent) !== current.id) {
          const fence = events.findLast(event => event.type === 'goal/change'
            && (event.data.operation === 'create' || event.data.operation === 'resume' || event.data.operation === 'edit')
            && event.data.goal.id === current.id)
          const owner = events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
          if (fence && owner?.type === 'user/message' && !('principal' in owner.data.source)) {
            const through = agent.session.seq
            triedHandoff.set(agent, current.id)
            const after = events.slice(Math.max(fence.seq, owner.seq) + 1)
            const receipt = await read(agent, owner.data.id, after, exec.signal).catch(() => undefined)
            const latest = ctx.goals.get(agent)
            if (exec.signal.aborted || ctx.agents.get(agent.id) !== agent || agent.session.seq !== through
              || latest?.id !== ref.id || latest.revision !== ref.revision || latest.phase !== 'active'
              || latest.activation !== 'armed' || latest.wait !== undefined) return goalValue(latest)
            if (receipt?.actionable) {
              exec.deferContext(createUserMessage({
                content: [{ type: 'text', text: JSON.stringify({ read_only_handoff: receipt.text }) }],
                source: { kind: 'tool-goal', form: 'notice', summary: boundContextSummary('Read-only work evidence') },
              }))
              return goalValue(latest)
            }
            readOnlyNote = receipt?.text
          }
        }
      }
      const goal = args.action === 'complete'
        ? ctx.goals.complete(execution.agent, ref)
        : ctx.goals.block(execution.agent, ref, {
          code: 'model-reported',
          message: args.blocked_reason as string,
        })
      if (authority.kind === 'goal-round') {
        const content = args.action === 'complete'
          ? renderWrapupContext(goal.objective)
          : renderWrapupContext(goal.objective, args.blocked_reason as string)
        exec.deferContext(createUserMessage({
          content: readOnlyNote ? [...content, { type: 'text', text: JSON.stringify({ read_only_note: readOnlyNote }) }] : content,
          source: {
            kind: 'tool-goal',
            form: 'notice',
            summary: boundContextSummary(`${args.action as string}: ${goal.objective}`),
          },
        }))
      }
      return Promise.resolve(goalValue(goal))
    },
    presentCall: args => present(
      `${args.action === 'blocked' ? 'Mark' : args.action.charAt(0).toUpperCase() + args.action.slice(1)} goal`,
      'other',
      args.action === 'blocked' && hasText(args.blocked_reason)
        ? args.blocked_reason
        : args.action === 'edit' && hasText(args.objective)
          ? args.objective
          : args.action === 'edit' && hasRoundCap(args.max_goal_rounds) ? args.max_goal_rounds : args.goal_id,
    ),
  }))
}
