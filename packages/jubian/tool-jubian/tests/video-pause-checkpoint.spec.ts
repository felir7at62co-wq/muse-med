import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionLogOffset, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionProjections, { type ProjectionCheckpoint } from '@deepseek-ai/dsh-session-projection'
import { snapshotJsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-working-directory'
import { assert, expect, it, onTestFinished } from 'vitest'
import { actionState, paidVideoIntent } from '../src/video-intent.ts'

const pair = '把第8集的两包都生成视频。'
const single = '请生成第8集第2包视频。'
const batch = '请生成第12到14集视频。'
const hold = '暂时都别做视频，等我说。'
const resume = '第13集按原计划生成视频吧。'

async function task() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  const intent = await ctx.sessionProjections.register(paidVideoIntent)
  const session = ctx.sessions.create(undefined, { meta: { cwd: tmpdir() } })
  const events: SessionEvent[] = []
  ctx.on('session/event', (owner, event) => {
    if (owner === session) events.push(event)
  })
  const say = (text: string) => session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' }).data.id
  let saved: ProjectionCheckpoint = {}
  let offset = 0
  function checkpoint() {
    const rows = snapshotJsonValue(ctx.sessionProjections.checkpoint(session))
    assert.isDefined(rows)
    const restore = (prior: ProjectionCheckpoint, start: number) => ctx.sessionProjections.restore(
      prior, events.slice(start), SessionLogOffset(start), session.header, session.inheritedEventCount,
    ).checkpoint
    expect(rows).toStrictEqual(restore({}, 0))
    expect(rows).toStrictEqual(restore(saved, offset))
    saved = rows
    offset = events.length
    const current = intent.stateOf(session)
    expect(rows[paidVideoIntent.key]).toStrictEqual({ ver: paidVideoIntent.stateVersion, seq: offset - 1, val: current })
    return current
  }
  return { session, say, checkpoint }
}

it.each([[pair], [single], [single, '先暂停。']])('stores whole stop %# after %s without a pack exception', async (...inputs) => {
  const { say, checkpoint } = await task()
  for (const text of inputs) say(text)
  if (inputs.length > 1) expect(checkpoint().parkedPack?.pack).toBe(2)
  const stop = say('全部暂停。')
  const paused = checkpoint()
  expect(paused).toMatchObject({ interrupted: true, grant: null, grantId: null, parkedEpisodes: [8],
    stoppedOrder: { source: stop, episodes: [8] }, scopeNote: { kind: 'paused', source: stop } })
  expect(paused).not.toHaveProperty('parkedPack')
  for (const text of ['现在进度怎样？', '继续吧。']) {
    say(text)
    const current = checkpoint()
    expect(current.interrupted).toBe(true)
    expect(current.stoppedOrder).toEqual(paused.stoppedOrder)
    expect(current.board?.mode).not.toBe('execute')
    expect(actionState(current).grant).toBeNull()
  }
})

it('retains a narrowed pack through a pause, then binds only the new pack to its own instruction', async () => {
  const { say, checkpoint } = await task()
  const source = say('生成第8集')
  const selection = say('只生成第8集P1')
  const pause = say('暂停')
  expect(checkpoint().parkedPack).toEqual({ pack: 1, source, selection })
  const fresh = say('生成第8集P2')
  const next = checkpoint()
  expect(next).not.toHaveProperty('parkedPack')
  expect(next).not.toHaveProperty('stoppedOrder')
  expect(next.scopeNote).toEqual({ kind: 'paused', source: pause })
  expect(next.grantId).toBe(fresh)
  expect(actionState(next).grant).toMatchObject({ first: 8, last: 8, pack: 2 })
})

it.each([
  { first: batch, stop: hold, order: resume, episode: 13, held: [12, 14] },
  { first: '第8到第10集的视频都交给你生成。', stop: '全部暂停。', order: '其他集继续停着，请你只生成第9集视频。', episode: 9, held: [8, 10] },
  { first: '先做前三集。', stop: '暂停。', order: '第4集P1按分镜生成视频。', episode: 4, held: [] },
])('keeps only the explicit replacement across checkpoints: $order', async ({ first, stop, order, episode, held }) => {
  const { say, checkpoint } = await task()
  const source = say(first)
  say(stop)
  say('进度如何？')
  expect(actionState(checkpoint()).grant).toBeNull()
  const fresh = say(order)
  const next = checkpoint()
  expect(next).not.toHaveProperty('stoppedOrder')
  expect(next).not.toHaveProperty('scopeNote')
  expect(next.excluded).toEqual(held)
  expect(next.boundary?.choiceRound).toBe(source)
  expect(actionState(next).grant).toMatchObject({ only: [episode], actionOnly: true, packOrderId: fresh })
})

it('does not reinstate a stopped board when an independent order starts', async () => {
  const { say, checkpoint } = await task()
  say(pair)
  say('全部暂停。')
  const fresh = say('请生成第9集第1包视频。')
  const next = checkpoint()
  expect(next).not.toHaveProperty('stoppedOrder')
  expect(next).not.toHaveProperty('scopeNote')
  expect(next.board).toMatchObject({ source: fresh, mode: 'execute',
    objects: { points: [{ unit: 'episode', values: [9] }, { unit: 'pack', values: [1] }] } })
})

it('closes review turns without losing the project cap or reviving payment during a progress turn', async () => {
  const { session, say, checkpoint } = await task()
  const source = say('生成第8集视频，本项目预算最多0.20元。')
  session.append('turn/start', { turn: 1 })
  const stop = say('全部暂停。')
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(checkpoint()).not.toHaveProperty('reviewTurn')
  session.append('turn/start', { turn: 2 })
  expect(checkpoint().reviewTurn).toBe(2)
  say('进度如何？')
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  const paused = checkpoint()
  expect(paused).not.toHaveProperty('reviewCalls')
  expect(paused).not.toHaveProperty('reviewTurn')
  expect(paused.stoppedOrder?.source).toBe(stop)
  expect(paused.projectCeilings).toMatchObject([{ source, cents: 20 }])
  expect(actionState(paused).grant).toBeNull()
})

it.each(['paused', 'resumed'])('drops superseded settings without authorizing a %s plan', async (phase) => {
  const { session, say, checkpoint } = await task()
  say(batch)
  say(hold)
  if (phase === 'resumed') say(resume)
  const selection = { modelId: 'local', modelName: 'local', platformId: 'local', standardId: 1,
    key: '1:480p', resolution: '480p', revision: 1, genTypes: [], ratios: [], maxDurationSeconds: null }
  session.append('jubian/video-selection', { menuSession: session.id, selection })
  const changed = checkpoint()
  expect(changed.menuSetting).toEqual({ modelId: 'local', resolution: '480p' })
  expect(changed.interrupted).toBe(true)
  expect(actionState(changed).grant).toBeNull()
  expect(changed).not.toHaveProperty('boundary')
  expect(changed).not.toHaveProperty('planRound')
  if (phase === 'paused') {
    expect(changed.stoppedOrder?.episodes).toEqual([12, 13, 14])
    session.append('working-directory/change', { cwd: join(tmpdir(), 'another-project') })
    const moved = checkpoint()
    expect(moved).not.toHaveProperty('menuSetting')
    expect(moved).not.toHaveProperty('stoppedOrder')
    expect(actionState(moved).grant).toBeNull()
  } else {
    session.append('jubian/video-selection', { selection: { ...selection, revision: 2 } })
    const automatic = checkpoint()
    expect(automatic).not.toHaveProperty('menuSetting')
    expect(actionState(automatic).grant).toBeNull()
  }
})
