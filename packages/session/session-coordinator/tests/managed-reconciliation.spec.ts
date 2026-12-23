import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, onTestFinished, vi } from 'vitest'
import { latest, routingTask } from '../src/ledger.ts'
import { setup, textResponse } from './fixture.ts'
import { managedReceiptFixture } from '../../../jubian/tool-jubian/tests/managed-receipt-fixture.ts'

async function assigned() {
  const root = await mkdtemp(join(tmpdir(), 'managed-task-'))
  const test = await setup(root, Array.from({ length: 12 }, () => textResponse('offline')))
  onTestFinished(async () => { await test.ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const main = await test.makeAgent('main', 'main-session', root)
  const say = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  main.followup(say('制作视频'))
  await main.whenIdle()
  const task = await test.service.dispatch(main, { key: 'first', title: 'video', instructions: 'produce', reason: 'fixture', cwd: root })
  for await (const tasks of test.service.watch(main.id, AbortSignal.timeout(15000))) {
    if (tasks.some(row => latest(row).status === 'needs-report')) break
  }
  await main.whenIdle()
  const worker = test.ctx.agents.get(latest(task).sessionId)!
  const request = { key: 'inspect', taskId: task.id, expectedRevision: 1, instructions: 'inspect', reason: 'fixture' }
  const run = 'b'.repeat(64)
  const enroll = (watchId = run) => {
    const callId = ToolCallId('original-' + watchId)
    worker.session.append('tool/call', { turn: 1, step: 1, name: 'jubian_storyboard', arguments: '{}', callId })
    worker.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false,
      content: [{ type: 'text', text: 'offline' }] }), meta: { [TOOL_BODY_META_KEY]: {
      generationWatchId: watchId, submission: { method: 'submit_video' },
    } } }, { surfaceOp: 'append' })
  }
  return { ...test, worker, main, request, enroll, say, run, root }
}

it.each(['succeeded', 'accepted', 'failed', 'no-task', 'no-owner', 'wrong-project', 'wrong-key', 'no-record', 'unknown'])(
  'reads only attested local watch evidence for %s', async (mode) => {
    const test = await assigned()
    const { read, ledger } = await managedReceiptFixture(test.ctx, test.worker, test.root, mode)
    const records = await ledger.records()
    const observe = vi.fn(read)
    test.ctx.provide('jubianManagedVideoReceipt', observe)
    const transport = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'))
    onTestFinished(() => { transport.mockRestore() })
    const result = routingTask(await test.service.reconcile(test.main, test.request))
    expect(observe).toHaveBeenCalledTimes(1)
    const status = ['succeeded', 'accepted', 'failed'].includes(mode) ? mode : 'unverified'
    expect(result.warnings?.join('')).toContain(status)
    expect(result.warnings?.join('')).not.toContain('fixture')
    expect(await ledger.records()).toEqual(records)
    expect(transport).not.toHaveBeenCalled()
  })

it.each(['succeeded', 'accepted', 'failed', 'unverified'] as const)('hands only a managed %s snapshot to the original Main once', async (status) => {
  const test = await assigned()
  const read = vi.fn(async () => status)
  test.ctx.provide('jubianManagedVideoReceipt', read)
  test.enroll()
  const task = await test.service.reconcile(test.main, test.request)
  const warning = routingTask(task).warnings?.join('')
  expect(read).toHaveBeenCalledTimes(1)
  expect(warning).toContain(status)
  expect(warning).not.toContain(test.run)
  expect(warning).toContain('不重投')
  await test.worker.whenIdle()
  const history = await test.ctx.sessionQuery.readSession(test.worker.id)
  const brief = history.events.find(event => event.type === 'user/message' && event.data.id === latest(task).briefId)
  expect(JSON.stringify(brief)).toContain('缺交付文件时按 blocked 汇报')
  await test.service.reconcile(test.main, test.request)
  expect(read).toHaveBeenCalledTimes(1)
})

it('discards a snapshot if the owner pauses during the read', async () => {
  const test = await assigned()
  test.enroll()
  test.ctx.provide('jubianManagedVideoReceipt', async () => {
    test.main.followup(test.say('暂停'))
    return 'succeeded' as const
  })
  const task = await test.service.reconcile(test.main, test.request)
  expect(routingTask(task).warnings?.join('')).toContain('unverified')
})

it.each(['owner', 'worker', 'reader unavailable', 'already queued owner input'] as const)(
  'does not reuse a managed receipt on %s', async (scenario) => {
    const test = await assigned()
    const { ledger } = await managedReceiptFixture(test.ctx, test.worker, test.root, 'accepted')
    const before = await ledger.records()
    const pause = test.say('保留原单，等我重新核对，不要重投。')
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const read = vi.fn(async () => {
      entered.resolve(undefined)
      await release.promise
      if (scenario === 'reader unavailable') throw new Error('fixture receipt read interrupted')
      return 'succeeded' as const
    })
    test.ctx.provide('jubianManagedVideoReceipt', read)
    const transport = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'))
    onTestFinished(() => { transport.mockRestore() })
    if (scenario === 'already queued owner input') test.main.send(pause, 'next-turn', false)
    const pending = test.service.reconcile(test.main, test.request)
    try {
      if (scenario !== 'already queued owner input') await entered.promise
      if (scenario === 'owner' || scenario === 'worker') {
        const subject = scenario === 'owner' ? test.main : test.worker
        subject.send(pause, 'next-turn', false)
        expect(subject.inbox.nextTurn.map(message => message.id)).toContain(pause.id)
      }
      release.resolve(undefined)
      if (scenario === 'worker') {
        await expect(pending).rejects.toThrow('Worker changed or became busy after reconciliation intent was saved')
      } else await pending
      const next = test.service.list(test.main.id).find(task => task.id === test.request.taskId)
      if (next === undefined) throw new Error('Original task no longer exists')
      expect(routingTask(next).warnings?.join('')).toContain('托管快照（unverified）')
      expect(routingTask(next).warnings?.join('')).not.toContain('托管快照（succeeded）')
      expect(latest(next).reconciliation?.humanMessageId).toBe(next.attempts[0]?.messageId)
      if (scenario === 'worker') {
        expect(latest(next).status).toBe('interrupted')
        const history = await test.ctx.sessionQuery.readSession(test.worker.id)
        expect(history.events.some(event => event.type === 'user/message' && event.data.id === latest(next).briefId)).toBe(false)
      }
      await test.service.reconcile(test.main, test.request)
      expect(read).toHaveBeenCalledTimes(scenario === 'already queued owner input' ? 0 : 1)
      expect(await ledger.records()).toEqual(before)
      expect(transport).not.toHaveBeenCalled()
    } finally {
      release.resolve(undefined)
    }
  },
)

it.each(['no-watch', 'multiple', 'new-input', 'foreign-main'])('does not consult a watch for %s', async (scenario) => {
  const test = await assigned()
  const read = vi.fn(async () => 'succeeded' as const)
  test.ctx.provide('jubianManagedVideoReceipt', read)
  if (scenario !== 'no-watch') test.enroll()
  if (scenario === 'multiple') test.enroll('c'.repeat(64))
  if (scenario === 'new-input') {
    test.main.followup(test.say('暂停'))
    await test.main.whenIdle()
  }
  if (scenario === 'foreign-main') {
    await expect(test.service.reconcile(test.worker, test.request)).rejects.toThrow()
  } else {
    const task = await test.service.reconcile(test.main, test.request)
    expect(JSON.stringify(routingTask(task))).not.toContain('succeeded')
  }
  expect(read).not.toHaveBeenCalled()
})
