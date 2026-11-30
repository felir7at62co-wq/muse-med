/** A target Session that cannot take a reminder now keeps a timed delivery back without losing it. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ScheduleRuntime } from '../src/runtime.ts'
import type { ScheduleHoldCheck } from '../src/types.ts'
import { createAtScheduleRecord, createEveryScheduleRecord, ScheduleId } from '../src/domain.ts'
import type { ScheduleTask } from '../src/storage.ts'
import { agentFor, boundTask, harness } from './harness.ts'

const tests: Awaited<ReturnType<typeof harness>>[] = []
const runtimes: ScheduleRuntime[] = []
const TARGET = SessionId('waiting-for-an-answer')
const LIMITS = { retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000, heldRecheckMs: 60_000, localTimeZone: 'UTC' }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-16T00:00:00Z')) })
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map(runtime => runtime.dispose()))
  await Promise.all(tests.splice(0).map(test => test.ctx.fiber.dispose()))
  vi.useRealTimers()
})

async function setup(tasks: ScheduleTask[], holdOf: ScheduleHoldCheck) {
  const test = await harness(); tests.push(test)
  const agent = agentFor(test.ctx)
  test.resolve.mockResolvedValue({ agent })
  const commit = vi.fn(async (task: ScheduleTask) => {
    tasks[tasks.findIndex(current => current.record.id === task.record.id)] = task
  })
  const changed = vi.fn<() => void>()
  const runtime = new ScheduleRuntime(test.ctx, () => tasks, work => work(), commit, changed, LIMITS, test.resolveAgent, holdOf)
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
