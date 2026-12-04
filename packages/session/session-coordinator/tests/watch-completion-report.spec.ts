/** A retained native watcher cannot close a task without a current report invocation. */
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { activeWatchRunMatches, completedWatchRunMatches } from '../src/watch-completion-report.ts'

it('refuses a report outside an open turn or absent from the current turn history', () => {
  const boundary = { openTurnStartSeq: SessionSeq(12), lastTurn: 2, lastStepStartSeq: null, lastStepBoundary: null }
  const callId = ToolCallId('native-report')
  const run = () => 'unrelated-run'
  expect(completedWatchRunMatches([], 2, 10, { ...boundary, openTurnStartSeq: null }, callId, run)).toBe(false)
  expect(completedWatchRunMatches([], 2, 10, boundary, callId, run)).toBe(false)
})

it('requires a recorded block before the live watcher turn opens', () => {
  const boundary = { openTurnStartSeq: SessionSeq(12), lastTurn: 2, lastStepStartSeq: null, lastStepBoundary: null }
  const run = () => 'unrelated-run'
  expect(activeWatchRunMatches([], 2, undefined, boundary, run)).toBe(false)
  expect(activeWatchRunMatches([], 2, 11, { ...boundary, openTurnStartSeq: null }, run)).toBe(false)
  expect(activeWatchRunMatches([], 2, 12, boundary, run)).toBe(false)
})
