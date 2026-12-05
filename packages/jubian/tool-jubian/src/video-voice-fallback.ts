/** Temporary per-Session exemption for a precise preview after a verified legacy registration failure. */

import type { Session } from '@deepseek-ai/dsh-session'

/** The shared registration slot and exact prepared video whose role is waiting for the original sample. */
export interface VoiceFallbackCandidate {
  readonly scriptId: number
  readonly key: string
  readonly characterId: string
  readonly periodId: string
  readonly speaker: string
}

/** Host-provided check of one missing voice on a frozen preview. */
export type AllowVoiceFallback = (candidate: VoiceFallbackCandidate) => boolean

interface RegistrationFailure {
  readonly registrationKey: string
}

interface VoiceFallbackState {
  readonly failures: Map<string, RegistrationFailure>
  readonly approvals: Map<string, { readonly failure: RegistrationFailure; readonly messageId: string }>
  readonly attempts: Map<string, object>
}

function slotKey(scriptId: number, characterId: string, periodId: string): string {
  return JSON.stringify([scriptId, characterId, periodId])
}

function previewSlotKey(candidate: VoiceFallbackCandidate): string {
  return JSON.stringify([candidate.key, slotKey(candidate.scriptId, candidate.characterId, candidate.periodId)])
}

/** In-memory permission for this exact Session. Reopening the Host requires fresh registration evidence and confirmation. */
export class VoiceFallback {
  private readonly sessions = new WeakMap<Session, VoiceFallbackState>()

  /**
   * Invalidate an old exception when the native asset tool starts reconciling this voice.
   * @param session - Calling Session, never selected by the model.
   * @param args - Scoped registration inputs.
   * @returns Settlement callback accepting only the trusted result of this registration attempt.
   */
  beginRegistration(session: Session, args: {
    script_id: number
    character_id: string
    voice_period_id: string
    idempotency_key: string
  }): (result: Record<string, unknown> | undefined) => void {
    let state = this.sessions.get(session)
    if (!state) {
      state = { failures: new Map(), approvals: new Map(), attempts: new Map() }
      this.sessions.set(session, state)
    }
    const { failures, approvals, attempts } = state
    const slot = slotKey(args.script_id, args.character_id, args.voice_period_id)
    const previous = failures.get(slot)
    failures.delete(slot)
    for (const [key, approval] of approvals) {
      if (approval.failure === previous) approvals.delete(key)
    }
    const attempt = {}
    attempts.set(slot, attempt)
    return (result) => {
      if (attempts.get(slot) !== attempt) return
      attempts.delete(slot)
      if (result?.status === 'coordination_pending' && result.reason_code === 'legacy-registration'
        && result.verified_readback === false && result.submission_attempted === false
        && result.original_idempotency_key === args.idempotency_key) {
        failures.set(slot, { registrationKey: args.idempotency_key })
      }
    }
  }

  /**
   * Capture the live registration failures during the wait for the person's decision.
   * @param session - Current native Session.
   * @param candidates - Exact payable preview identities whose real waiting voices qualify.
   * @returns A grant callback, or undefined when any registration scope lacks the legacy failure.
   */
  prepareApproval(session: Session, candidates: readonly VoiceFallbackCandidate[]): ((messageId: string) => boolean) | undefined {
    const state = this.sessions.get(session)
    if (!state || candidates.length === 0) return
    const scoped: { slot: string; scopedPreview: string; failure: RegistrationFailure }[] = []
    for (const candidate of candidates) {
      const slot = slotKey(candidate.scriptId, candidate.characterId, candidate.periodId)
      const failure = state.failures.get(slot)
      if (!failure) return
      scoped.push({ slot, scopedPreview: previewSlotKey(candidate), failure })
    }
    return (messageId) => {
      if (scoped.some(item => state.failures.get(item.slot) !== item.failure)) return false
      for (const { scopedPreview, failure } of scoped) {
        state.approvals.set(scopedPreview, { failure, messageId })
      }
      return true
    }
  }

  /**
   * Check that the archived failure, original operator turn and preview still match.
   * @param session - Current native Session.
   * @param messageId - Current authenticated operator input.
   * @returns Scoped predicate; paid intent, provider, and ledger checks still run separately.
   */
  allowance(session: Session, messageId: () => string | null | undefined): AllowVoiceFallback {
    return (candidate) => {
      const state = this.sessions.get(session)
      const grant = state?.approvals.get(previewSlotKey(candidate))
      return grant !== undefined && grant.messageId === messageId()
        && grant.failure === state?.failures.get(slotKey(candidate.scriptId, candidate.characterId, candidate.periodId))
    }
  }
}
