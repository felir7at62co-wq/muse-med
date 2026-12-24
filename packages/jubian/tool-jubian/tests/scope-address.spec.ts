import { expect, it } from 'vitest'
import { videoScopeRecovery } from '../src/video-scope-recovery.ts'

it('keeps a local scope mismatch separate from policy and budget changes', () => {
  const report = videoScopeRecovery({ items: [{ status: 'not_covered' }] })
  expect(report).toMatchObject({
    layer: 'muse_local', reason: 'scope_unresolved', grants_approval: false, paid_provider_decision: 'not_requested',
    approval_policy_decision: 'not_requested', project_budget_update: 'not_requested',
    retry: 'only_after_evidence_changes', unresolved: ['scope_unresolved'],
  })
  expect(report.next).toContain('本地范围未匹配')
  expect(report.next).toContain('未触发会话审批')
  expect(report.next).toContain('不改权限、不换会话、不登记或调整项目总额')
  expect(report.next).toContain('不要求删条件、照抄或重发')
})

it.each([
  { issue: 'quote_missing', fields: ['estimated_cost_cny', 'estimate_basis'] },
  { issue: 'actions_missing', fields: ['actions'] },
  { issue: 'actions_and_quote_missing', fields: ['estimated_cost_cny', 'estimate_basis', 'actions'] },
] as const)('uses only verified missing fields for $issue', ({ issue, fields }) => {
  const report = videoScopeRecovery({ items: [{ status: 'not_covered' }], issue })
  expect(report).toMatchObject({ unresolved: fields, grants_approval: false, clarification: 'none_from_this_result' })
  expect(report.next).toContain('原键、原报价和原上限')
  expect(report.next).toContain('仅按 unresolved 补齐可核实的工具字段')
})

it('preserves the existing confirmation path and genuine budget uncertainty', () => {
  const confirmation = videoScopeRecovery({ items: [{ status: 'needs_confirmation', confirmation_kind: 'paid_previews' }] })
  expect(confirmation).toMatchObject({ reason: 'confirmation_pending', clarification: 'existing_native_confirmation_once' })
  expect(confirmation.next).not.toContain('本地范围未匹配')
  const budget = videoScopeRecovery({ items: [{ status: 'not_covered' }], issue: 'budget_unverified' })
  expect(budget).toMatchObject({ reason: 'budget_unverified', grants_approval: false })
  expect(budget.next).toContain('预算未能核实或不足')
})
