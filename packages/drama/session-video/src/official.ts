/** Session-local history of explicit official video recoveries. Display text and provider queries carry no file authority. */
import { MEDIA_LIMITS } from '@deepseek-ai/dsh-jubian-api'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import { productionSchema } from './production.ts'
import type { SourceBounds, VideoSourceState } from './sources.ts'
import type { SessionVideoProduction } from './types.ts'

const id = z.int().positive()
const task = z.strictObject({ source: z.literal('official'), scriptId: id, storyboardId: id, taskId: id })
const longDecimal = z.string().regex(/^[1-9][0-9]{0,39}$/u)
const childId = z.union([id, longDecimal])
// Keep the original types until nested dispatch arguments have been compared.
const params = z.union([task, task.extend({ episodeId: id, subTaskId: childId, resultId: childId })])
const recovery = z.strictObject({ method: z.literal('recover_video'), params })
const decimal = z.string().regex(/^[1-9][0-9]{0,15}$/u).refine(value => Number.isSafeInteger(Number(value)))
const callId = z.string().min(1)
const seq = z.int().nonnegative()

/** The native event coordinate or the full nested call identity, including its original arguments. */
export const officialCallSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('native'), callId, turn: seq, step: seq, seq, params }),
  z.object({ kind: z.literal('nested'), subCallId: callId, parentCallId: callId, rootCallId: callId, params }),
])
const taskReceipt = z.strictObject({
  channel: z.literal('jubian-official'), method: z.literal('recover_video'), settlement: z.literal('unverified'),
  scriptId: decimal, storyboardId: decimal, taskId: decimal,
  path: z.string().regex(/^jubian-official\/video-[a-f0-9]{64}\.mp4$/u), media_type: z.literal('video/mp4'),
  bytes: id.max(MEDIA_LIMITS.video), sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/u), reused: z.boolean(),
  fileVerification: z.literal('container_checked'), playback: z.literal('decoded'), audio: z.enum(['decoded', 'unverified']),
})
/** A completed tool body attests either the task alone or all three extra IDs. It never attests ownership or cost. */
export const officialReceiptSchema = z.union([
  taskReceipt, taskReceipt.extend({ episodeId: decimal, subTaskId: longDecimal, resultId: longDecimal }),
])
const body = z.object({ [TOOL_BODY_META_KEY]: z.object({ officialVideo: officialReceiptSchema }) })
const resultMessage = z.object({ toolCallId: callId, isError: z.boolean() })
type Receipt = z.infer<typeof officialReceiptSchema>

/** Reject receipt-only fields such as subTaskId and resultId before the general production reader strips them. */
export const officialProductionSchema = productionSchema.strict()

function matchesTask(receipt: Receipt, value: SessionVideoProduction): boolean {
  return receipt.scriptId === String(value.scriptId) && receipt.storyboardId === String(value.storyboardId)
    && receipt.taskId === String(value.taskId)
}

function matchesRequest(receipt: Receipt, request: z.infer<typeof params>): boolean {
  if (!matchesTask(receipt, request)) return false
  if (!('episodeId' in request)) return !('episodeId' in receipt)
  return 'episodeId' in receipt && receipt.episodeId === String(request.episodeId)
    && receipt.subTaskId === String(request.subTaskId) && receipt.resultId === String(request.resultId)
}

/**
 * Match an explicit binding without converting long official IDs to numbers.
 * @param receipt - Historical official download in this Session.
 * @param value - Production coordinates from the binding, with optional numeric subtaskId.
 * @returns Whether the task matches, any recorded episode agrees and the receipt supports any claimed subtask.
 */
export function matchesOfficialVideo(receipt: Receipt, value: SessionVideoProduction): boolean {
  if (!matchesTask(receipt, value)) return false
  if (!('episodeId' in receipt)) return value.subtaskId === undefined
  return (value.episodeId === undefined || receipt.episodeId === String(value.episodeId))
    && (value.subtaskId === undefined || (Number.isSafeInteger(value.subtaskId) && receipt.subTaskId === String(value.subtaskId)))
}

/**
 * Capture only an original request and its matching successful execution within this Session.
 * @param previous - Private projection before this event, including the inherited prefix length.
 * @param event - Committed native or nested tool record.
 * @param data - Parsed event fields.
 * @param bounds - Shared pending-call and result limits.
 * @returns The settled state and optional receipt, or undefined for events owned by other source readers.
 */
export function foldOfficialVideo(previous: VideoSourceState,
  event: { seq: number; type: string; sourceEventSeqs?: readonly number[] }, data: Record<string, unknown>,
  bounds: SourceBounds): { state: VideoSourceState; file?: { receipt: Receipt; callId: string } } | undefined {
  if (event.seq < (previous.inheritedEventCount ?? 0)) return
  const calls = previous.officialCalls ?? []
  if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') {
    if (data.name !== 'jubian_official') return
    let args = data.arguments
    if (typeof args === 'string') {
      if (Buffer.byteLength(args) > bounds.maxResultBytes) return
      try { args = JSON.parse(args) } catch (_error) { return } // An incomplete request grants no authority.
    }
    const request = recovery.safeParse(args)
    if (!request.success) return
    const start = officialCallSchema.safeParse(event.type === 'tool/call'
      ? { kind: 'native', callId: data.callId, turn: data.turn, step: data.step, seq: event.seq, params: request.data.params }
      : { kind: 'nested', subCallId: data.subCallId, parentCallId: data.parentCallId, rootCallId: data.rootCallId, params: request.data.params })
    if (!start.success) return
    if (previous.calls.length + calls.length >= bounds.maxSources) {
      const issue = 'unsettled official video call limit reached'
      const issues = previous.issues.includes(issue) ? previous.issues : [...previous.issues, issue]
      return { state: { ...previous, complete: false, issues } }
    }
    return { state: { ...previous, officialCalls: [...calls, start.data] } }
  }
  if (!calls.length || (event.type !== 'tool/result' && event.type !== 'tool/ptc-dispatch')) return
  const native = event.type === 'tool/result'
  const message = native ? resultMessage.safeParse(data.message).data : undefined
  const call = calls.find(item => item.kind === 'native'
    ? native && item.callId === message?.toolCallId && item.turn === data.turn && item.step === data.step
    : !native && item.subCallId === data.subCallId)
  if (!call) return
  const state = { ...previous, officialCalls: calls.filter(item => item !== call) }
  if (data.error !== undefined) return { state }
  if (call.kind === 'native') {
    if (message?.isError !== false || event.sourceEventSeqs?.length !== 1 || event.sourceEventSeqs[0] !== call.seq) return { state }
  } else {
    const args = recovery.safeParse(data.arguments)
    if (data.name !== 'jubian_official' || data.isError !== false || data.rootCallId !== call.rootCallId
      || data.parentCallId !== call.parentCallId || !args.success
      || JSON.stringify(args.data.params) !== JSON.stringify(call.params)) return { state }
  }
  const receipt = body.safeParse(data.meta).data?.[TOOL_BODY_META_KEY].officialVideo
  if (!receipt || !matchesRequest(receipt, call.params)
    || Buffer.byteLength(JSON.stringify(receipt)) > bounds.maxResultBytes) return { state }
  return { state, file: { receipt, callId: call.kind === 'native' ? call.callId : call.subCallId } }
}
