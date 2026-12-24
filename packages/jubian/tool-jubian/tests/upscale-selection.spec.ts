import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { GOAL_CHANGE_VERSION, GoalId } from '@deepseek-ai/dsh-goal'
import { createToolResultMessage, createUserMessage, ToolCallId, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { describe, expect, it, onTestFinished } from 'vitest'
import { recordUpscaleProject, upscaleIntent } from '../src/upscale-intent.ts'
import { actionState, contextPath, paidVideoIntent } from '../src/video-intent.ts'

const pair = '请把第13集和第14集的原片转高清。'
const task = '把第13集原任务630的原结果955转高清。'
const taskOnly = '把原任务630的原结果955转高清'
const request = '把第13集的原片转高清'
const packed = '把第13集第1包和第2包的原片转高清'
const finished = '第13集我这边已经转好了'
const output = '生成第13到14集的视频，全部转高清。'
const slot = { episodes: [13], packs: [] }
const taskSlot = { ...slot, task: 630, result: 955 }
const attachmentId = brandString<Extract<ContentBlock, { type: 'image' }>['attachment']['attachmentId']>('a'.repeat(64))
const image: ContentBlock = { type: 'image', attachment: { attachmentId, mediaType: 'image/png', width: 1, height: 1, bytes: 67 } }
const file: ContentBlock = { type: 'file', attachment: { attachmentId, name: 'notes.txt', bytes: 10 } }

function fixture(cwd: string | null = process.cwd(), inherited = SessionLogOffset(0)) {
  const session = Session.create(SessionId('upscale-selection-boundaries'))
  const header = cwd === null ? session.header : { ...session.header, cwd }
  const say = (text: string, followup: ContentBlock[] = []) => session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }, ...followup],
  }), { surfaceOp: 'append' })
  return { session, header, say, initial: upscaleIntent.init(header, inherited) }
}

describe('counted HD selections', () => {
  it.each([
    '这3集都照原要求转高清。',
    '请这2集都照原要求转高清。',
    '这2包都照原要求转高清。',
    '这2集和那1集都照原要求转高清。',
    '其余2集都照原要求转高清。',
    '这2集照原要求转高清。',
    '这2集都换一下再转高清。',
    '这2集原样交付。',
  ])('does not carry forward an invalid counted selection: %s', (text) => {
    const host = fixture()
    const before = upscaleIntent.apply(host.initial, host.say(pair))
    expect(before.choice?.slots).toEqual([{ episodes: [13, 14], packs: [] }])
    expect(upscaleIntent.apply(before, host.say(text)).choice).toBeUndefined()
  })

  it('keeps only the original selection and rejects an unrecorded source revision after reaffirmation', () => {
    const host = fixture()
    const original = host.say(pair)
    const before = upscaleIntent.apply(host.initial, original)
    const unchanged = upscaleIntent.apply(before, host.say('这2集都照原安排转高清。'))
    expect(unchanged.choice).toEqual({ ...before.choice, source: original.data.id, frozen: [] })
    const observed = readSource(host, before, 620, 31)
    const reaffirmed = upscaleIntent.apply(observed, host.say('这2集都照原安排转高清。'))
    const originalDigest = createHash('sha256').update(JSON.stringify([19, 31, 620, 701, 801, originalMedia])).digest('hex')
    expect(reaffirmed.choice).toEqual({ ...before.choice, source: original.data.id, frozen: [originalDigest] })
    const later = readSource(host, reaffirmed, 621, 32)
    expect(later.seen?.map(row => row.card)).toEqual([31, 32])
    const again = upscaleIntent.apply(later, host.say('这2集都照原安排转高清。'))
    expect(again.choice).toEqual(reaffirmed.choice)
    expect(upscaleIntent.apply(again, host.say('只把第14集的原片转高清。')).choice)
      .toEqual({ ...reaffirmed.choice, slots: [{ episodes: [14], packs: [] }] })
  })

  it.each([500, 501])('applies the complete selection limit to %i episodes', (count) => {
    const host = fixture()
    const selection = upscaleIntent.apply(host.initial, host.say(
      `把第1到250集的原片转高清，把第251到${count}集的原片转高清。`,
    ))
    if (count === 501) expect(selection.choice).toBeNull()
    else expect(selection.choice?.slots.flatMap(item => item.episodes)).toEqual(Array.from({ length: 500 }, (_, index) => index + 1))
  })
})

describe('HD scope in a production message', () => {
  it.each([
    { text: output, attachments: [image], expected: { slots: [{ episodes: [13, 14], packs: [] }] } },
    { text: output, attachments: [file], expected: undefined },
    { text: '生成第13到14集的视频每集最多10元，全部转高清。', attachments: [], expected: undefined },
    { text: '生成第13集第2包的视频，全部转高清。', attachments: [], expected: undefined },
    { text: '视频现在直接生成，全部转高清。', attachments: [], expected: undefined },
    { text: '先看看第13到14集的视频，全部转高清。', attachments: [], expected: undefined },
    { text: '第13到14集的视频做成后，全部转高清。', attachments: [image], expected: undefined },
    { text: '生成第13到14集的视频，把所有视频转高清。', attachments: [], expected: { output: true, slots: [{ episodes: [13, 14], packs: [] }] } },
    { text: '生成第13到14集的视频，全部转高清，把第14集的原片转高清。', attachments: [], expected: undefined },
    { text: '第13到14集按剧本做成视频，后期转高清由我负责，把第14集的原片转高清。', attachments: [], expected: undefined },
    { text: '生成第13到14集的视频，第15集的高清由我负责，把第16集的原片转高清。', attachments: [],
      expected: { slots: [{ episodes: [16], packs: [] }] } },
  ])('keeps collective output restricted to its own production request: $text', ({ text, attachments, expected }) => {
    const host = fixture()
    const instruction = host.say(text, attachments)
    expect(upscaleIntent.apply(host.initial, instruction).choice)
      .toEqual(expected === undefined ? undefined : { ...expected, source: instruction.data.id })
  })

  it.each([
    { text: '生成第13到14集的视频，把所有视频转高清。', witnessed: true },
    { text: '第13到14集按剧本做成视频，做好以后都要转高清。', witnessed: true },
    { text: '生成第13至14集的短剧视频，做好以后都要转高清。', witnessed: false },
  ])('records only independently matched output evidence: $text', ({ text, witnessed }) => {
    const cwd = mkdtempSync(join(tmpdir(), 'hd-output-evidence-'))
    onTestFinished(() => { rmSync(cwd, { recursive: true, force: true }) })
    writeFileSync(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: 19 }))
    const host = fixture(cwd)
    const instruction = host.say(text)
    const choice = upscaleIntent.apply(host.initial, instruction)
    const video = actionState(paidVideoIntent.apply(paidVideoIntent.init(host.header, SessionLogOffset(0)), instruction))
    expect(choice.choice?.slots).toEqual([{ episodes: [13, 14], packs: [] }])
    const evidence = contextPath(cwd, host.session.id, instruction.data.id) + '.upscale'
    recordUpscaleProject(cwd, host.session.id, choice, instruction.data.id, video)
    expect(existsSync(evidence)).toBe(witnessed)
    if (witnessed) expect(readFileSync(evidence, 'utf8')).toBe(JSON.stringify('19'))
  })
})

describe('HD project and selected coordinates', () => {
  it.each([
    { text: '剧变项目19，剧变项目19把第13集的原片转高清。', expected: { project: 19, slots: [slot] } },
    { text: '剧变项目19，剧变项目20把第13集的原片转高清。', expected: undefined },
    { text: '剧变项目19，把第13集的原片转高清，剧变项目20不要操作。', expected: { project: 19, slots: [slot] } },
    { text: '剧变项目19，把第13集的原片转高清，剧变项目19不要操作。', expected: null },
    { text: '剧变项目20不要操作，剧变项目19把第13集的原片转高清。', expected: null },
    { text: '剧变项目19，把第13集的原片转高清，剧变项目20不要制作。', expected: null },
    { text: '把第13集原任务9007199254740992的原结果955转高清。', expected: undefined },
    { text: '把第13集原任务630的原结果9007199254740992转高清。', expected: undefined },
    { text: request + '，后续帮我生成。', expected: { slots: [slot] } },
    { text: request + '，其他不转。', expected: { slots: [slot] } },
    { text: task.slice(0, -1) + '，不要换成其他结果。', expected: { slots: [taskSlot] } },
    { text: task.slice(0, -1) + '，不要改成其他结果。', expected: undefined },
    { text: task.slice(0, -1) + '，不要换成最新结果。', expected: undefined },
    { text: packed + '，第2包先不转高清。', expected: { slots: [{ ...slot, packs: [1] }] } },
    { text: '把第13集第1包的原片转高清，第1包先不转高清。', expected: null },
    { text: request + '，第2包先不转高清。', expected: null },
    { text: '第2个镜头先不转高清。', expected: null },
    { text: '只转第13集第1包的视频到高清。', expected: { slots: [{ ...slot, packs: [1] }] } },
    { text: '转第13集第1包的视频到高清。', expected: { slots: [{ ...slot, packs: [1] }] } },
    { text: '把第13集原片转到高清。', expected: undefined },
    { text: taskOnly, expected: { slots: [{ episodes: [], packs: [], task: 630, result: 955 }] } },
    { text: taskOnly + '，第13集先不转高清。', expected: null },
    { text: taskOnly + '，第13集的第2包不要动。', expected: null },
    { text: taskOnly + '，把第13集原任务630的原结果955转高清。', expected: undefined },
  ])('refuses to expand or reinterpret the exact selection: $text', ({ text, expected }) => {
    const host = fixture()
    const instruction = host.say(text)
    const choice = upscaleIntent.apply(host.initial, instruction).choice
    expect(choice).toEqual(expected == null ? expected : { ...expected, source: instruction.data.id })
  })
})

describe('revising a prior HD selection', () => {
  it.each([
    { priorText: task, text: '只把第13集的原片转高清。', slots: [taskSlot] },
    { priorText: task, text: '把第13集原任务630转高清。', slots: undefined },
    { priorText: packed, text: '只把第13集的原片转高清。', slots: [{ ...slot, packs: [1, 2] }] },
    { priorText: packed, text: '只把第13集第1包的原片转高清。', slots: undefined },
    { priorText: task, text: '把第13集和第14集的原片转高清。', slots: undefined },
    { priorText: taskOnly, text: '把第13集的原片转高清。', slots: undefined },
    { priorText: taskOnly, text: '第13集先不转高清。', slots: null },
    { priorText: '剧变项目19，' + pair, text: '剧变项目20，第13集先不转高清。', slots: null },
    { priorText: pair, text: '只剩下第14集的原片需要转高清。', slots: [{ episodes: [14], packs: [] }] },
    { priorText: pair, text: '只剩第15集的原片转高清。', slots: undefined },
    { priorText: pair, text: '第14集的画幅保持不变。', slots: undefined },
    { priorText: request, text: '第13集先不转高清。', slots: null },
  ])('does not replace the source proof during a narrower or conflicting revision: $text', ({ priorText, text, slots }) => {
    const host = fixture()
    const instruction = host.say(priorText)
    const prior = upscaleIntent.apply(host.initial, instruction)
    expect(prior.choice?.source).toBe(instruction.data.id)
    const next = upscaleIntent.apply(prior, host.say(text)).choice
    expect(next).toEqual(slots == null ? slots : { ...prior.choice, source: instruction.data.id, slots })
  })

  it.each([
    { text: finished + '，只转第14集的原片。', keep: true },
    { text: '第15集我这边已经转好了，只要你转第14集。', keep: false },
    { text: finished + '，只要你升第14集。', keep: false },
    { text: '只转第14集的原片。', keep: false },
    { text: '第13集原片已下载好了，只要你转第14集。', keep: false },
    { text: finished + '，把第14集的原片转高清。', keep: false },
  ])('retains readback only for the remaining assigned episodes: $text', ({ text, keep }) => {
    const host = fixture()
    const instruction = host.say(pair)
    const prior = upscaleIntent.apply(host.initial, instruction)
    const next = upscaleIntent.apply(prior, host.say(text)).choice
    const expected = { source: instruction.data.id, slots: [{ episodes: [14], packs: [] }], readback: true, frozen: [] }
    expect(next).toEqual(keep ? expected : undefined)
  })
})

const originalMedia = 'https://media.example.test/original.mp4'
type ChoiceState = ReturnType<typeof upscaleIntent.init>

function readSource(host: ReturnType<typeof fixture>, state: ChoiceState, taskId: number, cardId: number,
  evidence: { partial?: boolean; error?: boolean; unrelated?: boolean } = {}) {
  const callId = ToolCallId(`sources-${taskId}-${cardId}`)
  const call = host.session.append('tool/call', { turn: 1, step: 1, callId, name: 'jubian_video',
    arguments: JSON.stringify({ method: 'sources', script_id: 19, storyboard_id: cardId }) })
  const pending = upscaleIntent.apply(state, call)
  const source = { task_id: taskId, subtask_id: 701, first_result_id: 801, video_url: originalMedia }
  const result = host.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
    callId: evidence.unrelated ? ToolCallId('unrelated-sources') : callId, isError: evidence.error ?? false,
    content: [{ type: 'text', text: JSON.stringify({ sources: { status: 'available', complete: !evidence.partial,
      script_id: 19, storyboard_id: cardId, sources: [source] } }) }],
  }) }, { surfaceOp: 'append' })
  return upscaleIntent.apply(pending, result)
}

describe('HD context from native session history', () => {
  it('ignores the inherited prefix and clears a selection on directory changes', () => {
    const host = fixture(null, SessionLogOffset(1))
    expect(host.initial.cwd).toBeNull()
    const inherited = upscaleIntent.apply(host.initial, host.say(pair))
    expect(inherited).toBe(host.initial)
    const sameSession = upscaleIntent.apply(inherited, host.say(pair))
    expect(sameSession.choice?.slots).toEqual([{ episodes: [13, 14], packs: [] }])
    const cwd = join(process.cwd(), 'new-project')
    const moved = upscaleIntent.apply(sameSession, host.session.append('working-directory/change', { cwd }))
    expect(moved).toMatchObject({ choice: null, cwd })
  })

  it('clears prior HD authority when the goal is cleared through its native lifetime', () => {
    const host = fixture()
    const chosen = upscaleIntent.apply(host.initial, host.say(output))
    expect(chosen.choice).toMatchObject({ output: true, slots: [{ episodes: [13, 14], packs: [] }] })
    const id = GoalId('synthetic-goal')
    const created = host.session.append('goal/change', {
      kind: 'goal/change', version: GOAL_CHANGE_VERSION, operation: 'create', roundsStarted: 0, createdAt: 1, updatedAt: 1,
      goal: { id, revision: 1, phase: 'active', objective: 'Deliver these two videos', maxGoalRounds: 10 },
    })
    const active = upscaleIntent.apply(chosen, created)
    expect(active).toMatchObject({ choice: chosen.choice, goal: { id, active: true } })
    const cleared = host.session.append('goal/change', {
      kind: 'goal/change', version: GOAL_CHANGE_VERSION, operation: 'clear', cleared: { id, revision: 2 }, clearedAt: 2,
    })
    expect(upscaleIntent.apply(active, cleared)).toMatchObject({ choice: null, goal: undefined })
  })

  it.each([
    { evidence: { partial: true }, pending: undefined },
    { evidence: { error: true }, pending: undefined },
    { evidence: { unrelated: true }, pending: 'sources-620-31' },
  ])('does not pin failed, incomplete or unrelated readback: $evidence', ({ evidence, pending }) => {
    const host = fixture()
    const chosen = upscaleIntent.apply(host.initial, host.say(pair))
    const after = readSource(host, chosen, 620, 31, evidence)
    expect(after.seen).toBeUndefined()
    expect(after.reading).toBe(pending)
    expect(after.choice).toBe(chosen.choice)
  })

  it.each([{ taskId: 620, cardId: 32 }, { taskId: 621, cardId: 31 }])(
    'keeps the first proven original when a later read repeats the task or card: $taskId / $cardId', ({ taskId, cardId }) => {
      const host = fixture()
      const chosen = upscaleIntent.apply(host.initial, host.say(pair))
      const first = readSource(host, chosen, 620, 31)
      const repeated = readSource(host, first, taskId, cardId)
      expect(first.seen?.map(({ task, card }) => ({ task, card }))).toEqual([{ task: 620, card: 31 }])
      expect(repeated.seen).toEqual(first.seen)
      expect(repeated.reading).toBeUndefined()
      expect(repeated.choice).toBe(chosen.choice)
    },
  )

  it('stops recording after the first 500 distinct readbacks', () => {
    const host = fixture()
    const chosen = upscaleIntent.apply(host.initial, host.say(pair))
    let recorded = chosen
    for (let index = 1; index <= 500; index++) recorded = readSource(host, recorded, index + 600, index + 30)
    expect(recorded.seen).toHaveLength(500)
    const overflow = readSource(host, recorded, 1101, 531)
    expect(overflow.seen).toEqual(recorded.seen)
    expect(overflow.reading).toBeUndefined()
    expect(overflow.choice).toBe(chosen.choice)
  })
})
