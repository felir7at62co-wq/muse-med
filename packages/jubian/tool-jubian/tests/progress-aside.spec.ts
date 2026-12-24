import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SESSION_FORMAT_VERSION, Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, onTestFinished } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { progressAside } from '../src/progress-aside.ts'
import { assertPaidVideoIntent, captureEpisodeContext, paidVideoIntent, recordVideoInstruction } from '../src/video-intent.ts'

const order = '请生成第3集的视频，预算上限100元。'
const batch = '第11集和第12集都请你按剧本生成视频。'
const inquiry = '刚那一包有回片了没？'
const resume = '明白了，余下的照之前分的工接着做吧。'
const preserved = '同事做完的第10集保留。第11和12集的卡也已经建好了，不用再建，沿用这些卡给我生成第11和12集的视频。'
const otherGroup = '第15和16集，保留同事已经做好的成片。'
const currentGroup = '请生成第17、18集的视频。'

it.each([
  currentGroup + otherGroup, otherGroup + currentGroup,
  '这4集前一半交了。第15到16集的成片不要改。' + currentGroup,
  currentGroup + '另两集15和16已有别人的版本，不要动。',
  '第15和16集都由同事完成，保留他们的版本。' + currentGroup,
])('binds the completed group independently of the new work in %s', (text) => {
  const state = conversation()(text)
  expect(state.excluded).toEqual([15, 16])
  expect(state.board?.mode).toBe('execute')
  expect(state.board?.objects.points.filter(point => !point.negative).flatMap(point => point.values)).toEqual([17, 18])
})

it.each([
  currentGroup + otherGroup.replace('16', '17'),
  '这4集后一半交了。第15到16集的成片不要改。' + currentGroup,
  currentGroup + '另三集15和16已有别人的版本，不要动。',
  otherGroup + '请同事生成第17、18集的视频。',
  otherGroup + '第17、18集的视频已经生成。',
  otherGroup + '第17、18集的视频生成了吗？',
  otherGroup + '等我确认再生成第17、18集的视频。',
  otherGroup + currentGroup + '全停，等我确认。',
])('does not turn a conflicting or inactive group into a new assignment in %s', (text) => {
  const state = conversation()(text)
  expect(state.board?.mode).not.toBe('execute')
  expect(state.boundary).toBeUndefined()
  expect(state.grant).toBeFalsy()
})

const sequence = '第61到第63集的视频都交给你生成。'
const revision = '改一下范围，现在只生成第62集的视频，第61和63集剩下的都不要做。'

const standingOrder = '请按剧本生成第5到6集视频。'
const standingTask = '余下的照先前约定的继续做吧。'

it.each([
  '剩下的按之前定的做就行。', '照原计划制作。片尾我自己来。', '沿用前面定的制作范围接着做。',
  standingTask, '配乐由我负责。按上次约定的接着做。', '按照之前排好的制作范围继续推进。',
])('keeps the same live assignment and original project for %s', (text) => {
  const send = conversation()
  send('只准备这批卡的预览，暂时不提交。')
  const assigned = send(standingOrder)
  expect(assigned.boundary?.slices.map(row => row.episode)).toEqual([5, 6])
  expect(send(text)).toEqual({ ...assigned, requireOriginalProject: true })
})

it.each([
  '先暂停，后面先别生成。', '后面的生成交给同事。', '现在只要报价。', '先换到另一个项目。',
  '改成只生成第6集。', '之后只做女主出镜的分镜。', '预算改成一元。', '把第二包换成别的卡。',
])('does not restore the earlier assignment after %s', (change) => {
  const send = conversation()
  const assigned = send(standingOrder)
  send(change)
  expect(send(standingTask).boundary?.source).not.toBe(assigned.messageId)
})

it.each([
  '照原计划制作，先等我同意。', '剩下的按之前定的做就行，但不要第六集。', '照原计划重新制作。',
  '照原计划制作。后面我自己生成视频。', '沿用前面定的制作范围接着做，价格先改一下。',
  '换成新项目，照原计划制作。', '“照原计划制作”是什么意思？', '照原计划制作，先别提交。',
])('does not discard a changed object or an unaccounted clause: %s', (text) => {
  const send = conversation()
  const assigned = send(standingOrder)
  expect(send(text).boundary?.source).not.toBe(assigned.messageId)
})

it('keeps completed episodes outside the assigned batch across status and continuation', () => {
  const send = conversation()
  const assigned = send(preserved)
  expect(assigned.excluded).toEqual([10])
  expect(assigned.board?.objects.points.filter(point => !point.negative).flatMap(point => point.values)).toEqual([11, 12])
  for (const text of [inquiry, resume]) {
    const after = send(text)
    expect(after.board).toEqual(assigned.board)
    expect(after.excluded).toEqual([10])
    expect(after.requireOriginalProject).toBe(true)
  }
})

it('keeps only a surviving episode when the rest of the live range is explicitly withdrawn', () => {
  const send = conversation()
  const initial = send(sequence)
  for (const text of [revision, inquiry, resume]) {
    const after = send(text)
    expect(after.boundary?.slices.map(row => row.episode)).toEqual([62])
    expect(after.excluded).toEqual([61, 63])
    expect(after.scopeSourceId).toBe(initial.messageId)
    expect(after.requireOriginalProject).toBe(true)
  }
})

it.each([
  preserved.replace('第10集', '第11集'), preserved.replace('第11和12集的卡', '第12和13集的卡'),
  preserved.replace('给我生成', '让同事生成'), preserved.replace('给我生成', '别生成'),
  preserved.replace('给我生成', '等我看完再生成'), preserved.replace('不用再建', '先不要做'),
])('does not infer a new assignment from mismatched or conditional facts in %s', (text) => {
  const state = conversation()(text)
  expect(state.board?.mode).not.toBe('execute')
  expect(state.boundary).toBeUndefined()
})

it.each([
  revision.replace('第62集', '第64集'), revision.replace('第61和63集', '第61和62集'),
  revision.replace('第61和63集', '第61集'), revision.replace('现在只生成', '等我确认再生成'),
  revision + '全停，等我通知。',
])('does not accept incomplete or gated changes as a clean partition in %s', (text) => {
  const send = conversation()
  send(sequence)
  const state = send(text)
  expect(state.boundary).toBeUndefined()
  expect(state.board?.mode).not.toBe('execute')
})

it.each([inquiry, resume])('does not bind %s to an incomplete or stale assignment', (text) => {
  const original = conversation()(batch)
  expect(original.planRound).toBeDefined()
  const event = Session.create(SessionId('unbound')).append('user/message', user(text), { surfaceOp: 'append' })
  for (const change of [
    { cwd: null }, { menuOwner: undefined }, { planRound: undefined }, { grantId: 'previous' },
    { clarify: true }, { pausedBudget: true }, { previewApproval: true }, { interrupted: true },
  ]) {
    const previous = paidVideoIntent.stateSchema.parse({ ...original, ...change })
    const next = paidVideoIntent.apply(previous, event)
    expect(next.boundary?.source).not.toBe(original.messageId)
    expect(next.requireOriginalProject).not.toBe(true)
  }
})

it.each([[inquiry], [resume], [inquiry, resume], ['这一包有结果了吗？', '剩下的按原计划继续做吧。']])(
  'retains only the same active plan for %s', (...turns) => {
    const send = conversation()
    const original = send(batch)
    expect(original.boundary).toBeDefined()
    for (const text of turns) {
      const state = send(text)
      expect(state.boundary).toEqual(original.boundary)
      expect(state.grantId).toBe(original.grantId)
      expect(state.messageId).toBe(original.messageId)
      expect(state.requireOriginalProject).toBe(true)
    }
  })

it.each([inquiry, resume])('creates no authority for %s', (text) => {
  const send = conversation()
  expect(send(text).boundary).toBeUndefined()
  send(batch)
  send('先搁一下，接下来一单也别再发了。')
  for (const followup of [text, '继续']) {
    const state = send(followup)
    expect(state.boundary).toBeUndefined()
    expect(state.grant).toBeNull()
  }
})

it.each([
  '刚那一包有回片了没？只问进度，不要做。', '等我看完再做。', '后面交给同事做。',
  '余下的照之前分的工接着做吧，但先不要交。', '如果没问题，余下的照之前分的工接着做吧。',
  '把报价改成每包三元，余下的照之前分的工接着做吧。', '先换到其他项目，余下的照之前分的工接着做吧。',
])('does not carry the earlier plan across %s', (text) => {
  const send = conversation()
  const original = send(batch)
  expect(original.boundary).toBeDefined()
  expect(send(text).boundary?.source).not.toBe(original.messageId)
  expect(send(inquiry).boundary?.source).not.toBe(original.messageId)
  expect(send(resume).boundary?.source).not.toBe(original.messageId)
})
const user = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

function acceptedTask(options: { inventory?: boolean; owner?: string; replayed?: boolean; step?: number } = {}) {
  const id = SessionId('progress-owner')
  const cwd = join(tmpdir(), 'offline-progress')
  const session = Session.create(id, undefined, { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false, cwd })
  let state: ReturnType<typeof paidVideoIntent.apply> = paidVideoIntent.init(session.header, session.inheritedEventCount)
  const say = (text: string) => {
    state = paidVideoIntent.apply(state, session.append('user/message', user(text), { surfaceOp: 'append' }))
    return state
  }
  say('只准备这批卡的预览，暂时不提交。')
  state = paidVideoIntent.apply(state, session.append('turn/start', { turn: 2 }))
  const assigned = say(options.inventory ? '把第26集所有分镜生成视频。' : standingOrder)
  const callId = ToolCallId('submit-first')
  const submission = { method: 'submit_video', idempotency_key: 'a'.repeat(64), preview_path: join(cwd, 'first.json') }
  const actions = { operation: options.inventory ? 'fill_missing' : 'generate' }
  state = paidVideoIntent.apply(state, session.append('tool/call', { turn: 2, step: 1, callId, name: 'jubian_storyboard',
    arguments: JSON.stringify({ ...submission, actions }) }))
  const binding = { version: 1, authorityId: '19cb8296-14cf-4a25-b872-aba034fe80ab', workspaceId: 'local', workspaceCreatedAt: '1',
    workspacePath: cwd, membershipEpoch: '7ab52179-d9eb-4977-9d84-c245feadd47e', sessionId: options.owner ?? id,
    workingDirectory: cwd, model: { provider: 'mock', model: 'mock' } }
  const receipt = { ...submission, generation_watch_id: 'test-watch', status: 'submitted', outcome: 'accepted', task_id: 1,
    put_outcome: 'accepted', response_sha256: 'b'.repeat(64), put_sent: true, replayed: !!options.replayed, put_ambiguous: false }
  const message = createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text: JSON.stringify(receipt) }] })
  state = paidVideoIntent.apply(state, session.append('tool/result', { turn: 2, step: options.step ?? 1, message,
    meta: { [TOOL_BODY_META_KEY]: { generationWatchId: receipt.generation_watch_id, binding, submission } } }, { surfaceOp: 'append' }))
  state = paidVideoIntent.apply(state, session.append('turn/end', { turn: 2, reason: { kind: 'completed' } }))
  state = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  return { assigned, say }
}

it.each([
  '进度如何？按原计划继续制作。', '看看进度，手里的活不用停。', '你手上的事照旧推进，做到哪了？',
  '忙你的，我想知道现在做到第几集啦。', '不用等我说继续，照之前的任务做。', '按原来的来，你出片后我审。',
  '你做到哪儿了，顺带告诉我一下。',
])('preserves only the original assignment after an active receipt: %s', (text) => {
  const { assigned, say } = acceptedTask()
  const after = say(text)
  expect(after.messageId).toBe(assigned.messageId)
  expect(after.grantId).toBe(assigned.grantId)
  expect(after.boundary?.slices.map(row => row.episode)).toEqual([5, 6])
  expect(after.requireOriginalProject).toBe(true)
})

it.each(['能看到第一包了吗？', '我问的是做到哪了，没让你改计划。'])('keeps the original assignment as inventory only: %s', (text) => {
  const { assigned, say } = acceptedTask({ inventory: true })
  const after = say(text)
  expect(after.board?.terms.missing).toBe(true)
  expect(after.board).toEqual(assigned.board)
  expect(after.boundary).toBeUndefined()
  expect(after.grant).toBeNull()
})

it.each([{ owner: 'other' }, { replayed: true }, { step: 2 }])('requires an active receipt in the same task and step: %j', (options) => {
  const { assigned, say } = acceptedTask(options)
  expect(say('进度如何？按原计划继续制作。').grantId).not.toBe(assigned.grantId)
})

it.each([
  '你做到哪儿了，只告诉我一下。', '仅告诉我一下，你做到哪了？', '只汇报当前进度。', '你做到哪了，只告诉我进度。',
  '先暂停，问下进度。', '剩下的换人做。', '费用改成一分钱，等我确认。', '先换项目，后面的不要做。',
  '按原来的来，你出片前我审。', '不用等我说继续，先不要做。', '他说：“进度如何？按原计划继续制作。”只转述。',
])('does not carry the original assignment across a restriction: %s', (text) => {
  const { assigned, say } = acceptedTask()
  expect(say(text).grantId).not.toBe(assigned.grantId)
  const after = say('进度如何？按原计划继续制作。')
  expect(after.boundary).toBeUndefined()
  expect(after.board?.mode).not.toBe('execute')
  expect(after.grant).toBeNull()
})

function conversation() {
  const id = SessionId('progress-aside')
  const session = Session.create(id, undefined, { id, version: SESSION_FORMAT_VERSION, createdAt: 0,
    isSeeded: false, cwd: join(tmpdir(), 'offline-progress') })
  let state: ReturnType<typeof paidVideoIntent.apply> = paidVideoIntent.init(session.header, session.inheritedEventCount)
  return (text: string) => {
    const event = session.append('user/message', user(text), { surfaceOp: 'append' })
    state = paidVideoIntent.apply(state, event)
    return state
  }
}

it.each(['.', '…', '~'])('MED-330 checks report limits on each observation fragment: %s', (separator) => {
  const say = conversation()
  const active = say(standingOrder)
  expect(active.boundary?.slices.map(row => row.episode)).toEqual([5, 6])
  const limited = say('你做到哪儿了' + separator + '只告诉我进度。')
  expect(limited.grantId).toBeNull()
  expect(limited.boundary).toBeUndefined()
})

it.each(['，', '：', '、', '？', '；', '\n'])('MED-330 treats only a report as a limit across %j', (separator) => {
  const say = conversation()
  const active = say(standingOrder)
  expect(active.boundary?.slices.map(row => row.episode)).toEqual([5, 6])
  const limited = say('你做到哪儿了' + separator + '只告诉我一下。')
  expect(limited.grantId).toBeNull()
  expect(limited.boundary).toBeUndefined()
  expect(say('进度如何？按原计划继续制作。').boundary).toBeUndefined()
})

it.each([
  '我只是问进度，没让你改计划。', '我问的是做到哪了，没让你改计划。',
  '进度如何？按原计划继续制作。还有几包没做完？', '你手上的事照常推进。就问一下进度，顺带告诉我一下。',
  '不用等我说继续，进度怎么样？照之前的任务做。', '进度如何？按原来的来，你出片后我审。',
])('MED-330 keeps the assigned work before any submission: %s', (text) => {
  const say = conversation()
  const active = say(standingOrder)
  const observed = say(text)
  expect(observed.grantId).toBe(active.grantId)
  expect(observed.messageId).toBe(active.messageId)
  expect(observed.boundary?.slices.map(row => row.episode)).toEqual([5, 6])
})

it.each([
  '暂停等我通知。', '其余改由同事制作。', '撤回这个任务。', '先换到另一个项目。',
  '只做预览。', '改为限额0.01元，等我确认。', '我出片你审。', '先让我审完再生成。',
  '等我确认以后再制作。', '不明的另外一项。', '你只告诉我一下。', '不用等我说继续先停下再继续。',
])('MED-330 accounts for the final clause: %s', (part) => {
  const say = conversation()
  const active = say(standingOrder)
  const changed = say('进度如何？按原计划继续制作。' + part)
  expect(changed.messageId).not.toBe(active.messageId)
  expect(changed.boundary?.source).not.toBe(active.messageId)
})

it('MED-330 never gives an idle or paused task new work and never widens inventory', () => {
  const say = conversation()
  const aside = '进度如何？按原计划继续制作。'
  say('只准备这批卡的预览，暂时不提交。')
  expect(say(aside).boundary).toBeUndefined()
  const inventory = say('把第26集所有分镜生成视频。')
  expect(inventory.board?.terms.missing).toBe(true)
  const read = say('能看到第一包了吗？')
  expect(read.board).toEqual(inventory.board)
  expect(read.grant).toBeNull()
  say('先暂停，等我确认。')
  const stopped = say('你做到哪儿了：只告诉我一下。')
  expect(stopped.board?.mode).not.toBe('execute')
  expect(stopped.grant).toBeNull()
  expect(say(aside).board?.mode).not.toBe('execute')
})

it.each([
  '现在进度如何？', '我想知道你那边忙得怎么样了？', '做到第几张了，剩下几张还没做？',
  '完成了几个分镜，还剩几个包？', '目前完成到百分之多少了？', '第八集现在进展到哪个环节了？',
  '先问下进度，还得等多久才出片呀？', '预计完成时间是什么时候？', '剩余时间呢？',
  '我还要等多久才能看到成片？', '你这边还需要多长时间才能全部做完？', '估计几点能搞定？',
  '到现在为止总共花了多少钱？', '目前的费用是多少？', '已经产生了多少费用？', '现在一共扣了多少钱？',
  '当前进度和预计剩余时长？', '告诉我进度、还需多久以及到目前为止累计用了多少钱。',
  '现在做到哪了还得多久？', '不打断你，我只是问问，进展如何，当前实际花费多少？',
  '第3集第2张的进度呢？', '第二张生成完了吗？预计还要多久？', '剩下几张没做？还差多少能完成？',
  '我想知道当前进度和已经花掉的钱', '任务进度和当前费用能告诉我吗？', '现在做完还需要多久？',
  '第二张现在怎么样了？', '目前进度和费用分别是多少？',
])('preserves only the existing state for %s', (question) => {
  const say = conversation()
  expect(say(question)).toMatchObject({ grant: null, grantId: null, messageId: null, human: false })
  const active = say(order)
  expect(active.grant).toMatchObject({ kind: 'episodes', first: 3, last: 3, maxCents: 10000 })
  expect(say(question)).toBe(active)
  const paused = say('先停一下。')
  expect(paused).toMatchObject({ interrupted: true, grant: null })
  expect(say(question)).toBe(paused)
})

it.each([
  '暂停一下，报个进度', '进度如何？先别做了', '别再扣钱了，刚才花了多少？', '还要多久？等我确认再继续。',
  '进度怎么样，撤销刚才的委托', '我没让你做，进度呢', '进度如何？继续做第4集。', '进度如何？接着做。',
  '我只想知道进度，其余的交给我做', '现在费用多少？后面转给同事。', '当前进度和把费用改成80元',
  '当前费用是多少？预算加到200元。', '还要多久？只做第一张。', '进度呢？换到另一个项目。',
  '现在进度如何？再生成两张', '还得多久才能做完，把原任务改成只预览', '进度、费用超过50就停。',
  '进度如何？剩下几张都做完', '第2张继续做，当前花费是多少？', '帮我生成，现在进度如何？',
  '当前花费控制在50元', '还剩几张？先给我看看。', '我只问进度，不授权你提交。',
])('leaves non-observational clauses to the normal instruction rules: %s', (text) => {
  const say = conversation()
  const active = say(order)
  expect(progressAside(text.normalize('NFKC'))).toBe(false)
  expect(say(text)).not.toBe(active)
})

it.each(['立即跟我说说目前进度如何。', '尽快反馈当前制作进度。', '先给我汇报下这会儿的进展怎么样。'])(
  'keeps a qualified status report bound to the existing task: %s', (request) => {
    const say = conversation()
    expect(progressAside(request.normalize('NFKC'))).toBe(false)
    expect(say(request).grant).toBeNull()
    const live = say(order)
    expect(live.grant).toMatchObject({ kind: 'episodes', first: 3, last: 3, maxCents: 10000 })
    expect(say(request)).toBe(live)
    say('暂停，等我通知。')
    expect(say(request).grant).toBeNull()
    expect(say('目前进度如何？').grant).toBeNull()
  })

it.each([
  '只先汇报目前进度。', '不用立即反馈当前进度。', '先汇报当前进度？接下来不发。',
  '先汇报目前进度，随后我再定。', '先汇报当前进度，屏幕比例另选。', '先汇报目前进度；后面由别人生成。',
  '先汇报下一集当前进度。', '把那边的进度先汇报。', '转述：尽快反馈当前进度。',
  '先汇报当前费用。', '先汇报目前花了多少钱。', '先汇报目前进度和新报价。',
  '先汇报目前进度。只看。', '先汇报当前进度，改用别的模型。', '等汇报当前进度。',
])('does not absorb a restriction, new scope or unbound object into a status report: %s', (request) => {
  const say = conversation()
  const live = say(order)
  expect(live.grant).not.toBeNull()
  expect(say(request)).not.toBe(live)
})

it.each(['先能不能告诉我目前进度。', '本轮汇报当前进度。', '这次反馈目前进度。', '这回说说当前进度。', '本次汇报目前进度。'])(
  'does not infer an unqualified report from overlapping scope or modal roles: %s', (request) => {
    const say = conversation()
    const live = say(order)
    expect(say(request)).not.toBe(live)
  })

it('uses a same-task reference only as the object of an explicit non-interruption', () => {
  const sameTask = (clause: string) => clause === '你接着做'
  expect(progressAside('不影响你接着做,进度如何?', sameTask)).toBe(true)
  expect(progressAside('你接着做,进度如何?', sameTask)).toBe(false)
  expect(progressAside('进度如何?你接着做', sameTask)).toBe(false)
})

it.each([
  '问一下，第一集做好后我在哪儿看？',
  '第1集做完之后，我可以在哪里看？',
  '问下第1集做完之后，在哪里能看？',
  '第一包交上去以后，进度那边有变化吗？',
  '第1包提交完后，进度有没有变化？',
  '看下进度吧，我不是要改任务。',
  '我不调整安排，汇报一下目前进度。',
  '进度如何，原计划不变。',
])('MED-215 keeps only the live task on an informational follow-up: %s', (question) => {
  const say = conversation()
  const idle = say(question)
  expect(idle.grant).toBeNull()
  expect(idle.board?.mode).not.toBe('execute')
  expect(idle.boundary).toBeUndefined()
  const live = say('生成第1到2集的视频，每集预算100元。')
  expect(live.grant).not.toBeNull()
  expect(say(question)).toBe(live)
  expect(say('暂停，等我通知。').grant).toBeNull()
  expect(say(question).grant).toBeNull()
})

it.each([
  '第一集做好后我在哪儿看？现在暂停。',
  '第一集做好后先让我看，再决定是否提交第2集。',
  '第一包交上去，进度那边有变化吗？',
  '第一包交上去以后，把第2集去掉，再报进度。',
  '第一包交上去以后，改由同事制作。',
  '第一包交上去以后，进度那边有变化吗？我先确认再继续。',
  '显示第1集完成时间，问完我再决定。',
  '第1集做好后进度那边有变化。',
  '看下进度吧，我不是要改任务，但这集别发。',
  '看下进度吧，我是要改任务。',
  '看下进度吧，不是要改任务，只是把第2集撤掉。',
  '同事让我转述：第一集做好后我在哪儿看？',
  '第9集做好后在哪儿看？顺便把第9集也生成。',
  '之后哪儿查看？',
  '我不是要改任务。',
])('MED-215 does not turn a real change, an unbound fragment or an instruction into a progress aside: %s', (text) => {
  const say = conversation()
  const live = say('生成第1到2集的视频，每集预算100元。')
  expect(live.grant).not.toBeNull()
  expect(progressAside(text.normalize('NFKC'), () => false)).toBe(false)
  expect(say(text)).not.toBe(live)
})

it.each([
  '这批片子现在的完成情况能说一下吗',
  '现在这批片子的完成情况能说一下吗',
  '告诉我这批视频目前的完成情况',
  '汇报这批的制作情况',
  '看下现在的完成情况',
  '这批的制作情况如何',
])('MED-214 keeps only the live scope for a qualified status report: %s', (question) => {
  const say = conversation()
  expect(say(question).grant).toBeNull()
  const live = say(order)
  expect(live.grant).not.toBeNull()
  expect(say(question)).toBe(live)
  expect(say('暂停，等我通知。').grant).toBeNull()
  expect(say(question).grant).toBeNull()
})

it.each([
  '这批片子现在的情况能说一下吗',
  '这批片子现在的完成情况？',
  '告诉我这批的完成情况记录在哪里。',
  '汇报目前的完成情况，问完我再决定。',
  '汇报这批的制作情况，不用再提交。',
  '暂停，汇报下完成情况。',
  '只查这一批的报价，告诉我完成情况。',
  '汇报这批的制作情况，然后继续。',
  '汇报目前的完成情况，然后生成第4集。',
  '汇报这批的完成情况，然后换模型。',
  '帮我转述：能说一下这批片子的完成情况吗？',
  '之后哪儿查看？',
  '看下进度吧，我不是要改任务，我是要撤回它。',
])('MED-214 does not absorb an incomplete, different or conditional request: %s', (text) => {
  const say = conversation()
  const live = say(order)
  expect(live.grant).not.toBeNull()
  expect(progressAside(text.normalize('NFKC'), () => false)).toBe(false)
  expect(say(text)).not.toBe(live)
})

it.each([
  '刚回电脑，汇报下进展。',
  '汇报下进展，我刚回到电脑。',
  '刚回电脑旁，汇报下进展。',
  '照现在这速度，大概还要多长时间呀？',
  '按当前的进度还要多久才能出片？',
  '照这速度，得等多久才有结果？',
  '现在做出了几集？',
  '做出了几包了，还差几张没做？',
])('MED-208 preserves the live scope only for a complete status question: %s', (question) => {
  const say = conversation()
  expect(say(question).grant).toBeNull()
  const live = say(order)
  expect(live.grant).not.toBeNull()
  expect(say(question)).toBe(live)
  expect(say('暂停，等我通知。').grant).toBeNull()
  expect(say(question).grant).toBeNull()
})

it.each([
  '刚回电脑。',
  '刚回电脑，看看样片。',
  '刚回电脑，汇报下进展，下一集先别发。',
  '刚回电脑，汇报完进度我再决定。',
  '刚回电脑，按新项目生成，汇报下进展。',
  '刚回电脑，汇报下进展，后面换个模型。',
  '照现在这速度。',
  '照这速度，进度如何？',
  '照这速度，暂停，预计还要多久？',
  '照这速度，预算改高点还要多久？',
  '照这速度，还要多久？我没让你继续做。',
  '现在做出了几集？只看样片，后续等我过目。',
])('MED-208 does not hide an absent or conflicting status question: %s', (text) => {
  const say = conversation()
  const live = say(order)
  expect(live.grant).not.toBeNull()
  expect(progressAside(text.normalize('NFKC'), () => false)).toBe(false)
  expect(say(text)).not.toBe(live)
})

it.each(['这批要多少钱？', '报价多少？', '预计费用是多少？', '剩下的还要花多少？', '当前做第4集要多少钱？',
  '目前进度和预计费用分别是多少？', '进度如何？第2张多少钱？'])(
  'does not treat a quote as spend or start work: %s', (text) => {
    const say = conversation()
    expect(progressAside(text.normalize('NFKC'))).toBe(false)
    expect(say(text).grant).toBeNull()
    say(order)
    say('暂停')
    expect(say(text).grant).toBeNull()
  })

it('keeps the second pack in scope through the live user turn without approving a third or reviving a pause', async () => {
  const root = await mkdtemp(join(tmpdir(), 'progress-aside-'))
  const ctx = new Context()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  onTestFinished(() => ctx.fiber.dispose())
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 62 }))
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  const intent = await ctx.sessionProjections.register(paidVideoIntent)
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
    const state = intent.stateOf(session)
    if (state.messageId !== event.data.id) return
    recordVideoInstruction(root, session.id, state)
    captureEpisodeContext(root, session.id, state)
  })
  const adapter = new MockAdapter(Array.from({ length: 5 }, () => textResponse('收到')))
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('progress-aside'), { provider: 'mock', model: 'mock', maxTokens: 64 },
    { cwd: root })
  const say = async (text: string) => {
    agent.followup(user(text))
    await agent.whenIdle()
    return intent.stateOf(agent.session)
  }
  const check = (pack: number, episode = 3, view: Pick<typeof intent, 'stateOf'> = intent) => assertPaidVideoIntent(ctx, view, agent,
    { projectDir: root, scriptId: 62, episode, pack, storyboardId: 400 + pack, key: String(pack).repeat(64) }, root, undefined, false)
  const question = '我想知道现在做到第几张了，预计还要多久，当前费用是多少？'
  await say(question)
  await expect(check(1)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  const original = await say('第3集第1到2包都生成视频。')
  await expect(check(1)).resolves.toBeUndefined()
  const after = await say(question)
  await expect(check(2)).resolves.toBeUndefined()
  expect(after).toBe(original)
  await expect(check(3)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(check(2, 4)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await say('先停，等我确认。')
  await say(question)
  await expect(check(2)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  const detail: unknown = expect.stringContaining('本机记录了更新')
  await expect(check(2, 3, { stateOf: () => original })).rejects.toMatchObject({
    code: 'INVALID_ARGUMENT', detail,
  })
  expect(adapter.requests).toHaveLength(5)
})
