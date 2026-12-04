/** Recognize an explicit pre-dispatch video refusal in an assigned worker's durable history. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { z } from 'zod'

/** Stable issue kept on a coordinator receipt when the original scope needs human confirmation. */
export const videoAuthorizationWaitIssue = '剧变视频提交在发送前被拒：当前会话的制作授权未覆盖本次提交。'

const refused = 'Error: Jubian tool call is missing an argument it cannot run without: 当前会话没有覆盖这个视频任务的制作指令，保留已有预览。'
const callSchema = z.object({ method: z.string(), script_id: z.number().int().positive().optional(),
  preview_path: z.string().min(1).optional(), idempotency_key: z.string().min(1).optional() })
const preparedSchema = z.object({ version: z.literal(1), operation: z.literal('prepare_storyboard_native_video'), status: z.literal('prepared'),
  scriptId: z.number().int().positive(), storyboardId: z.number().int().positive(), idempotencyKey: z.string().regex(/^[a-f0-9]{64}$/u),
  preview_path: z.string().min(1) })
const waitSchema = z.object({ kind: z.literal('goal/wait'), version: z.literal(1),
  wait: z.object({ reason: z.literal('input'), sequence: z.number(), message: z.string().min(1) }).strict() })

function json(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    return undefined
  }
}

/** Find a current human-input wait backed by the latest actual video-spend refusal, not a worker's prose.
 * @param events - Observed durable worker history, including native tool and goal state events.
 * @param inputSeq - Original task input after which successful preview receipts count as progress.
 * @param settledAfter - Current attempt boundary after which a rejection and the input-only wait must both occur.
 * @returns The verified wait sequence and its prepared board count, or undefined.
 */
export function videoAuthorizationWait(
  events: readonly SessionEvent[], inputSeq: number, settledAfter: number,
): { prepared: number; sequence: number } | undefined {
  // The goal plugin is optional. Read its persisted wait shape without loading its runtime in the coordinator.
  const latestGoalEvent = events.findLast(event => event.seq > settledAfter && ['goal/wait', 'goal/change'].includes(String(event.type)))
  if (latestGoalEvent === undefined) return
  const wait = waitSchema.safeParse(latestGoalEvent.data)
  if (!wait.success || wait.data.wait.sequence !== latestGoalEvent.seq) return

  const calls = new Map<string, z.infer<typeof callSchema>>()
  const previews = new Map<string, z.infer<typeof preparedSchema>>()
  let blocked: { seq: number; project: number | undefined; key: string | undefined } | undefined
  for (const event of events) {
    if (event.seq <= inputSeq) continue
    if (event.type === 'tool/call' && event.data.name === 'jubian_storyboard') {
      const call = callSchema.safeParse(json(event.data.arguments))
      if (call.success) calls.set(event.data.callId, call.data)
    }
    if (event.type !== 'tool/result') continue
    const { message } = event.data
    if (message.source.kind !== 'tool' || message.source.callId !== message.toolCallId) continue
    const call = calls.get(message.toolCallId)
    if (call === undefined) continue
    const texts = message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
    if (call.method === 'prepare_video' && !message.isError) {
      for (const text of texts) {
        const preview = preparedSchema.safeParse(json(text))
        if (preview.success) previews.set(preview.data.idempotencyKey, preview.data)
      }
    }
    const paid = ['submit_video', 'submit_video_batch'].includes(call.method)
      || (call.method === 'generate' && call.preview_path !== undefined && call.idempotency_key !== undefined)
    if (event.seq > settledAfter && paid) {
      blocked = message.isError && texts.some(text => text.startsWith(refused))
        ? { seq: event.seq, project: call.script_id, key: call.idempotency_key } : undefined
    }
  }
  if (blocked === undefined || blocked.seq >= latestGoalEvent.seq) return
  const project = blocked.project ?? (blocked.key === undefined ? undefined : previews.get(blocked.key)?.scriptId)
  if (project === undefined) return { prepared: 0, sequence: latestGoalEvent.seq }
  const prepared = new Set([...previews.values()].filter(preview => preview.scriptId === project).map(preview => preview.storyboardId)).size
  return { prepared, sequence: latestGoalEvent.seq }
}
