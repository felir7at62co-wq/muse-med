import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { VoiceFallback } from '../src/video-voice-fallback.ts'

const request = { script_id: 7241, character_id: 'lead', voice_period_id: 'adult', idempotency_key: 'voice-original' }
const preview = { scriptId: 7241, key: 'original-preview', characterId: 'lead', periodId: 'adult', speaker: 'Lead' }
const legacy = { status: 'coordination_pending', reason_code: 'legacy-registration', verified_readback: false,
  submission_attempted: false, original_idempotency_key: request.idempotency_key }

it('ties the exact fallback to the failed registration, preview and current operator input', () => {
  const state = new VoiceFallback()
  const session = Session.create(SessionId('current-production'))
  const other = Session.create(SessionId('another-production'))
  let input = 'current-input'
  const allowed = state.allowance(session, () => input)
  expect(allowed(preview)).toBe(false)
  expect(state.prepareApproval(session, [preview])).toBeUndefined()
  state.beginRegistration(session, request)(legacy)
  expect(state.prepareApproval(session, [])).toBeUndefined()
  expect(state.prepareApproval(session, [{ ...preview, scriptId: 7242 }])).toBeUndefined()
  expect(state.prepareApproval(session, [{ ...preview, periodId: 'child' }])).toBeUndefined()
  expect(state.prepareApproval(session, [{ ...preview, characterId: 'another' }])).toBeUndefined()
  expect(state.prepareApproval(session, [preview])?.(input)).toBe(true)
  expect(state.allowance(other, () => input)(preview)).toBe(false)
  expect(allowed(preview)).toBe(true)
  expect(allowed({ ...preview, key: 'changed-preview' })).toBe(false)
  input = 'later-user-input'
  expect(allowed(preview)).toBe(false)
})

it('clears pending approval after another registration attempt and ignores obsolete provider responses', () => {
  const state = new VoiceFallback()
  const session = Session.create(SessionId('production'))
  state.beginRegistration(session, request)(legacy)
  const approve = state.prepareApproval(session, [preview])
  expect(approve?.('prepare')).toBe(true)
  const independent = { ...preview, characterId: 'other' }
  state.beginRegistration(session, { ...request, character_id: 'other' })(legacy)
  expect(state.prepareApproval(session, [independent])?.('prepare')).toBe(true)
  const stale = state.beginRegistration(session, request)
  state.beginRegistration(session, request)({ verified_readback: true })
  stale(legacy)
  expect(approve?.('prepare')).toBe(false)
  expect(state.allowance(session, () => 'prepare')(preview)).toBe(false)
  expect(state.allowance(session, () => 'prepare')(independent)).toBe(true)
  expect(state.prepareApproval(session, [preview])).toBeUndefined()
})

it.each([undefined, { ...legacy, status: 'coordination_unavailable' }, { ...legacy, reason_code: 'network' },
  { ...legacy, verified_readback: true }, { ...legacy, submission_attempted: true },
  { ...legacy, original_idempotency_key: 'unrelated' }])('only accepts the exact bounded legacy failure: %j', (result) => {
  const state = new VoiceFallback()
  const session = Session.create(SessionId('production'))
  state.beginRegistration(session, request)(result)
  expect(state.prepareApproval(session, [preview])).toBeUndefined()
})
