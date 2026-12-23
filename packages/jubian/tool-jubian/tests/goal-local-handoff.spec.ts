import { GoalId } from '@deepseek-ai/dsh-goal'
import type { JubianLedgerRecord } from '@deepseek-ai/dsh-jubian'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent, type SessionEventType } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { historicSettingsClaim, localEpisodeInventory } from '../src/goal-local-handoff.ts'

const project = 7600
const provider = 7605
const selected = [8214, 8202]

const planKey = 'a'.repeat(64)
const originalPlan: JubianLedgerRecord = {
  record_id: 'local-fixture',
  idempotency_key: planKey,
  method: 'storyboard_model_settings',
  script_id: null,
  at: '2026-01-01T01:02:03.000Z',
  request_sha256: `sha256:${planKey}`,
  quoted_amount: null,
  quote_unit: null,
  quote_standard_id: null,
  quote_observed_at: null,
  http_status: null,
  application_code: null,
  response_sha256: null,
  outcome: null,
}
const created = Date.parse('2026-01-01T01:02:03.001Z')

describe('historical local model-settings claim', () => {
  it('recognizes the expired-scope non-transport marker, not the beginning of an active operation', () => {
    expect(historicSettingsClaim(originalPlan, created)).toBe(true)
    expect(historicSettingsClaim(originalPlan, created - 1)).toBe(false)
    expect(historicSettingsClaim({ ...originalPlan, at: '2026-01-01T01:02:03.002Z' }, created)).toBe(false)
    expect(historicSettingsClaim({ ...originalPlan, at: '2026-01-01' }, created)).toBe(false)
    expect(historicSettingsClaim({ ...originalPlan, at: 'not measured' }, created)).toBe(false)
  })

  it.each<Partial<JubianLedgerRecord>>([
    { method: 'video_upscale' },
    { method: 'video_task_retry' },
    { script_id: project },
    { script_id: project + 1 },
    { idempotency_key: `${planKey}:8214`, request_sha256: `sha256:${planKey}:8214` },
    { request_sha256: `sha256:${'b'.repeat(64)}` },
    { outcome: 'unknown' },
    { retained_video_reservation: true },
    { upscale_source_task_id: 7123 },
    { upscale_batch_id: 'batch' },
    { before_task_ids: [] },
    { video_preview_path: 'preview' },
    { video_storyboard_id: 8214 },
    { video_episode_id: provider },
    { voice_sample_slots: [] },
    { quoted_amount: '0.00' },
    { quote_unit: 'CNY' },
    { quote_standard_id: 3 },
    { quote_observed_at: originalPlan.at },
    { http_status: 200 },
    { application_code: 0 },
    { response_sha256: 'b'.repeat(64) },
  ])('does not turn %o into the plan marker', (change) => {
    expect(historicSettingsClaim({ ...originalPlan, ...change }, created)).toBe(false)
  })
})

function fixture() {
  const events: SessionEvent[] = []
  const append = <Kind extends SessionEventType>(type: Kind, data: SessionEvent<Kind>['data']) => {
    events.push({ type, data, seq: SessionSeq(events.length + 1), time: events.length + 1 } as SessionEvent)
  }
  function start(name: string, args: object) {
    const turn = 1
    const step = events.length + 1
    const callId = ToolCallId(`test-call-${step}`)
    append('tool/call', { turn, step, callId, name, arguments: JSON.stringify(args) })
    return (result: object, isError = false) => {
      append('tool/result', { turn, step, message: createToolResultMessage({ callId, isError,
        content: [{ type: 'text', text: JSON.stringify(result) }],
      }) })
    }
  }
  for (const round of [1, 2]) append('user/message', createUserMessage({
    source: { kind: 'goal', goalId: GoalId('fixture-ordinary'), revision: 1, round },
    content: [{ type: 'text', text: 'Synthetic goal round' }],
  }))
  function catalog(other?: number) {
    start('jubian_catalog', { method: 'episodes', script_id: project })({
      episodes: { total: 34, rows: [{ episode_count: 5, episode_id: provider, name: '第66集' },
        ...(other ? [{ episode_count: 5, episode_id: other, name: '第5集' }] : [])] },
    })
  }
  function list(overrides: { complete?: boolean; project?: number; total?: number } = {}) {
    const finish = start('jubian_storyboard', { method: 'list', script_id: project, episode_ids: [provider] })
    return () => {
      finish({
        script_id: overrides.project ?? project, complete: overrides.complete ?? true,
        episodes: [{ episode_id: provider, total: overrides.total ?? selected.length,
          storyboards: selected.map(storyboard_id => ({ storyboard_id, script_id: project, episode_id: provider, name: '第90集第1包' })) }],
      })
    }
  }
  return { events, start, catalog, list,
    run: (after = 0) => localEpisodeInventory(events, after, project, 5) }
}

describe('goal local episode inventory', () => {
  it('pairs the unique numbered row on a partial catalog page with the full single-episode inventory', () => {
    const test = fixture()
    test.catalog()
    test.list()()
    test.start('jubian_storyboard', { method: 'get', storyboard_id: selected[1] })({
      storyboard: { script_id: project, storyboard_id: selected[1], snapshot: { episodeId: String(provider) } },
    })
    test.start('unrelated_tool', {})({ text: 'unrelated old failure' }, true)
    expect(test.run()).toEqual({ providerEpisode: provider, cards: selected, focus: selected[1] })
  })

  it('requires authoritative whole-episode membership rather than names or counts alone', () => {
    const ambiguous = fixture()
    ambiguous.catalog(7606)
    ambiguous.list()()
    expect(ambiguous.run()).toBeUndefined()
    for (const overrides of [{ complete: false }, { project: project + 1 }, { total: 3 }]) {
      const test = fixture()
      test.catalog()
      test.list(overrides)()
      expect(test.run()).toBeUndefined()
    }
  })

  it('does not reuse older evidence across a subsequent incomplete read or contradictory card detail', () => {
    const test = fixture()
    test.catalog()
    test.list()()
    test.start('jubian_storyboard', { method: 'get', storyboard_id: selected[0] })({
      storyboard: { script_id: project, storyboard_id: selected[0], snapshot: { episodeId: provider + 1 } },
    })
    expect(test.run()).toBeUndefined()
    test.list()()
    expect(test.run()).toMatchObject({ cards: selected })
    test.start('jubian_storyboard', { method: 'list', script_id: project, episode_ids: [provider] })({}, true)
    expect(test.run()).toBeUndefined()
  })

  it('rejects a list started before a pending or completed project mutation', () => {
    const test = fixture()
    test.catalog()
    const original = test.list()
    const mutated = test.start('jubian_storyboard', { method: 'edit_apply', script_id: project, storyboard_id: selected[0] })
    original()
    expect(test.run()).toBeUndefined()
    mutated({ ok: true })
    expect(test.run()).toBeUndefined()
    test.list()()
    expect(test.run()).toMatchObject({ cards: selected })
    expect(test.run(test.events.length)).toBeUndefined()
  })

  it('keeps an inventory across audio reads, not arbitrary asset operations or unmatched upscale receipts', () => {
    const test = fixture()
    test.catalog()
    test.list()()
    test.start('jubian_asset', { method: 'audio_list', script_id: project })({ audio: [] })
    test.start('jubian_asset', { method: 'audio_get', script_id: project })({ asset: { id: 52 } })
    expect(test.run()).toMatchObject({ cards: selected })
    const unknown = test.start('jubian_asset', { method: 'audio_register', script_id: project })
    expect(test.run()).toBeUndefined()
    unknown({ ok: true })
    expect(test.run()).toBeUndefined()
    test.list()()
    test.start('jubian_video', { method: 'upscale', task_id: 77, script_id: project, idempotency_key: 'wrong' })({
      outcome: 'accepted', response_sha256: 'a'.repeat(64), accepted_task_id: 90,
    })
    expect(test.run()).toBeUndefined()
  })
})
