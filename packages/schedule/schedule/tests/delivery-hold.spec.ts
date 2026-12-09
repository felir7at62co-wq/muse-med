/** A target Session that cannot take a reminder now keeps a timed delivery back without losing it. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ScheduleRuntime } from '../src/runtime.ts'
import type { ScheduleHoldCheck, ScheduleSkippedDelivery } from '../src/types.ts'
import { createAtScheduleRecord, createEveryScheduleRecord, createRRuleScheduleRecord, ScheduleId } from '../src/domain.ts'
import type { ScheduleTask } from '../src/storage.ts'
import { agentFor, boundTask, harness } from './harness.ts'

const tests: Awaited<ReturnType<typeof harness>>[] = []
const runtimes: ScheduleRuntime[] = []
const TARGET = SessionId('waiting-for-an-answer')
const LIMITS = { retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000, heldRecheckMs: 60_000, localTimeZone: 'UTC', heldSkipMs: 3_600_000 }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-16T00:00:00Z')) })
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map(runtime => runtime.dispose()))
  await Promise.all(tests.splice(0).map(test => test.ctx.fiber.dispose()))
  vi.useRealTimers()
})

async function setup(tasks: ScheduleTask[], holdOf: ScheduleHoldCheck, skipped?: (skip: ScheduleSkippedDelivery) => void) {
  const test = await harness(); tests.push(test)
  const agent = agentFor(test.ctx)
  test.resolve.mockResolvedValue({ agent })
  const commit = vi.fn(async (task: ScheduleTask) => {
    tasks[tasks.findIndex(current => current.record.id === task.record.id)] = task
  })
  const changed = vi.fn<() => void>()
  const runtime = new ScheduleRuntime(test.ctx, () => tasks, work => work(), commit, changed, LIMITS, test.resolveAgent, holdOf, skipped)
  runtimes.push(runtime)
  return { ...test, agent, runtime, commit, changed }
}

// Due now: its time is the frozen clock's current instant, made a second earlier.
const due = (id: string): ScheduleTask => boundTask(TARGET, createAtScheduleRecord(ScheduleId(id), 'Check the desk', '2026-09-16T00:00:00.000Z', Date.now() - 1_000, 'Morning check'))

it('holds a due reminder while its target waits for an answer, then delivers it once when the hold lifts', async () => {
  const tasks = [due('held')]
  let waiting: string | undefined = 'waiting for the user to answer a question card'
  const test = await setup(tasks, sessionId => (sessionId === TARGET ? waiting : undefined))
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).not.toHaveBeenCalled()
  expect(test.resolve).not.toHaveBeenCalled()
  expect(test.commit).not.toHaveBeenCalled()
  expect(test.runtime.heldDelivery(ScheduleId('held'))).toEqual({ reason: 'waiting for the user to answer a question card', since: '2026-09-16T00:00:00.000Z' })
  expect(test.changed).toHaveBeenCalledTimes(1)
  // Asking again while still held records nothing new.
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.changed).toHaveBeenCalledTimes(1)
  expect(tasks[0]!.status).toBe('active')
  waiting = undefined
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledTimes(1)
  expect(tasks[0]!.status).toBe('ended')
  expect(test.runtime.heldDelivery(ScheduleId('held'))).toBeUndefined()
})

it('checks a held target again after the recheck wait when no provider asks sooner', async () => {
  const tasks = [due('recheck')]
  let waiting: string | undefined = 'waiting for an answer'
  const test = await setup(tasks, () => waiting)
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).not.toHaveBeenCalled()
  waiting = undefined
  await vi.advanceTimersByTimeAsync(59_000)
  expect(test.agent.followup).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(test.agent.followup).toHaveBeenCalledTimes(1)
})

it('keeps a recurring reminder at its occurrence while held, so the release delivers that occurrence', async () => {
  const record = createEveryScheduleRecord(ScheduleId('every'), 'Hourly check', 3_600, Date.now() - 3_600_000, 'Check')
  const tasks = [boundTask(TARGET, record)]
  let waiting: string | undefined = 'waiting for an answer'
  const test = await setup(tasks, () => waiting)
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(tasks[0]!.record.scheduledAt).toBe(record.scheduledAt)
  waiting = undefined
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledTimes(1)
  expect(Date.parse(tasks[0]!.record.scheduledAt)).toBeGreaterThan(Date.now())
})

it('delivers when a hold check throws, and logs why', async () => {
  const tasks = [due('broken-check')]
  const test = await setup(tasks, () => { throw new Error('card state unavailable') })
  const warn = vi.spyOn(test.ctx.logger, 'warn')
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls.some(([line]) => String(line).includes('the delivery hold check for task "broken-check" failed, so it is delivered: Error: card state unavailable'))).toBe(true)
})

it('does not hold a run-now delivery the user asked for', async () => {
  const tasks = [due('manual')]
  const test = await setup(tasks, () => 'waiting for an answer')
  const result = await test.runtime.runNow(ScheduleId('manual'))
  expect(result?.admitted).toBe(true)
  expect(test.agent.followup).toHaveBeenCalledTimes(1)
})

it('shows a held delivery in the catalog, and the service delivers it when the hold is rechecked or removed', async () => {
  vi.setSystemTime('2026-09-16T00:00:00Z')
  const test = await harness(); tests.push(test)
  const target = agentFor(test.ctx, 'card-waiting')
  test.resolve.mockResolvedValue({ agent: target })
  let waiting: string | undefined = 'waiting for the user to answer a question card'
  const removeHold = test.service.holdDelivery(sessionId => (sessionId === target.session.id ? waiting : undefined))
  const created = await test.service.remoteCreate({
    title: 'Morning check', prompt: 'Check the desk', timing: { kind: 'after', after_seconds: 1 },
    target: { kind: 'session', sessionId: target.session.id },
  })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(target.followup).not.toHaveBeenCalled()
  expect(await test.service.view({ id: created.id })).toMatchObject({
    status: 'active', deliveryHeld: { reason: 'waiting for the user to answer a question card', since: '2026-09-16T00:00:01.000Z' },
  })
  // The provider's state changed and it asks for a recheck: the reminder goes out at once.
  waiting = undefined
  test.service.recheckHeld()
  await vi.advanceTimersByTimeAsync(0)
  expect(target.followup).toHaveBeenCalledTimes(1)
  expect(await test.service.view({ id: created.id })).not.toHaveProperty('deliveryHeld')

  // Removing the check releases what it held, without waiting for the recheck.
  waiting = 'waiting again'
  const second = await test.service.remoteCreate({
    title: 'Evening check', prompt: 'Check again', timing: { kind: 'after', after_seconds: 120 },
    target: { kind: 'session', sessionId: target.session.id },
  })
  await vi.advanceTimersByTimeAsync(120_000)
  expect(await test.service.view({ id: second.id })).toMatchObject({ deliveryHeld: { reason: 'waiting again' } })
  removeHold()
  await vi.advanceTimersByTimeAsync(0)
  expect(target.followup).toHaveBeenCalledTimes(2)
})

it('does not deliver a held reminder when the hold provider stops after the schedule service', async () => {
  const test = await harness()
  tests.push(test)
  const target = agentFor(test.ctx, 'stopping-target')
  test.resolve.mockResolvedValue({ agent: target })
  const remove = test.service.holdDelivery(() => 'waiting for an answer')
  await test.service.remoteCreate({
    title: 'Reminder', prompt: 'Check the list', timing: { kind: 'after', after_seconds: 1 },
    target: { kind: 'session', sessionId: target.session.id },
  })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(target.followup).not.toHaveBeenCalled()

  await test.ctx.fiber.dispose()
  remove()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(target.followup).not.toHaveBeenCalled()
})

it.each([
  { notificationFails: false, provider: 'without a notification provider' },
  { notificationFails: true, provider: 'when the notification provider fails' },
])('ends the final held occurrence $provider', async ({ notificationFails }) => {
  const record = createRRuleScheduleRecord(ScheduleId('last-held'), 'Final reminder', 'Check the boards',
    'DTSTART:20260916T000001Z\nRRULE:FREQ=DAILY;COUNT=1', Date.now() - 2_000)
  const { updatedAt: _updatedAt, ...task } = boundTask(TARGET, record)
  const tasks: ScheduleTask[] = [task]
  const notify = notificationFails ? () => { throw new Error('notification unavailable') } : undefined
  const test = await setup(tasks, () => 'waiting for a reply', notify)
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})

  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(1_000 + LIMITS.heldSkipMs)

  expect(tasks[0]).toMatchObject({ status: 'ended', record: { scheduledAt: record.scheduledAt }, updatedAt: new Date().toISOString() })
  expect(test.agent.followup).not.toHaveBeenCalled()
  if (notificationFails) {
    expect(warn).toHaveBeenCalledWith('schedule: a hold provider failed on the skip of task "last-held": Error: notification unavailable')
  }
})

it('keeps the occurrence if saving a skipped round fails after a clock rollback', async () => {
  const record = createRRuleScheduleRecord(ScheduleId('rolled-back-skip'), 'Final reminder', 'Check the boards',
    'DTSTART:20260916T000001Z\nRRULE:FREQ=DAILY;COUNT=1', Date.now() - 2_000)
  const tasks = [boundTask(TARGET, record)]
  const test = await setup(tasks, () => 'waiting for a reply')
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
  test.commit.mockImplementationOnce(async () => {
    vi.setSystemTime('2026-09-15T23:00:00Z')
    throw new Error('storage unavailable')
  })

  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(1_000 + LIMITS.heldSkipMs)

  expect(tasks[0]).toMatchObject({ status: 'active', record: { scheduledAt: record.scheduledAt } })
  expect(test.agent.followup).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledWith('schedule: admission failed for reminder "rolled-back-skip": Error: storage unavailable')
})

// Feedback 2bed4a6f: a stale view card held a 30-minute check for 5.6 hours; the list said active and the rounds vanished.
it('skips each round of a recurring task held longer than the skip wait, counts it and tells the providers', async () => {
  const record = createEveryScheduleRecord(ScheduleId('half'), 'Patrol check', 1_800, Date.now() - 1_800_000, 'Patrol')
  const tasks = [boundTask(TARGET, record)]
  const skips: ScheduleSkippedDelivery[] = []
  const test = await setup(tasks, () => 'waiting for the user to answer a view card', skip => skips.push(skip))
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.runtime.heldDelivery(ScheduleId('half'))).toEqual({ reason: 'waiting for the user to answer a view card', since: '2026-09-16T00:00:00.000Z' })
  // Under the skip wait the occurrence stays where it was.
  await vi.advanceTimersByTimeAsync(59 * 60_000)
  expect(test.commit).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(test.agent.followup).not.toHaveBeenCalled()
  expect(skips).toEqual([{ id: 'half', title: 'Patrol', sessionId: TARGET, reason: 'waiting for the user to answer a view card', heldSince: '2026-09-16T00:00:00.000Z', occurrenceAt: expect.any(String) as string, skipped: 1 }])
  expect(test.runtime.heldDelivery(ScheduleId('half'))).toMatchObject({ since: '2026-09-16T00:00:00.000Z', skipped: 1 })
  expect(Date.parse(tasks[0]!.record.scheduledAt)).toBeGreaterThan(Date.now())
  expect(tasks[0]!.status).toBe('active')
  // The next due round is skipped as well, while the hold lasts.
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(skips.map(skip => skip.skipped)).toEqual([1, 2])
  expect(test.agent.followup).not.toHaveBeenCalled()
})

it('never skips a one-shot reminder, however long it is held', async () => {
  const tasks = [due('once')]
  const skips: ScheduleSkippedDelivery[] = []
  const test = await setup(tasks, () => 'waiting for an answer', skip => skips.push(skip))
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(3 * 3_600_000)
  expect(skips).toEqual([])
  expect(tasks[0]!.status).toBe('active')
  expect(test.runtime.heldDelivery(ScheduleId('once'))?.skipped).toBeUndefined()
})

it('ends an exhausted held recurrence even without a skip observer or a stored update time', async () => {
  const id = ScheduleId('last-occurrence')
  const record = createRRuleScheduleRecord(id, 'Last patrol', 'Check the desk',
    'DTSTART:20260916T000001Z\nRRULE:FREQ=DAILY;COUNT=1', Date.now())
  const tasks = [boundTask(TARGET, record, { updatedAt: undefined })]
  const test = await setup(tasks, () => 'waiting for an answer')
  test.runtime.requestDrive()

  await vi.advanceTimersByTimeAsync(LIMITS.heldSkipMs + 1_000)
  expect(test.agent.followup).not.toHaveBeenCalled()
  expect(tasks[0]).toMatchObject({ status: 'ended', record: { scheduledAt: record.scheduledAt }, updatedAt: new Date().toISOString() })
  expect(test.runtime.heldDelivery(id)).toMatchObject({ skipped: 1 })
})

it('ignores a recheck from a hold provider after the schedule service stops', async () => {
  const test = await harness(); tests.push(test)
  await test.ctx.fiber.dispose()
  const drive = vi.spyOn(ScheduleRuntime.prototype, 'requestDrive')
  try {
    test.service.recheckHeld()

    expect(drive).not.toHaveBeenCalled()
  } finally {
    drive.mockRestore()
  }
})

it('advances other held reminders for the same Session when saving one skipped round fails', async () => {
  const blocked = createEveryScheduleRecord(ScheduleId('blocked'), 'First check', 1_800, Date.now() - 1_800_000, 'First')
  const peer = createEveryScheduleRecord(ScheduleId('peer'), 'Second check', 1_800, Date.now() - 1_800_000, 'Second')
  const tasks = [boundTask(TARGET, blocked), boundTask(TARGET, peer)]
  const skips: ScheduleSkippedDelivery[] = []
  const test = await setup(tasks, () => 'waiting for an answer', skip => skips.push(skip))
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  test.commit.mockRejectedValueOnce(new Error('the first skip could not be saved'))

  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(test.agent.followup).not.toHaveBeenCalled()
  expect(tasks[0]!.record.scheduledAt).toBe(blocked.scheduledAt)
  expect(Date.parse(tasks[1]!.record.scheduledAt)).toBeGreaterThan(Date.now())
  expect(skips.map(skip => skip.id)).toEqual([peer.id])
})

it('a released task is delivered at its next due round although its target still holds, and is held again after', async () => {
  const tasks = [due('resumed')]
  const test = await setup(tasks, () => 'waiting for an answer')
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.runtime.heldDelivery(ScheduleId('resumed'))).toBeDefined()
  test.runtime.release(ScheduleId('resumed'))
  expect(test.runtime.heldDelivery(ScheduleId('resumed'))).toBeUndefined()
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledTimes(1)
})

it('the service tells the provider whose check held a skipped round, and a resume lets the next round out', async () => {
  vi.setSystemTime('2026-09-16T00:00:00Z')
  const test = await harness({ config: { heldSkipMinutes: 5 } }); tests.push(test)
  const target = agentFor(test.ctx, 'stale-card')
  test.resolve.mockResolvedValue({ agent: target })
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
  const reason = 'waiting for the user to answer a view card'
  test.service.holdDelivery(() => reason, { onSkipped: () => { throw new Error('notification unavailable') } })
  const unreachableNotification = vi.fn()
  test.service.holdDelivery(() => { throw new Error('card state unavailable') }, { onSkipped: unreachableNotification })
  const skips: ScheduleSkippedDelivery[] = []
  test.service.holdDelivery(sessionId => (sessionId === target.session.id ? reason : undefined), { onSkipped: skip => skips.push(skip) })
  // A provider whose check holds nothing for that Session does not hear of it.
  const others: ScheduleSkippedDelivery[] = []
  test.service.holdDelivery(() => undefined, { onSkipped: skip => others.push(skip) })
  const created = await test.service.remoteCreate({
    title: 'Patrol', prompt: 'Check the boards', timing: { kind: 'every', every_seconds: 120 },
    target: { kind: 'session', sessionId: target.session.id },
  })
  await vi.advanceTimersByTimeAsync(8 * 60_000)
  expect(skips.length).toBeGreaterThan(0)
  expect(skips[0]).toMatchObject({ id: created.id, title: 'Patrol', reason, skipped: 1 })
  expect(unreachableNotification).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledWith('schedule: a hold provider failed on a skipped round: Error: notification unavailable')
  expect(others).toEqual([])
  expect(await test.service.view({ id: created.id })).toMatchObject({ status: 'active', deliveryHeld: { skipped: skips.length } })
  expect(target.followup).not.toHaveBeenCalled()
  // The person pauses and resumes the task: its next round goes out though the card is still open.
  await test.service.edit({ id: created.id, action: 'update', patch: { active: false } })
  await test.service.edit({ id: created.id, action: 'update', patch: { active: true } })
  expect(await test.service.view({ id: created.id })).not.toHaveProperty('deliveryHeld')
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  expect(target.followup).toHaveBeenCalledTimes(1)
})
