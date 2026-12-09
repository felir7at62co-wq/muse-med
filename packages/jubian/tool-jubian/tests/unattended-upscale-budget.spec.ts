import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Context } from '@deepseek-ai/cordis'
import { JubianLedger, type JubianLedgerRecord } from '@deepseek-ai/dsh-jubian'
import { createUserMessage, type ImageBlock } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq, type UserMessage } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { generationSessionBindingSchema } from '../src/generation-binding.ts'
import { GenerationWatchStore, type GenerationWatchRun } from '../src/generation-watch-store.ts'
import * as native from '../src/native.ts'
import { separateUpscaleCents, unattendedUpscaleAllowance } from '../src/unattended-upscale-budget.ts'
import { paidVideoIntent } from '../src/video-intent.ts'
import { bodyHash } from '../src/write.ts'

type Intent = ReturnType<typeof paidVideoIntent.stateSchema.parse>

it('only reads an explicit, separate yuan cap in the original episode request', () => {
  const text = '视频生成和返工累计最多100元，转高清另列最多7.50元；超过各自上限，保留成果并报告。'
  expect(separateUpscaleCents(text)).toBe(750)
  for (const unapproved of [
    '视频与高清一起最多100元。', '转高清另列最多7.50美元。', '例如转高清另列最多7.50元。',
    '要不要转高清另列最多7.50元？', '转高清另列最多7.50元，高清预算后来改成1元。',
  ]) expect(separateUpscaleCents(unapproved)).toBeUndefined()
})

function fixture(savedSession?: Session) {
  onTestFinished(() => { vi.restoreAllMocks() })
  const directory = realpathSync(tmpdir())
  const sessionId = savedSession?.id ?? SessionId('unattended-hd-ep17')
  const session = savedSession ?? Session.create(sessionId, [], { ...Session.create(sessionId).header, cwd: directory })
  const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text',
    text: '请从主会话派发一个无人值守制作任务，把《样例剧》第17集从定稿做到可交付。'
      + '剧变项目7241。只做第17集。视频生成和返工累计最多100元，转高清另列最多7.50元。' }] })
  const context = new Context()
  const pending: UserMessage[] = []
  const worker: Agent = {
    id: sessionId, session, ctx: context, options: {}, status: 'idle',
    get model(): never { throw new Error('unused model') },
    inbox: { nextStep: [], nextTurn: pending, clear: vi.fn(), append: vi.fn(), prepend: vi.fn(),
      replace: vi.fn(), remove: vi.fn(), splice: vi.fn() },
    send: vi.fn(), followup: vi.fn(), steer: vi.fn(), inject: vi.fn(), cancel: vi.fn(),
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal),
  }
  let running = true
  context.provide('sessionCoordinator', { isUnattendedProduction: (agent: Agent) => agent === worker && running })
  const payload = { episodeId: 181721, storyboardName: 'EP17-P1' }
  const path = join(directory, 'original-preview.json')
  const key = 'b'.repeat(64)
  const createdAt = '2026-12-08T00:00:00.000Z'
  const watch: GenerationWatchRun = { id: 'a'.repeat(64), sessionId, createdAt: 0, deadlineAt: 1,
    binding: generationSessionBindingSchema.parse({ version: 1, sessionId, workspaceId: 'workspace',
      authorityId: '00000000-0000-4000-8000-000000000001', membershipEpoch: '00000000-0000-4000-8000-000000000002',
      workspaceCreatedAt: createdAt, workspacePath: directory, workingDirectory: directory,
      model: { provider: 'fixture', model: 'fixture' } }),
    packs: [{ taskId: 1167821, key, previewPath: path }] }
  const watches = new GenerationWatchStore(directory)
  vi.spyOn(watches, 'listAll').mockResolvedValue([watch])
  vi.spyOn(watches, 'isRetired').mockResolvedValue(false)
  const accepted: JubianLedgerRecord = { record_id: 'accepted-record', idempotency_key: key, at: createdAt,
    method: 'storyboard_native_submit', outcome: 'accepted', script_id: 7241, quote_unit: 'CNY',
    quoted_amount: '4.80', quote_observed_at: createdAt, quote_standard_id: null, request_sha256: bodyHash(payload),
    http_status: 200, application_code: 200, response_sha256: null }
  const ledger = new JubianLedger({ root: directory })
  vi.spyOn(ledger, 'find').mockResolvedValue(accepted)
  const read = vi.spyOn(native, 'readVideoBatchPreviews').mockResolvedValue([{
    idempotency_key: key, preview_path: path, beforeTaskIds: [],
    preview: { version: 1, operation: 'prepare_storyboard_native_video', status: 'prepared', createdAt,
      payload, idempotencyKey: key, scriptId: 7241, storyboardId: 1, estimatedSubmissions: 1,
      assetSummary: { count: 0, orderedAssets: [] }, nextAction: 'submit_video' },
  }])
  vi.spyOn(native, 'paymentTarget').mockReturnValue({ projectDir: directory, scriptId: 7241, episode: 17 })
  let state = session.snapshotEvents().reduce<Intent>((prior, event) => paidVideoIntent.apply(prior, event),
    paidVideoIntent.init(session.header, session.inheritedEventCount))
  const record = (message: UserMessage) => {
    const event = session.append('user/message', message, { surfaceOp: 'append' })
    state = paidVideoIntent.apply(state, event)
    return state
  }
  const decide = (orders = [1167821], cents = 750, scope = context, caller = worker) =>
    unattendedUpscaleAllowance(scope, caller, () => state, watches, ledger, directory, 7241, cents, orders, new AbortController().signal)
  return { directory, session, sessionId, worker, pending, user, record, decide, accepted, read,
    replaceIntent: (intent: Intent) => { state = intent }, stop: () => { running = false } }
}

it('registers only the original worker’s complete, accepted watch while its exact instructions are current', async () => {
  const f = fixture()
  f.record(f.user)
  const allowance = await f.decide()
  expect(allowance?.episodeId).toBe(181721)
  expect(allowance?.authorization.reference).toBe(f.sessionId + '/' + f.user.id)
  await expect(f.decide([1167821, 1167822])).rejects.toThrow('完整原视频订单')
  await expect(f.decide([1167821], 751)).resolves.toBeUndefined()
  f.accepted.outcome = 'unknown'
  await expect(f.decide()).rejects.toThrow('完整原视频订单')
  f.stop()
  expect(() => allowance?.assertCurrent()).toThrow('授权已变化')
  await expect(f.decide()).resolves.toBeUndefined()
})

it('declines attempts without a current, single-episode authorization', async () => {
  const f = fixture()
  await expect(f.decide()).resolves.toBeUndefined()
  const original = f.record(f.user)
  await expect(f.decide(undefined, undefined, new Context())).resolves.toBeUndefined()
  f.pending.push(f.user)
  await expect(f.decide()).resolves.toBeUndefined()
  f.pending.pop()
  f.replaceIntent({ ...original, cwd: join(f.directory, 'foreign-workspace') })
  await expect(f.decide()).resolves.toBeUndefined()
  f.replaceIntent({ ...original, grantId: 'prior-grant' })
  await expect(f.decide()).resolves.toBeUndefined()
  f.replaceIntent({ ...original, grant: null })
  await expect(f.decide()).resolves.toBeUndefined()
  f.replaceIntent({ ...original, grant: { kind: 'episodes', first: 17, last: 17, pack: null,
    directory: join(f.directory, 'foreign-episode') } })
  await expect(f.decide()).resolves.toBeUndefined()

  const emptyMessage = createUserMessage({ source: { kind: 'user' }, content: [] })
  f.record(emptyMessage)
  f.replaceIntent({ ...original, messageId: emptyMessage.id, grantId: emptyMessage.id })
  await expect(f.decide()).resolves.toBeUndefined()
  expect(f.read).not.toHaveBeenCalled()
})

it('requires a current local owner input even if the model surface hides a later instruction', async () => {
  const f = fixture()
  const original = f.record(f.user)
  const allowance = await f.decide()
  expect(allowance?.authorization.text).toBe(original.latestOwnUpscaleInput?.text)
  const laterSeq = SessionSeq(f.session.seq)
  const later = f.record(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] }))
  expect(later.grant).toEqual(original.grant)
  expect(later.grantId).toBe(original.grantId)
  expect(later.latestOwnUpscaleInput).toBeNull()
  await expect(f.decide()).resolves.toBeUndefined()
  expect(() => allowance?.assertCurrent()).toThrow('授权已变化')

  f.session.append('user/message', createUserMessage({ source: { kind: 'jubian-video-selection' }, content: [] }),
    { surfaceOp: { op: 'replace', startSeq: laterSeq, endSeq: laterSeq }, sourceEventSeqs: [laterSeq] })
  expect(f.session.deriveMessages().findLast(item => item.role === 'user' && item.source.kind === 'user')?.id).toBe(f.user.id)
  const restored = fixture(Session.create(f.sessionId, f.session.snapshotEvents(), f.session.header))
  await expect(restored.decide()).resolves.toBeUndefined()

  const guest = createUserMessage({ source: { kind: 'user', rpcId: brandString<SessionRequestId>('guest'), principal: { kind: 'owner' } },
    content: f.user.content })
  const guestIntent = f.record(guest)
  expect(guestIntent.grantId).toBe(guest.id)
  expect(guestIntent.latestOwnUpscaleInput).toBeNull()
  await expect(f.decide()).resolves.toBeUndefined()

  const attachmentId = brandString<ImageBlock['attachment']['attachmentId']>('fixture-image')
  const image: ImageBlock = { type: 'image', attachment: { attachmentId,
    mediaType: 'image/png', bytes: 1, width: 1, height: 1 } }
  const withImage = createUserMessage({ source: { kind: 'user' }, content: [...f.user.content, image] })
  const mixedIntent = f.record(withImage)
  expect(mixedIntent.grantId).toBe(withImage.id)
  expect(mixedIntent.latestOwnUpscaleInput).toBeNull()
  await expect(f.decide()).resolves.toBeUndefined()

  const again = createUserMessage({ source: { kind: 'user' }, content: f.user.content })
  f.record(again)
  await expect(f.decide()).resolves.toMatchObject({ authorization: { reference: f.sessionId + '/' + again.id } })
})

it('refolds an older checkpoint from the raw Session and refuses inherited or delegated authority', async () => {
  const main = fixture()
  const before = main.record(main.user)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.sessionProjections.register(paidVideoIntent)
  const { latestOwnUpscaleInput: _newField, ...oldState } = before
  const oldCheckpoint = { [paidVideoIntent.key]: { ver: 5, seq: SessionSeq(0), val: oldState } }
  const { snapshot, checkpoint } = ctx.sessionProjections.restore(oldCheckpoint, main.session.snapshotEvents(),
    SessionLogOffset(0), main.session.header, main.session.inheritedEventCount)
  expect(snapshot.values).not.toHaveProperty(paidVideoIntent.key)
  const row = checkpoint[paidVideoIntent.key]
  expect(row).toMatchObject({ ver: paidVideoIntent.stateVersion, val: before })
  main.replaceIntent(paidVideoIntent.stateSchema.parse(row?.val))
  await expect(main.decide()).resolves.toMatchObject({ episodeId: 181721 })

  const childId = SessionId('unattended-hd-fork')
  const child = Session.create(childId, main.session.snapshotEvents(), {
    ...Session.create(childId).header, cwd: main.directory, isSeeded: true, parentSession: main.sessionId,
  }, main.session.seq)
  const inherited = fixture(child)
  await expect(inherited.decide()).resolves.toBeUndefined()

  const delegatedId = SessionId('unattended-hd-child')
  const delegated = Session.create(delegatedId, [], { ...Session.create(delegatedId).header, cwd: main.directory,
    origin: 'subagent', parentSession: main.sessionId })
  const subagent = fixture(delegated)
  subagent.record(subagent.user)
  await expect(subagent.decide()).resolves.toBeUndefined()
  const actingScope = new Context()
  actingScope.provide('sessionCoordinator', { isUnattendedProduction: () => true })
  await expect(main.decide(undefined, undefined, actingScope, inherited.worker)).rejects.toThrow('完整原视频订单')
})

it('rejects invalid order IDs and a watch whose frozen previews lack an episode', async () => {
  const f = fixture()
  f.record(f.user)
  for (const orders of [[], [0], [1167821, 1167821]]) {
    await expect(f.decide(orders)).rejects.toThrow('完整原视频订单')
  }
  expect(f.read).not.toHaveBeenCalled()
  f.read.mockResolvedValueOnce([])
  await expect(f.decide()).rejects.toThrow('完整原视频订单')
})
