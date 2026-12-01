/** A local child's own turn-ending failure becomes its result diagnostic, bounded like any other. */
import { describe, expect, it } from 'vitest'
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { captureLocalResult, type LocalActivation } from '../src/activation.ts'
import { MAX_SUBAGENT_DIAGNOSTIC_BYTES } from '../src/diagnostic.ts'

/**
 * One settled local child whose only turn ended with `ending`.
 * @param ending - the recorded turn/end payload fields under test.
 */
function localChild(
  reason: { kind: 'completed' } | { kind: 'error'; error: { message: string; code: string } },
): LocalActivation {
  const session = Session.create(SessionId('child'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason })
  return {
    kind: 'local',
    handle: { agent: { session } },
    outputStart: SessionLogOffset(0),
    structured: undefined,
    failureAt: undefined,
  } as LocalActivation
}

describe('captureLocalResult', () => {
  it("carries the child's own failure message", () => {
    const result = captureLocalResult(localChild({
      kind: 'error', error: { message: '  skill "demo" failed to load  ', code: 'UNKNOWN' },
    }))
    expect(result).toMatchObject({ stopReason: 'error', diagnostic: 'skill "demo" failed to load' })
  })

  it('adds no diagnostic for a clean ending or an empty message', () => {
    expect(captureLocalResult(localChild({ kind: 'completed' }))).toEqual({ output: [], stopReason: 'completed' })
    expect(captureLocalResult(localChild({ kind: 'error', error: { message: '   ', code: 'UNKNOWN' } })))
      .toEqual({ output: [], stopReason: 'error' })
  })

  it('bounds an oversized failure message without splitting a character', () => {
    const result = captureLocalResult(localChild({
      kind: 'error', error: { message: '权限'.repeat(MAX_SUBAGENT_DIAGNOSTIC_BYTES), code: 'UNKNOWN' },
    }))
    expect(Buffer.byteLength(result.diagnostic ?? '', 'utf8')).toBeLessThanOrEqual(MAX_SUBAGENT_DIAGNOSTIC_BYTES)
    expect(result.diagnostic?.endsWith('[diagnostic truncated]')).toBe(true)
    expect(result.diagnostic).not.toContain('�')
  })
})
