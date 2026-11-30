/** Project recorded generation submissions and their playable outputs into Chat. */
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/client'

type Content = SessionEvent<'tool/result'>['data']['message']['content']
type TaskStatus = 'generating' | 'finishing' | 'failed'
type SubmissionStatus = 'submitting' | TaskStatus | 'checking'

interface ProviderVideo {
  readonly taskId: string
  readonly url: string
}

interface ProviderObservation {
  readonly taskId: string
  readonly status: TaskStatus
}

interface GenerationCall {
  readonly callId: string
  readonly name: string
  readonly args: Record<string, unknown> | undefined
}

interface Receipt {
  readonly requestKey: string
  readonly taskIds: readonly string[]
}

interface GenerationProgress {
  readonly callId: string
  readonly name: string
  readonly status: SubmissionStatus
  readonly taskIds: readonly string[]
  readonly requestKey: string | undefined
}

interface GeneratedVideoCoordinates {
  readonly callId: string
  readonly resultSeq: number
  readonly media?: readonly ProviderVideo[]
  readonly observations?: readonly ProviderObservation[]
  readonly receipt?: Receipt
  readonly hasOutput?: boolean
}

interface ResultCall extends GenerationCall {
  readonly output?: GeneratedVideoCoordinates
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Stable submission position and provider task receipts. */
    'muse-video-generation-progress': GenerationProgress
    /** Coordinates joined against the Host-authorized video inventory. */
    'muse-generated-video': GeneratedVideoCoordinates
  }
}

/** Chat row anchored at the original video submission. */
export type GenerationProgressNode = ChatNode<'muse-video-generation-progress'>

/** Chat row or hidden evidence for one provider result. */
export type GeneratedVideoNode = ChatNode<'muse-generated-video'>

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function readOutput(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return record(value)
  } catch (_error: unknown) {
    return undefined /* Free-form tool output has no structured evidence. */
  }
}

function readArgs(value: unknown) {
  return typeof value === 'string' ? readOutput(value) : record(value)
}

function isSubmission(name: string, args: Record<string, unknown> | undefined): boolean {
  return name === 'video_generate' || name === 'jubian_storyboard'
    && (args?.method === 'submit_video' || args?.method === 'submit_video_batch'
      || args?.method === 'generate' && typeof args.preview_path === 'string' && args.preview_path.length > 0)
}

function isResultCall(name: string, args: Record<string, unknown> | undefined): boolean {
  return name === 'video_generate' || name === 'jubian_video' || name === 'jubian_media' || name === 'job_output'
    || name === 'jubian_storyboard' && args?.method === 'reconcile_video'
}

function taskId(value: unknown): string | undefined {
  const number = typeof value === 'string' && /^[1-9][0-9]*$/u.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? String(number) : undefined
}

function taskStatus(value: unknown): TaskStatus | undefined {
  if (typeof value !== 'string') return undefined
  const status = value.trim().toLowerCase()
  if (['succeeded', 'completed', 'success'].includes(status)) return 'finishing'
  if (['failed', 'failure', 'error', 'cancelled', 'canceled', 'rejected'].includes(status)) return 'failed'
  if (['queued', 'pending', 'running', 'processing', 'submitted'].includes(status)) return 'generating'
  return undefined
}

function outputs(content: Content, job = false): Record<string, unknown>[] {
  return content.flatMap((block) => {
    if (block.type !== 'text') return []
    const output = readOutput(job ? block.text.split(/\r?\n\[status:/u, 1)[0] ?? '' : block.text)
    return output === undefined ? [] : [output]
  })
}

function receiptTaskIds(output: Record<string, unknown>): readonly string[] {
  const rows: unknown[] = Array.isArray(output.results) ? output.results : [output]
  return [...new Set(rows.flatMap((row) => {
    const id = taskId(record(row)?.task_id)
    return id === undefined ? [] : [id]
  }))]
}

function submissionStatus(call: GenerationProgress, content: Content, isError: boolean, meta: unknown): GenerationProgress {
  if (call.name === 'video_generate') {
    return { ...call, status: !isError && typeof record(meta)?.fileName === 'string' ? 'finishing' : 'failed' }
  }
  const output = outputs(content)[0]
  if (isError || output === undefined) return { ...call, status: 'checking' }
  const taskIds = receiptTaskIds(output)
  const failed = output.status === 'subject_identity_lost' || taskStatus(output.task_status ?? output.status) === 'failed'
  const status = failed ? 'failed' : taskIds.length > 0 ? 'generating' : 'checking'
  return { ...call, status, taskIds }
}

function providerRows(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value) ? value.flatMap((item) => {
    const row = record(item)
    return row === undefined ? [] : [row]
  }) : []
}

function providerEvidence(output: Record<string, unknown>, args: ResultCall['args']) {
  const media: ProviderVideo[] = []
  const observations: ProviderObservation[] = []
  const requested = taskId(args?.task_id)
  const subtasks = record(output.subtasks)
  const sources = record(output.sources)
  const table = subtasks === undefined ? sources?.sources : subtasks.rows
  const rows = providerRows(table)
  let matching = 0
  let failures = 0
  let hasOutput = false
  for (const row of rows) {
    const id = taskId(subtasks === undefined ? row.task_id : row.parent_task_id)
    const status = taskStatus(row.status)
    if (status === 'finishing' && typeof row.video_url === 'string') {
      hasOutput = true
      if (id !== undefined && (subtasks === undefined || id === requested)) media.push({ taskId: id, url: row.video_url })
    }
    if (subtasks === undefined || requested === undefined || id !== requested) continue
    matching++
    if (status === 'failed') failures++
  }
  if (requested !== undefined && matching > 0 && failures === matching && subtasks?.complete === true) {
    observations.push({ taskId: requested, status: 'failed' })
  }
  const task = record(output.task)
  const status = taskStatus(task?.status)
  if (requested !== undefined && taskId(task?.task_id) === requested && status !== undefined) {
    observations.push({ taskId: requested, status })
  }
  return { media, observations, hasOutput }
}

function resultEvidence(call: ResultCall, resultSeq: number, content: Content, isError: boolean, meta: unknown): ResultCall {
  if (isError) return call
  let hasOutput = call.name === 'video_generate' && typeof record(meta)?.fileName === 'string'
  const media: ProviderVideo[] = []
  const observations: ProviderObservation[] = []
  let receipt: Receipt | undefined
  for (const output of outputs(content, call.name === 'job_output')) {
    if (call.name === 'jubian_media') {
      hasOutput ||= typeof output.path === 'string' && /\.(?:mp4|mov|m4v|webm)$/iu.test(output.path)
    } else if (call.name === 'jubian_video') {
      const evidence = providerEvidence(output, call.args)
      hasOutput ||= evidence.hasOutput
      media.push(...evidence.media)
      observations.push(...evidence.observations)
    } else if (call.name === 'jubian_storyboard' && typeof call.args?.idempotency_key === 'string') {
      receipt = { requestKey: call.args.idempotency_key, taskIds: receiptTaskIds(output) }
    } else if (call.name === 'job_output' && output.stage === 'generate' && taskStatus(output.status) === 'finishing') {
      const id = taskId(output.task_id)
      if (id !== undefined) observations.push({ taskId: id, status: 'finishing' })
    }
  }
  if (!hasOutput && observations.length === 0 && !receipt?.taskIds.length) return call
  return { ...call, output: { callId: call.callId, resultSeq, hasOutput, media, observations,
    ...(receipt === undefined ? {} : { receipt }) } }
}

/** Keep the same visible Chat node from dispatch through the provider's submission receipt. */
export const generationProgressDefinition: ConversationNodeDefinitionInput<GenerationProgress> = {
  kind: 'muse-video-generation-progress',
  target: 'chat',
  match: {
    'tool/call': event => event.type === 'tool/call' && isSubmission(event.data.name, readArgs(event.data.arguments))
      ? { id: event.data.callId, role: 'start' } : null,
    'tool/result': event => event.type === 'tool/result' ? { id: event.data.message.toolCallId, role: 'update' } : null,
    'tool/ptc-dispatch': event => event.type === 'tool/ptc-dispatch' && isSubmission(event.data.name, readArgs(event.data.arguments))
      ? { id: event.data.subCallId, role: 'start' } : null,
  },
  start: (_context, { event }) => {
    if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch') throw new Error('Expected video submission')
    const args = readArgs(event.data.arguments)
    const call: GenerationProgress = {
      callId: event.type === 'tool/call' ? event.data.callId : event.data.subCallId, name: event.data.name,
      status: 'submitting', taskIds: [], requestKey: typeof args?.idempotency_key === 'string' ? args.idempotency_key : undefined,
    }
    return event.type === 'tool/call' ? call : submissionStatus(call, event.data.content, event.data.isError, event.data.meta)
  },
  update: ({ state }, { event }) => event.type === 'tool/result'
    ? submissionStatus(state, event.data.message.content, event.data.message.isError === true, event.data.meta) : state,
  buildViewNode: ({ key, id, start, state }) => start === undefined || state === undefined ? null : ({
    key, id, target: 'chat', kind: 'muse-video-generation-progress', anchorSeq: start.event.seq, groupTree: 'turn',
    location: start.location, visibility: 'visible', data: state,
  } satisfies GenerationProgressNode),
}

/** Keep playable results available at their tool events and publish provider status for an earlier submission. */
export const generatedVideoDefinition: ConversationNodeDefinitionInput<ResultCall> = {
  kind: 'muse-generated-video',
  target: 'chat',
  match: {
    'tool/call': event => event.type === 'tool/call' && isResultCall(event.data.name, readArgs(event.data.arguments))
      ? { id: event.data.callId, role: 'start' } : null,
    'tool/result': event => event.type === 'tool/result' && event.data.message.isError !== true
      ? { id: event.data.message.toolCallId, role: 'update' } : null,
    'tool/ptc-dispatch': event => event.type === 'tool/ptc-dispatch' && !event.data.isError
      && isResultCall(event.data.name, readArgs(event.data.arguments)) ? { id: event.data.subCallId, role: 'start' } : null,
  },
  start: (_context, { event }) => {
    if (event.type === 'tool/call') return { callId: event.data.callId, name: event.data.name, args: readArgs(event.data.arguments) }
    if (event.type === 'tool/ptc-dispatch') return resultEvidence(
      { callId: event.data.subCallId, name: event.data.name, args: readArgs(event.data.arguments) },
      event.seq, event.data.content, event.data.isError, event.data.meta,
    )
    throw new Error('Expected video result call')
  },
  update: ({ state }, { event }) => event.type === 'tool/result'
    ? resultEvidence(state, event.seq, event.data.message.content, event.data.message.isError === true, event.data.meta) : state,
  publication: ({ event }) => event.type === 'tool/call' ? 'none' : 'immediate',
  buildViewNode: ({ key, id, start, matches, state }) => start === undefined || state?.output === undefined ? null : ({
    key, id, target: 'chat', kind: 'muse-generated-video', anchorSeq: state.output.resultSeq, groupTree: 'turn',
    location: matches.at(-1)?.location ?? start.location, visibility: state.output.hasOutput ? 'visible' : 'hidden', data: state.output,
  } satisfies GeneratedVideoNode),
}
