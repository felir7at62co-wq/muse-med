import { expect, it } from 'vitest'
import { videoScopeRecovery } from '../src/video-scope-recovery.ts'
import { videoActionArgument } from '../src/video-actions.ts'

it('separates fresh proposals from submission receipts', () => {
  const fields = videoActionArgument.properties
  for (const field of [fields.target_refs, fields.evidence_refs, fields.checked_ref]) {
    expect(field.description).toContain('新目标预检不传')
  }
  expect(videoActionArgument.description).toContain('同一目标提交时原样回传核准的 actions')
})

it('carries native object and restriction evidence, not a new approval', () => {
  const objects = [{ unit: 'episode' as const, values: [11], negative: false }, { unit: 'pack' as const, values: [2], negative: true }]
  const source = 'current-native-turn'
  const result = videoScopeRecovery({
    evidence: { source, clauses: [{ index: 1, roles: ['action', 'object', 'restriction'], objects }], missing: ['relation'] },
    items: [{ status: 'not_covered' }],
  })
  expect(result).toMatchObject({
    instruction_id: source, reason: 'scope_unresolved', unresolved: ['relation'], grants_approval: false,
    recognized: { actions: [1], restrictions: [1], coordinates: objects.map(object => ({ clause: 1, ...object })) },
    clarification: 'none_from_this_result', paid_provider_decision: 'not_requested',
  })
  expect(result.next).toContain('保留停做、排除和交接条件')
  expect(result.next).toContain('不要求删条件、照抄或重发')
  expect(result.next).toContain('同一阻塞不再问')
  expect(result.next).toContain('暂缓该项')
})

it.each([
  { issue: { issue: 'inventory_unverified' as const }, reason: 'inventory_unverified' },
  { issue: { items: [{ status: 'not_covered', prior_receipt: false }] }, reason: 'prior_receipt' },
  { issue: { items: [{ status: 'not_covered', scope_feedback: { kind: 'continuation_needs_reconciliation' } }] }, reason: 'prior_receipt' },
  { issue: { items: [{ status: 'needs_confirmation', confirmation_kind: 'project' as const }] }, reason: 'project_unverified' },
  { issue: { items: [{ status: 'unavailable' }] }, reason: 'evidence_unavailable' },
  { issue: { items: [{ status: 'needs_confirmation', confirmation_kind: 'paid_previews' as const }, { status: 'not_covered' }] }, reason: 'scope_unresolved' },
])('guides $reason without asking for payment or inventing an approval', ({ issue, reason }) => {
  expect(videoScopeRecovery(issue)).toMatchObject({
    reason, clarification: 'none_from_this_result', grants_approval: false, paid_provider_decision: 'not_requested',
  })
})

it.each([
  { items: [{ status: 'workspace_required' }], reason: 'project_unverified' },
  { items: [{ status: 'not_covered', prior_receipt: false }], reason: 'prior_receipt' },
  { items: [{ status: 'needs_confirmation', confirmation_kind: 'paid_previews' as const }], reason: 'confirmation_pending' },
])('does not hide a more specific $reason behind a missing-actions hint', ({ items, reason }) => {
  const result = videoScopeRecovery({ issue: 'actions_missing', items })
  expect(result).toMatchObject({ reason, grants_approval: false, paid_provider_decision: 'not_requested' })
  expect(result.unresolved).not.toContain('actions')
})
