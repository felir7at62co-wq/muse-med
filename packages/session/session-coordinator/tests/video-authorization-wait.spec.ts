/** Unattended authorization waits rely on current native receipts and the persisted goal state. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { videoAuthorizationWait } from '../src/video-authorization-wait.ts'

const refusal = 'Error: Jubian tool call is missing an argument it cannot run without: 当前会话没有覆盖这个视频任务的制作指令，保留已有预览。'
const preview = 'video_tasks/ep10.storyboard-native.prepared.json'
const key = 'a'.repeat(64)

function event(type: string, seq: number, data: object): SessionEvent {
  return { type, seq, time: 0, data } as SessionEvent
}

function call(seq: number, callId: string, args: object | string = { method: 'submit_video', script_id: 7241 }) {
  return event('tool/call', seq, { turn: 1, step: 1, name: 'jubian_storyboard', callId,
    arguments: typeof args === 'string' ? args : JSON.stringify(args) })
}

function result(seq: number, toolCallId: string, content: object[], sourceId = toolCallId, isError = true) {
  return event('tool/result', seq, { turn: 1, step: 1, message: { isError, toolCallId, content, source: { kind: 'tool', callId: sourceId } } })
}

function rejection(seq: number, callId: string) {
  return result(seq, callId, [{ type: 'text', text: refusal }])
}

function wait(seq: number) {
  return event('goal/wait', seq, { kind: 'goal/wait', version: 1, wait: { reason: 'input', sequence: seq, message: '等待确认' } })
}

describe('video authorization wait', () => {
  it('retains the blocked project inferred from its frozen receipt, with retries counted once', () => {
    const events = [
      call(2, 'prepare', { method: 'prepare_video' }),
      result(3, 'prepare', [
        { type: 'image' }, { type: 'text', text: 'ordinary prepared explanation' },
        { type: 'text', text: JSON.stringify({ version: 1, operation: 'prepare_storyboard_native_video', status: 'prepared',
          scriptId: 7241, storyboardId: 3083690, idempotencyKey: key, preview_path: preview }) },
        { type: 'text', text: JSON.stringify({ version: 1, operation: 'prepare_storyboard_native_video', status: 'prepared',
          scriptId: 7241, storyboardId: 3083690, idempotencyKey: 'b'.repeat(64), preview_path: preview }) },
        { type: 'text', text: JSON.stringify({ version: 1, operation: 'prepare_storyboard_native_video', status: 'prepared',
          scriptId: 7300, storyboardId: 3083691, idempotencyKey: 'c'.repeat(64), preview_path: preview }) },
      ], 'prepare', false),
      call(4, 'native', { method: 'generate', preview_path: preview, idempotency_key: key }), rejection(5, 'native'), wait(6),
    ]
    expect(videoAuthorizationWait(events, 1, 3)).toEqual({ prepared: 1, sequence: 6 })
    expect(videoAuthorizationWait(events, 1, 5)).toBeUndefined()
  })

  it('isolates proven waits even when receipts cannot establish a preview count', () => {
    expect(videoAuthorizationWait([call(2, 'batch', { method: 'submit_video_batch' }), rejection(3, 'batch'), wait(4)], 1, 1)).toEqual({ prepared: 0, sequence: 4 })
    expect(videoAuthorizationWait([
      call(2, 'single', { method: 'submit_video', idempotency_key: key }), rejection(3, 'single'), wait(4),
    ], 1, 1)).toEqual({ prepared: 0, sequence: 4 })
  })

  it('ignores malformed, unrelated and unsourced evidence', () => {
    expect(videoAuthorizationWait([
      call(2, 'bad', '{'), rejection(3, 'bad'),
      call(4, 'invalid', { method: 42 }), rejection(5, 'invalid'),
      call(6, 'generate', { method: 'generate', preview_path: preview }), rejection(7, 'generate'),
      call(8, 'unfrozen', { method: 'generate', idempotency_key: key }), rejection(9, 'unfrozen'),
      call(10, 'matched'), result(11, 'matched', [{ type: 'text', text: refusal }], 'other'),
      wait(12),
    ], 1, 1)).toBeUndefined()
  })

  it('lets a newer goal transition or a prior wait take precedence over old authorization evidence', () => {
    const evidence = [call(2, 'submit'), rejection(3, 'submit'), wait(4)]
    expect(videoAuthorizationWait(evidence.slice(0, 2), 1, 1)).toBeUndefined()
    expect(videoAuthorizationWait([...evidence, event('goal/change', 5, { kind: 'goal/change' })], 1, 1)).toBeUndefined()
    expect(videoAuthorizationWait([
      ...evidence, event('goal/wait', 5, { kind: 'goal/wait', version: 1, wait: { reason: 'input', sequence: 4, message: '等待' } }),
    ], 1, 1)).toBeUndefined()
    expect(videoAuthorizationWait([...evidence, call(5, 'later'), rejection(6, 'later')], 1, 1)).toBeUndefined()
  })
})
