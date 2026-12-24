import { GoalId } from '@deepseek-ai/dsh-goal'
import type { JubianLedgerRecord } from '@deepseek-ai/dsh-jubian'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent, type SessionEventType } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types'
import { describe, expect, it } from 'vitest'
import { historicSettingsClaim, localEpisodeInventory } from '../src/goal-local-handoff.ts'
import { outstandingWaits } from '../src/goal-progress-note.ts'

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
  function start(name: string, args: object | string) {
    const turn = 1
    const step = events.length + 1
    const callId = ToolCallId(`test-call-${step}`)
    append('tool/call', { turn, step, callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) })
    return (result: object | string, isError = false) => {
      append('tool/result', { turn, step, message: createToolResultMessage({ callId, isError,
        content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }],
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
  return { events, append, start, catalog, list,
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

  it.each([
    { label: 'truncated arguments', text: '{"method":' },
    { label: 'oversized arguments', text: JSON.stringify({ method: 'edit_apply', body: 'x'.repeat(256 * 1024) }) },
  ])('requires a fresh read after $label for an operation on the same canvas', ({ text }) => {
    const test = fixture()
    test.catalog()
    test.list()()
    const original = test.run()
    expect(original).toEqual({ providerEpisode: provider, cards: selected, focus: undefined })
    test.start('jubian_storyboard', text)({ error: 'unusable arguments' }, true)
    expect(test.run()).toBeUndefined()
    test.list()()
    expect(test.run()).toEqual(original)
  })

  it.each([
    { label: 'same-project write', method: 'edit_apply', projectId: project, preserves: false },
    { label: 'other-project write', method: 'edit_apply', projectId: project + 1, preserves: true },
    { label: 'same-project read', method: 'get', projectId: project, preserves: true },
  ])('keeps only current inventory across a $label dispatched through PTC', ({ method, projectId, preserves }) => {
    const test = fixture()
    test.catalog()
    test.list()()
    const original = test.run()
    expect(original).toEqual({ providerEpisode: provider, cards: selected, focus: undefined })
    const parent = ToolCallId('ptc-inventory')
    const dispatch = { rootCallId: parent, parentCallId: parent, subCallId: ToolCallId('ptc-inventory:ptc:1'),
      name: 'jubian_storyboard', arguments: { method, script_id: projectId, storyboard_id: selected[0] } }
    test.append('tool/ptc-dispatch-start', dispatch)
    expect(test.run()).toEqual(preserves ? original : undefined)
    test.append('tool/ptc-dispatch', { ...dispatch, isError: false, content: [{ type: 'text', text: '{}' }] })
    expect(test.run()).toEqual(preserves ? original : undefined)
    test.list()()
    expect(test.run()).toEqual(original)
  })

  it.each([
    { label: 'a duplicate card', cards: [selected[0], selected[0]], scriptId: project, episodeId: provider },
    { label: 'a foreign project card', cards: selected, scriptId: project + 1, episodeId: provider },
    { label: 'a foreign episode card', cards: selected, scriptId: project, episodeId: provider + 1 },
    { label: 'no cards', cards: [], scriptId: project, episodeId: provider },
  ])('rejects complete-looking inventory with $label', ({ cards, scriptId, episodeId }) => {
    const test = fixture()
    test.catalog()
    test.list()()
    expect(test.run()?.cards).toEqual(selected)
    test.start('jubian_storyboard', { method: 'list', script_id: project, episode_ids: [provider] })({
      script_id: project, complete: true, episodes: [{ episode_id: provider, total: cards.length,
        storyboards: cards.map(storyboard_id => ({ storyboard_id, script_id: scriptId, episode_id: episodeId })) }],
    })
    expect(test.run()).toBeUndefined()
  })
})

const heldCard = 8214
const heldSource = { storyboard_id: heldCard, idempotency_key: 'b'.repeat(64), preview_path: 'original-preview.json' }
const voiceWait = { ...heldSource, put_sent: false, status: 'waiting_for_voice_reference' }
const recordedOrder = { ...heldSource, status: 'submitted', outcome: 'unknown', put_sent: false, replayed: true, task_id: '14701' }

function replayWait() {
  const replay = fixture()
  const storyboard = (args: object | string) => replay.start('jubian_storyboard', args)
  storyboard({ method: 'submit_video_batch', video_previews: [{ idempotency_key: heldSource.idempotency_key }] })({ results: [voiceWait] })
  expect(outstandingWaits(replay.events)?.waits.map(wait => wait.receipt)).toEqual([voiceWait])
  return { ...replay, storyboard, progress: () => outstandingWaits(replay.events) }
}

describe('goal voice-wait replay', () => {
  it.each([
    { label: 'truncated JSON', text: '{"status":' },
    { label: 'oversized JSON', text: JSON.stringify({ ...recordedOrder, detail: 'x'.repeat(128 * 1024) }) },
  ])('keeps the hold and clears the previous readback after $label', ({ text }) => {
    const replay = replayWait()
    const request = { method: 'reconcile_video', idempotency_key: heldSource.idempotency_key }
    replay.storyboard(request)(recordedOrder)
    expect(replay.progress()?.readbacks.get(heldSource.idempotency_key)).toEqual(recordedOrder)
    replay.storyboard(request)(text)
    expect(replay.progress()?.waits.map(wait => wait.receipt)).toEqual([voiceWait])
    expect(replay.progress()?.pending).toEqual(new Set())
    expect(replay.progress()?.readbacks).toEqual(new Map())
    replay.storyboard(request)(recordedOrder)
    expect(replay.progress()?.readbacks.get(heldSource.idempotency_key)).toEqual(recordedOrder)
  })

  it.each([
    { label: 'task ID', change: { task_id: '14702' } },
    { label: 'preview path', change: { preview_path: 'other-preview.json' } },
    { label: 'storyboard ID', change: { storyboard_id: 8202 } },
  ])('preserves a conflict between two readbacks for the same key with a different $label', ({ change }) => {
    const replay = replayWait()
    const request = { method: 'reconcile_video', idempotency_key: heldSource.idempotency_key }
    replay.storyboard(request)(recordedOrder)
    replay.storyboard(request)({ ...recordedOrder, ...change })
    replay.storyboard(request)(recordedOrder)
    expect(replay.progress()?.readbacks.get(heldSource.idempotency_key)).toBeNull()
    expect(replay.progress()?.waits.map(wait => wait.receipt)).toEqual([voiceWait])
  })

  it('keeps an unsettled reconciliation separate from pending writes, and requires a matching original key', () => {
    const replay = replayWait()
    const key = heldSource.idempotency_key
    const request = { method: 'reconcile_video', idempotency_key: key }
    replay.storyboard(request)(recordedOrder)
    const outstanding = replay.storyboard(request)
    expect(replay.progress()?.waits.map(wait => wait.receipt)).toEqual([voiceWait])
    expect(replay.progress()?.pending).toEqual(new Set())
    expect(replay.progress()?.readbacks).toEqual(new Map())
    outstanding({ ...recordedOrder, idempotency_key: 'c'.repeat(64) })
    expect(replay.progress()?.readbacks.size).toBe(0)
    const other = 'd'.repeat(64)
    replay.storyboard({ method: 'submit_video_batch', video_previews: [{ idempotency_key: other }] })
    expect(replay.progress()?.pending).toEqual(new Set([other]))
  })

  it.each([
    { label: 'the same accepted replacement', change: {}, confirmed: true },
    { label: 'a different file', change: { preview_path: 'different-preview.json' }, confirmed: false },
    { label: 'a different card', change: { storyboard_id: 8202 }, confirmed: false },
    { label: 'an unknown result', change: { outcome: 'unknown' }, confirmed: false },
  ])('confirms a replacement only on the verified result: $label', ({ change, confirmed }) => {
    const replay = replayWait()
    const replacement = { storyboardId: heldCard, idempotencyKey: 'c'.repeat(64), preview_path: 'revised-preview.json' }
    replay.storyboard({ method: 'prepare_video', storyboard_id: heldCard })(replacement)
    expect(replay.progress()?.replacements.get(heldCard)).toEqual({ ...replacement, confirmed: false })
    replay.storyboard({ method: 'submit_video', storyboard_id: heldCard, idempotency_key: replacement.idempotencyKey })({
      status: 'submitted', outcome: 'accepted', put_sent: true, task_id: '14702', storyboard_id: heldCard,
      idempotency_key: replacement.idempotencyKey, preview_path: replacement.preview_path, ...change,
    })
    expect(replay.progress()?.replacements.get(heldCard)).toEqual({ ...replacement, confirmed })
    expect(replay.progress()?.waits.map(wait => wait.receipt)).toEqual([voiceWait])
  })

  it('does not let an unkeyed or errored reconciliation replace the original same-key evidence', () => {
    const replay = replayWait()
    const key = heldSource.idempotency_key
    const request = { method: 'reconcile_video', idempotency_key: key }
    replay.storyboard(request)(recordedOrder)
    replay.storyboard({ method: 'reconcile_video' })(recordedOrder)
    expect(replay.progress()?.readbacks.get(key)).toEqual(recordedOrder)
    replay.storyboard(request)(recordedOrder, true)
    expect(replay.progress()?.readbacks).toEqual(new Map())
    expect(replay.progress()?.waits.map(wait => wait.receipt)).toEqual([voiceWait])
    expect(replay.progress()?.pending).toEqual(new Set())
  })

  it.each([
    { label: 'the held preview is still current', card: heldCard, key: heldSource.idempotency_key },
    { label: 'the prepare returned another card', card: heldCard + 1, key: 'c'.repeat(64) },
  ])('keeps the original hold when $label', ({ card, key }) => {
    const replay = replayWait()
    replay.storyboard({ method: 'prepare_video', storyboard_id: heldCard })({
      storyboardId: card, idempotencyKey: key, preview_path: heldSource.preview_path,
    })
    expect(replay.progress()?.replacements).toEqual(new Map())
    expect(replay.progress()?.waits.map(wait => wait.receipt)).toEqual([voiceWait])
  })

  it('does not recreate a wait when a prepare completes after the original submission', () => {
    const replay = replayWait()
    const finish = replay.storyboard({ method: 'prepare_video', storyboard_id: heldCard })
    replay.storyboard({ method: 'submit_video', storyboard_id: heldCard, idempotency_key: heldSource.idempotency_key })({
      ...recordedOrder, outcome: 'accepted', put_sent: true, replayed: false,
    })
    finish({ storyboardId: heldCard, idempotencyKey: 'c'.repeat(64), preview_path: 'prepared-after-settlement.json' })
    expect(replay.progress()?.replacements).toEqual(new Map())
    expect(replay.progress()?.waits).toEqual([])
    expect(replay.progress()?.waits.map(wait => wait.observedAt)).toEqual([])
  })

  it('keeps the latest sequence attached to the original wait when the same key receives another hold', () => {
    const replay = replayWait()
    const initialAt = replay.events.at(-1)?.seq
    expect(replay.progress()?.waits).toEqual([{ receipt: voiceWait, observedAt: initialAt }])
    const other = { ...voiceWait, storyboard_id: heldCard + 1, idempotency_key: 'c'.repeat(64), preview_path: 'other-preview.json' }
    replay.storyboard({ method: 'submit_video', storyboard_id: other.storyboard_id, idempotency_key: other.idempotency_key })(other)
    const otherAt = replay.events.at(-1)?.seq
    expect(replay.progress()?.waits).toEqual([{ receipt: other, observedAt: otherAt }, { receipt: voiceWait, observedAt: initialAt }])
    replay.storyboard({ method: 'submit_video', storyboard_id: heldCard, idempotency_key: heldSource.idempotency_key })(voiceWait)
    const latestAt = replay.events.at(-1)?.seq
    expect(latestAt).toBeGreaterThan(otherAt ?? 0)
    expect(replay.progress()?.waits).toEqual([{ receipt: voiceWait, observedAt: latestAt }, { receipt: other, observedAt: otherAt }])
    expect(replay.progress()?.pending).toEqual(new Set())
  })
})

describe('goal episode inventory after additional reads', () => {
  it('keeps matching evidence across reads of another project and unrelated nested dispatch', () => {
    const test = fixture()
    test.catalog()
    test.list()()
    const original = test.run()
    expect(original?.cards).toEqual(selected)
    test.start('jubian_storyboard', { method: 'list', script_id: project + 1, episode_ids: [provider] })({
      script_id: project + 1, complete: true, episodes: [],
    })
    const parent = ToolCallId('unrelated-nested-read')
    const dispatch = { rootCallId: parent, parentCallId: parent, subCallId: ToolCallId('unrelated-nested-read:ptc:1'),
      name: 'read_file', arguments: { path: 'scene-notes.md' } }
    test.append('tool/ptc-dispatch-start', dispatch)
    test.append('tool/ptc-dispatch', { ...dispatch, isError: false, content: [{ type: 'text', text: 'fixture' }] })
    expect(test.run()).toEqual(original)
  })

  it('requires another catalog read when its declared total is smaller than the returned page', () => {
    const test = fixture()
    test.catalog()
    test.list()()
    expect(test.run()?.cards).toEqual(selected)
    test.start('jubian_catalog', { method: 'episodes', script_id: project })({
      episodes: { total: 1, rows: [{ episode_count: 5, episode_id: provider }, { episode_count: 6, episode_id: provider + 1 }] },
    })
    test.list()()
    expect(test.run()).toBeUndefined()
    test.catalog()
    test.list()()
    expect(test.run()?.cards).toEqual(selected)
  })

  it('requires inventory refresh after a recorded nested request carrying string arguments', () => {
    const test = fixture()
    test.catalog()
    test.list()()
    const original = test.run()
    expect(original?.cards).toEqual(selected)
    const parent = ToolCallId('serialized-edit')
    const dispatch = { rootCallId: parent, parentCallId: parent, subCallId: ToolCallId('serialized-edit:ptc:1'),
      name: 'jubian_storyboard', arguments: JSON.stringify({ method: 'edit_apply', script_id: project }) }
    test.append('tool/ptc-dispatch-start', dispatch)
    test.append('tool/ptc-dispatch', { ...dispatch, isError: true, content: [{ type: 'text', text: 'Arguments must be an object' }] })
    expect(test.run()).toBeUndefined()
    test.list()()
    expect(test.run()).toEqual(original)
  })
})
