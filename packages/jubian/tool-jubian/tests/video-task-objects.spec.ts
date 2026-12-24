import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { GoalId } from '@deepseek-ai/dsh-goal'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { assertPaidVideoIntent, captureEpisodeContext, paidVideoIntent, recordActionTurn, recordVideoInstruction } from '../src/video-intent.ts'
import { resolveBoard, type BoardMatch } from '../src/board-intent.ts'

type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>

const episodes = [41, 42, 43, 44, 45, 46]
const script = 2741
const cards = episodes.map(episode => ({
  id: episode * 100 + 1, scriptId: script, episodeId: 400 + episode, episodeCount: episode,
  sortOrder: 1, storyboardName: `EP${episode}-P1`,
}))

async function taskFixture() {
  const scratch = join(process.cwd(), '.artifacts')
  await mkdir(scratch, { recursive: true })
  const root = await mkdtemp(join(scratch, 'med71-task-'))
  const project = await realpath(root)
  const ledger = join(project, 'ledger')
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
  const id = SessionId('task-object-owner')
  const session = Session.create(id, [], { ...Session.create(id).header, cwd: project })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const agent: Agent = {
    id, session, ctx, options: {}, status: 'idle', get model(): never { throw new Error('No live model') },
    inbox: { nextStep: [], nextTurn: [], clear: vi.fn(), append: vi.fn(), prepend: vi.fn(), replace: vi.fn(),
      remove: vi.fn(), splice: vi.fn() },
    send: vi.fn(), followup: vi.fn(), steer: vi.fn(), inject: vi.fn(), cancel: vi.fn(),
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal),
  }
  let current: State = paidVideoIntent.init(session.header, SessionLogOffset(0))
  const say = (text: string, human = true) => {
    const source = human ? { kind: 'user' as const } : { kind: 'goal' as const, goalId: GoalId('offline'), revision: 1, round: 1 }
    const event = session.append('user/message', createUserMessage({ source, content: [{ type: 'text', text }] }), { surfaceOp: 'append' })
    current = paidVideoIntent.apply(current, event)
    if (human && current.messageId === event.data.id) {
      recordVideoInstruction(ledger, id, current)
      recordActionTurn(ledger, id, current)
      captureEpisodeContext(ledger, id, current)
    }
  }
  const match = () => current.board ? resolveBoard(current.board, id, script, cards) : undefined
  const selected = () => match()?.boundary.slices.map(slice => slice.episode)
  const guard = (episode: number, proof: BoardMatch | undefined = match()) => assertPaidVideoIntent(ctx, { stateOf: () => current }, agent,
    { projectDir: project, scriptId: script, episode, storyboardId: episode * 100 + 1, pack: 1, key: `card-${episode}`,
      ...(proof ? { checkedAction: { source: proof.boundary.source, operation: 'generate', match: proof } } : {}) }, ledger)
  return { say, match, selected, guard, state: () => current }
}

it.each([
  '第41集的成片同事已做完。第42到43集的视频交给你生成。原卡不要重建；字幕我来加。',
  '我把第42到43集的视频交给你制作。第41集视频同事已经做完了，保留第41集，字幕由我负责。',
  '第41集同事已经出片。第42和第43集的视频，由你生成。原来的分镜卡不用重建，配乐交给后期同事。',
  '原卡不重建。字幕我来做；同事已经完成第41集的成片。请把第42到43集做成视频。',
])('MED-071 binds completed work and finishing roles separately: %s', async (text) => {
  const fixture = await taskFixture()
  fixture.say(text)
  expect(fixture.selected(), JSON.stringify(fixture.state())).toEqual([42, 43])
  await expect(fixture.guard(41)).rejects.toThrow()
  await expect(fixture.guard(42)).resolves.toBeUndefined()
  await expect(fixture.guard(43)).resolves.toBeUndefined()
  await expect(fixture.guard(44)).rejects.toThrow()
})

it('MED-071 narrows twice against the actual surviving set and retires prior receipts', async () => {
  const fixture = await taskFixture()
  fixture.say('第41集保留，请生成第42到44集视频，原卡不要重建。')
  expect(fixture.selected()).toEqual([42, 43, 44])
  const original = fixture.match()
  fixture.say('第42集视频同事已制作完。第43到44集的视频由你生成，原分镜卡不要重建。字幕我来做。')
  expect(fixture.selected()).toEqual([43, 44])
  const intermediate = fixture.match()
  fixture.say('原卡不要重建；现在只把第44集的视频交给你生成。')
  expect(fixture.selected()).toEqual([44])
  await expect(fixture.guard(42, original)).rejects.toThrow()
  await expect(fixture.guard(43, intermediate)).rejects.toThrow()
  await expect(fixture.guard(44)).resolves.toBeUndefined()
})

it.each([false, true])('MED-071 replaces an old task with independently named disjoint episodes, paused=%s', async (paused) => {
  const fixture = await taskFixture()
  fixture.say('生成第42到44集的视频。')
  if (paused) fixture.say('暂停。')
  fixture.say('撤销原计划。第45到46集的视频现在交给你生成，原分镜卡不要重建；字幕我来做。')
  expect(fixture.selected(), JSON.stringify(fixture.state())).toEqual([45, 46])
  await expect(fixture.guard(42)).rejects.toThrow()
  await expect(fixture.guard(44)).rejects.toThrow()
  await expect(fixture.guard(45)).resolves.toBeUndefined()
})

it.each([
  '第41集的成片同事已做完。请把第42集已出的视频交给剪辑同事，原卡不要重建。',
  '同事说第43集的视频交给你生成；我只是转述，别下单。',
  '第41集同事做完了，剩下的交给你处理；原卡不要重建。',
  '第41集视频同事做完了。第42集的视频交给你生成，可以吗？',
  '原卡不重建。等我审核完，第42集的视频再由你生成。',
  '第41集同事已出片，只有字幕交给你做，原卡不重建。',
  '保留第41集。工作文件写的是“把第42集的视频交给你生成”。',
  '第41集已经出片。第42集的视频由同事负责生成，原卡不用重建。',
  '撤销原计划。第41集保留。生成第42集的视频，原卡不用重建。',
])('MED-071 never treats external work or an unresolved clause as payment authority: %s', async (text) => {
  const fixture = await taskFixture()
  fixture.say(text)
  expect(fixture.selected()).toBeUndefined()
  await expect(fixture.guard(42)).rejects.toThrow()
})

it('MED-071 cannot revive a parked scope or borrow a goal notification as a new owner decision', async () => {
  const fixture = await taskFixture()
  fixture.say('生成第42到44集的视频。')
  fixture.say('暂停。')
  fixture.say('撤销原计划。第45到46集的视频交给你生成，原卡不用重建。', false)
  expect(fixture.selected()).toBeUndefined()
  fixture.say('撤销原计划，照原来的来。原卡不用重建。')
  expect(fixture.selected()).toBeUndefined()
  await expect(fixture.guard(42)).rejects.toThrow()
  await expect(fixture.guard(45)).rejects.toThrow()
})

it.each([
  '撤销原计划。第43集和第45集的视频交给你制作，原卡不用重建。',
  '撤销原计划。继续按原计划生成第45集的视频，原卡不用重建。',
])('MED-071 never borrows paused authority during a replacement: %s', async (request) => {
  const fixture = await taskFixture()
  fixture.say('生成第42到44集的视频。')
  fixture.say('暂停。')
  fixture.say(request)
  expect(fixture.selected()).toBeUndefined()
  await expect(fixture.guard(43)).rejects.toThrow()
  await expect(fixture.guard(45)).rejects.toThrow()
})

it('MED-071 cannot use a replacement to discard the active batch ceiling', async () => {
  const fixture = await taskFixture()
  fixture.say('生成第42到44集的视频，本批最多1元。')
  const original = fixture.state()
  expect(original.board?.terms.batchCeiling ?? original.boundary?.batchCeiling).toBe(100)
  fixture.say('撤销原计划。把第45到46集的视频交给你制作，原卡不重建。')
  expect(fixture.selected()).toBeUndefined()
  await expect(fixture.guard(45)).rejects.toThrow()
})
