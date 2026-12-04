// @vitest-environment jsdom
/** The video batch source of DS Bot's background bubble: its rows, its reads while mounted, and its stops. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MuseVideoBatchActivities, MuseVideoBatchActivity } from '@deepseek-ai/dsh-muse-account/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { videoBatchRows, type BackgroundSourceGroup, type BackgroundSourceRow } from '../src/client/video-batch-source.ts'
import { VideoBatchSource, type VideoBatchSourceProps } from '../src/client/VideoBatchSource.tsx'
import { MuseAccountPageConfig } from '../src/page-config.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

const t = ((key: string, params?: Record<string, string | number>) =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`) as Parameters<typeof videoBatchRows>[2]

const totals = { shots: 6, seconds: 30, done: 2, running: 2, queued: 2, failed: 0, uncertain: 0 }
const batch = (id: string, change: Partial<MuseVideoBatchActivity> = {}): MuseVideoBatchActivity =>
  ({ batch_id: id, state: 'running', project: '雨夜', episodes: { count: 3, first: '第1集', last: '第3集' }, totals, ...change })
const activities = (...batches: MuseVideoBatchActivity[]): MuseVideoBatchActivities => ({ batches, more: 0 })
/** Rows without their stop actions, and which rows have one. */
const plain = (rows: readonly BackgroundSourceRow[]) => rows.map(({ stop, ...row }) => ({ ...row, stoppable: stop !== undefined }))

it('reads a video batch read interval of one second to one minute, five seconds by default', () => {
  expect(MuseAccountPageConfig({ feedbackUrl: 'https://muse.example/feedback' }).videoBatchPollMs).toBe(5_000)
  expect(MuseAccountPageConfig({ feedbackUrl: 'https://muse.example/feedback', videoBatchPollMs: 1_000 }).videoBatchPollMs).toBe(1_000)
  for (const videoBatchPollMs of [999, 60_001, 1_500.5]) {
    expect(() => MuseAccountPageConfig({ feedbackUrl: 'https://muse.example/feedback', videoBatchPollMs })).toThrow()
  }
})

it('gives each batch its state, progress and status line, and a stop only while it can still submit', async () => {
  const stop = vi.fn(async () => {})
  const rows = videoBatchRows(activities(
    batch('vb0000000001', { bot_id: 'bot-1' }),
    batch('vb0000000002', { stop: { reason: 'stopped-by-person' } }),
    batch('vb0000000003', { stop: { reason: 'failed', text: '供应商额度不足' } }),
    batch('vb0000000004', { stop: { reason: 'over-estimate', text: '已花 ¥14.00，超过了保护线' } }),
    batch('vb0000000005', { state: 'interrupted', project: null, episodes: { count: 1, first: '第2集', last: '第2集' }, stop: { reason: 'interrupted' } }),
    batch('vb0000000006', { state: 'stopped', stop: { reason: 'uncertain', text: '提交后没有拿到明确回答' } }),
    batch('vb0000000007', { state: 'stopped', stop: { reason: 'stopped-by-person' } }),
    batch('vb0000000008', { state: 'stopped' }),
  ), { botId: 'bot-1' }, t, stop)
  const progress = { done: 2, total: 6 }, label = '雨夜 · 第1集–第3集'
  expect(plain(rows)).toEqual([
    { id: 'vb0000000001', label, progress, state: 'running', note: 'video.running {"done":2,"total":6}', stoppable: true },
    { id: 'vb0000000002', label, progress, state: 'stopping', note: 'video.stopping {"running":2}', stoppable: false },
    { id: 'vb0000000003', label, progress, state: 'failed', note: 'video.failing {"reason":"供应商额度不足","running":2}', stoppable: false },
    { id: 'vb0000000004', label, progress, state: 'failed', note: 'video.failing {"reason":"video.reason.overEstimate","running":2}', stoppable: false },
    { id: 'vb0000000005', label: '第2集', progress, state: 'waiting', note: 'video.interrupted {"done":2,"total":6}', stoppable: true },
    { id: 'vb0000000006', label, progress, state: 'failed', note: 'video.failed {"reason":"video.reason.uncertain"}', stoppable: false },
    { id: 'vb0000000007', label, progress, state: 'failed', note: 'video.failed {"reason":"video.reason.stoppedByPerson"}', stoppable: false },
    { id: 'vb0000000008', label, progress, state: 'failed', note: 'video.failed {"reason":"video.reason.failed"}', stoppable: false },
  ])
  await rows[4]!.stop!()
  expect(stop).toHaveBeenCalledExactlyOnceWith('vb0000000005')
})

it('names the member Bot of each batch on a group page and folds batches past twenty into one row', () => {
  const group = { roomId: 'room-1', members: ['bot-1', 'bot-2'] }
  const rows = videoBatchRows(activities(batch('vb0000000001', { bot_id: 'bot-2' }), batch('vb0000000002', { bot_id: 'bot-9' }), batch('vb0000000003')),
    group, t, vi.fn())
  expect(rows.map(row => row.botId)).toEqual(['bot-2', undefined, undefined])
  const many = Array.from({ length: 20 }, (_, index) => batch(`vb00000001${index.toString(16).padStart(2, '0')}`))
  const folded = videoBatchRows({ batches: many, more: 3 }, group, t, vi.fn())
  expect(folded).toHaveLength(20)
  expect(folded.slice(0, 19).map(row => row.id)).toEqual(many.slice(0, 19).map(entry => entry.batch_id))
  expect(folded[19]).toEqual({ id: 'more', label: 'video.more {"count":4}', state: 'running' })
})

function source(read: VideoBatchSourceProps['read'], stop: VideoBatchSourceProps['stop'] = vi.fn(async () => ({ ok: true as const, value: undefined }))) {
  const reports: BackgroundSourceGroup[] = []
  const props = (sessionIds: readonly string[]) => ({
    place: { botId: 'bot-1' }, sessionIds: sessionIds as readonly SessionId[], report: (group: BackgroundSourceGroup) => { reports.push(group) },
    t, pollMs: 1_000, read, stop,
  }) as VideoBatchSourceProps
  const view = render(<VideoBatchSource {...props(['chat-1', 'part-1'])} />)
  return { reports, view, props, read, stop }
}
const answered = (value: MuseVideoBatchActivities) => ({ ok: true as const, value })
const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }

it('reads the page\'s batches while mounted, every read interval and again after a stop, and stops reading when unmounted', async () => {
  vi.useFakeTimers()
  const read = vi.fn(async () => answered(activities(batch('vb0000000001'))))
  const { reports, view, stop } = source(read)
  await flush()
  expect(read).toHaveBeenCalledExactlyOnceWith(['chat-1', 'part-1'])
  expect(view.container.innerHTML).toBe('')
  expect(reports).toHaveLength(1)
  expect(reports[0]!.title).toBe('video.title')
  expect(plain(reports[0]!.rows)).toEqual([expect.objectContaining({ id: 'vb0000000001', state: 'running', stoppable: true })])
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => { await reports[1]!.rows[0]!.stop!() })
  await flush()
  expect(stop).toHaveBeenCalledExactlyOnceWith('vb0000000001')
  expect(read).toHaveBeenCalledTimes(3)
  view.unmount()
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
  expect(read).toHaveBeenCalledTimes(3)
  // A stop pressed after the page closed reads nothing more.
  await reports[2]!.rows[0]!.stop!()
  expect(read).toHaveBeenCalledTimes(3)
})

it('rejects a failed stop with its own sentence and keeps reading', async () => {
  vi.useFakeTimers()
  const read = vi.fn(async () => answered(activities(batch('vb0000000001'))))
  const { reports } = source(read, vi.fn(async () => ({ ok: false as const, code: 'muse-gen/not-found' })))
  await flush()
  await expect(reports[0]!.rows[0]!.stop!()).rejects.toThrow('video.stopFailed')
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  expect(read).toHaveBeenCalledTimes(2)
})

it('keeps the last rows after a failed read and tries again, and reports no rows and stops after a final failure', async () => {
  vi.useFakeTimers()
  const read = vi.fn<VideoBatchSourceProps['read']>()
    .mockResolvedValueOnce(answered(activities(batch('vb0000000001'))))
    .mockResolvedValueOnce({ ok: false, code: 'muse-gen/upstream-unavailable' })
    .mockResolvedValueOnce({ ok: false, code: 'muse-gen/not-offered' })
  const { reports } = source(read)
  await flush()
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  expect(read).toHaveBeenCalledTimes(2)
  expect(reports).toHaveLength(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  expect(read).toHaveBeenCalledTimes(3)
  expect(reports.at(-1)).toEqual({ title: 'video.title', rows: [] })
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(read).toHaveBeenCalledTimes(3)
})

it('starts over for other conversations and ignores an answer that a closed page or a newer read replaced', async () => {
  vi.useFakeTimers()
  const pending: Array<(value: Awaited<ReturnType<VideoBatchSourceProps['read']>>) => void> = []
  const later = async () => await new Promise<Awaited<ReturnType<VideoBatchSourceProps['read']>>>((resolve) => { pending.push(resolve) })
  const read = vi.fn<VideoBatchSourceProps['read']>()
    .mockImplementationOnce(later)
    .mockResolvedValueOnce(answered(activities(batch('vb0000000002'))))
    .mockImplementationOnce(later)
    .mockResolvedValue(answered(activities(batch('vb0000000003'))))
  const { reports, view, props } = source(read)
  view.rerender(<VideoBatchSource {...props(['chat-2'])} />)
  await flush()
  expect(read).toHaveBeenLastCalledWith(['chat-2'])
  pending[0]!(answered(activities(batch('vb0000000001'))))
  await flush()
  expect(reports.map(group => group.rows.map(row => row.id))).toEqual([['vb0000000002']])
  // A stop while the next read is pending reads again; the pending answer then arrives too late.
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  expect(read).toHaveBeenCalledTimes(3)
  await act(async () => { await reports[0]!.rows[0]!.stop!() })
  await flush()
  pending[1]!(answered(activities(batch('vb0000000001'))))
  await flush()
  expect(reports.map(group => group.rows.map(row => row.id))).toEqual([['vb0000000002'], ['vb0000000003']])
  // The same conversations in a new render keep the reads as they are.
  view.rerender(<VideoBatchSource {...props(['chat-2'])} />)
  await flush()
  expect(read).toHaveBeenCalledTimes(4)
})
