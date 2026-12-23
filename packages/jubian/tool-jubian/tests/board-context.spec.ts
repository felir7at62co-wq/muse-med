import { expect, it } from 'vitest'
import { boardContext as context } from '../src/board-context.ts'

it('requires a production action before treating an already shown preview as a submit request', () => {
  expect(context.shownPreviewAction('按这张预览生成视频')).toBe('生成视频')
  expect(context.shownPreviewAction('按这张预览')).toBeUndefined()
  expect(context.shownPreviewAction('按这张预览核对分镜')).toBeUndefined()
})

it('distinguishes an authored input from a request to create or select storyboards', () => {
  for (const text of [
    '第3集所有已建的分镜都生成视频', '请生成EP03全部已经建的分镜卡视频', '请把第3集全部现已建的分镜卡制作成视频',
  ]) {
    expect(context.collect([text])[0]).toMatchObject({ inventoryInput: true, text: '第3集全部分包都生成视频' })
  }
  for (const text of [
    '生成第3集所有已建的分镜', '生成第3集所有未建的分镜视频', '生成第3集所有已选的分镜视频',
    '生成第3集已建的分镜视频', '不要生成第3集所有已建的分镜视频', '生成本集所有已建的分镜视频',
    '生成第3集所有已建的分镜视频吗', '生成第3集所有已建的分镜视频前先问我', '生成第3集所有已建的分镜视频只选第一张',
    '提交第3集所有已建的分镜视频', '给我第3集所有已建的分镜视频', '第3集所有已建的分镜视频',
  ]) expect(context.collect([text])[0]).not.toHaveProperty('inventoryInput', true)
})

it('does not supply a video action for an unqualified whole storyboard object', () => {
  for (const text of ['生成第8集全部分镜', '制作第8集所有分镜卡', '第8集分镜全部生成']) {
    expect(context.collect([text])[0]).toMatchObject({ text })
    expect(context.collect([text])[0]).not.toHaveProperty('inventoryInput', true)
  }
  for (const text of ['生成第8集所有分镜的视频', '第8集全部分镜都生成视频',
    '生成第8集全部现有分镜', '第8集所有已有分镜制作视频']) {
    expect(context.collect([text])[0]).toMatchObject({ inventoryInput: true, text: '第8集全部分包都生成视频' })
  }
})

it('distinguishes compulsory review from a waived wait and an output handoff', () => {
  expect(context.stage('先给我审核')).toBe('approval')
  expect(context.stage('不用再等我确认')).toBe('workflow')
  expect(context.stage('给我看成片')).toBe('delivery')
  expect(context.notImmediate('成片出来给我看')).toBe(false)
  expect(context.notImmediate('不必再等我审核')).toBe(false)
  const simplify = (text: string) => context.collect([text])[0]?.text
  expect(simplify('不必等我确认直接生成第8集')).toBe('直接生成第8集')
  for (const text of ['如果不用等我回复才生成第8集', '不必等我确认后下单', '如果无需等我点头直接生成第8集']) {
    expect(simplify(text)).toBe(text)
  }
  expect(simplify('第8集出片交给我')).toBe('第8集出片')
  expect(context.prerequisiteReview(['先看报价再生成第8集'])).toBe(true)
  expect(context.prerequisiteReview(['先做第8集给我看看', '其他集先别做'])).toBe(false)
  expect(context.previewTurn('只看预览' + ' '.repeat(4096))).toBeUndefined()
})

it('keeps human remarks, feedback and non-video work out of the payable scope', () => {
  const labels = {
    workflow: ['失败时记录一下就好', '出现异常就登记', '失败的只记录下来即可'],
    speaker: ['我想清楚了', '我现在不在', '我决定好了', '确认好了'],
    correction: ['我这次换了主意'],
    modifier: ['我不等了', '我不干预', '要求没改', '我没顾虑', '按原来的标准', '本人不在岗', '我不在电脑旁', '不再等了'],
    others: ['其他集放着', '其他的不用', '不把其他的集算进来'],
    selected: ['模型保持不变', '原来选好的模型照旧', '不换清晰度'],
  }
  for (const [role, clauses] of Object.entries(labels)) {
    for (const clause of clauses) expect(context.context(clause), clause).toBe(role)
  }
  for (const clause of ['我明天看', '明天我审核', '等成片出来我再看', '字幕稍后', '之后后期']) {
    expect(context.peripheral(clause), clause).toBe('finishing')
  }
  for (const clause of ['我过目明天', '明天审核', '等我看成片', '先让我看成片', '方案不等了', '别改', '当前不在岗']) {
    expect(context.peripheral(clause), clause).toBeUndefined()
  }
})

it('retains the specific level of a correction, not an implied replacement order', () => {
  expect(context.revisionScope('先不整集做')).toBe('episode')
  expect(context.revisionScope('不用全剧拍')).toBe('series')
  expect(context.revisionScope('之前的计划取消')).toBe('plan')
  expect(context.revisionScope('整批整集不要做')).toBeUndefined()
  expect(context.revisionScope('计划取消')).toBeUndefined()
  expect(context.orientation('再考虑横屏')).toBeUndefined()
  expect(context.reserved('◉归我自己的')).toBe(true)
  for (const condition of ['未生成的包不要再生成', '已生成的别下单', '没生成没生成', '未生成的不要补']) {
    expect(context.inventory(condition), condition).toBe(false)
  }
  expect(context.inventory('不再提交已生成的包')).toBe(true)
})

it('recognizes queue dispatch without inventing submission from forwarding, activity or identifiers', () => {
  for (const instruction of ['立即跑视频任务', '请下发视频任务', '插入生成队列', '立即发生成任务', '视频任务现在发']) {
    expect(context.assignment(instruction), instruction).toContain('提交')
  }
  for (const instruction of ['发视频任务给别人', '视频任务发给我', '视频任务再发', '视频任务往剧变发',
    '插入视频任务', '视频任务插入', '生成任务单号', '视频任务送到他', '视频任务正在发给我']) {
    expect(context.assignment(instruction), instruction).not.toContain('提交')
  }
  expect(context.held('视频任务')).toBe(true)
  expect(context.held('视频任务,放进队列')).toBe(false)
})

it('preserves the exact preview count and distinguishes material from a new preview request', () => {
  expect(context.referent('这1份预览')).toMatchObject({ text: '这1张', frozen: true })
  expect(context.referent('照这份预览')).toBeUndefined()
  expect(context.referent('最前面的2张')).toBeUndefined()
  expect(context.referent('按照上1轮的预览')).toBeUndefined()
  expect(context.boundMaterial('生成◉预览对应的正片')).toBe('生成◉正片')
  expect(context.boundMaterial('只按◉的预览生成视频')).toBeUndefined()
  expect(context.boundMaterial('用◉的预览直接出片')).toBe('◉直接出片')
  const citation = (...parts: string[]) => context.collect(parts)[0]
  expect(citation('上轮第8集这张预览通过了', '现在提交')).toMatchObject({ text: '第8集', frozen: true, previewCount: 1 })
  expect(citation('第8集的这张预览去生成')).toMatchObject({ frozen: true, previewCount: 1 })
  expect(citation('这份预览用来生成第8集')).toMatchObject({ text: '生成第8集', frozen: true, previewCount: 1 })
  expect(citation('刚才的预览用来生成第8集')).toMatchObject({ text: '生成第8集', frozen: true })
  expect(citation('刚才预览', '第8集直接出片')?.frozen).toBeUndefined()
  expect(citation('按预览确认后再下单')?.text).toContain('确认后')
})

it('does not convert a report, delayed dispatch or change of plans into a payment verb', () => {
  expect(context.imperative('请把第8集的正片做了')).toBe('请把第8集的正片做')
  expect(context.imperative('请把字幕做了,正片做了')).toBe('请把字幕做了,正片做了')
  expect(context.imperative('已经把第8集视频做了')).toBe('已经把第8集视频做了')
  expect(context.previewTurn('提交,按这张预览')).toBeUndefined()
  expect(context.revisionScope('取消整集整批')).toBeUndefined()
  expect(context.assignment('视频任务下')).toBe('视频提交')
  for (const phrase of ['第8集视频单发给其他人', '视频任务下周', '第8集视频任务派人', '第8集视频单发给P2', '发◉出去视频任务']) {
    expect(context.assignment(phrase)).not.toContain('提交')
  }
  for (const [note, role] of [
    ['不调整', 'modifier'], ['计划没问题', undefined], ['成片出来过目', 'finishing'], ['别调整', undefined],
    ['反馈好了', 'speaker'], ['交付标准没改动', 'unchanged'], ['我考虑定了', 'speaker'], ['交付标准调整', undefined],
    ['我选定了', 'speaker'],
  ] as const) expect(context.context(note), note).toBe(role)
})

it('derives the count and source from a preview rather than a prepared card or a forwarded file', () => {
  const project = (phrase: string) => context.collect([phrase])[0]
  expect(project('第8集的卡准备好了')).toEqual({ raw: '第8集的卡准备好了', text: '第8集' })
  expect(project('第8集直接出视频让我过目')?.text).toBe('第8集直接出视频')
  expect(project('刚才的预览拿来生成第8集')).toMatchObject({ text: '生成第8集', frozen: true })
  expect(project('这张预览用来第8集出片')).toMatchObject({ text: '第8集出片', previewCount: 1, frozen: true })
  expect(project('第8集P2的这份预览发去生成')).toMatchObject({ text: '第8集P2生成', previewCount: 1, frozen: true })
  expect(project('只补第8集未完成的视频')).toMatchObject({ text: '生成第8集视频', missing: true })
  expect(project('不要只补第8集未完成的视频')?.missing).toBeUndefined()
  expect(project('第8集的预览发给我')?.frozen).not.toBe(true)
  expect(project('这张预览拿来')?.frozen).not.toBe(true)
  expect(project('第8集预览发去剪辑')?.frozen).not.toBe(true)
  expect(project('请拿第8集的这份预览送去生成')).toMatchObject({ previewCount: 1, frozen: true })
  expect(project('把第8集的这张预览提交视频单')?.frozen).toBe(true)
  expect(project('请把第8集第2包的那份预览拿去生成视频')).toMatchObject({ text: '请把第8集第2包共1张拿去生成视频', frozen: true })
  expect(context.referent('按照上轮看过的分镜生成')).toBeUndefined()
  expect(context.referent('刚才说到的第8集现在制作')).toMatchObject({ named: true, text: '第8集现在制作' })
  expect(context.referent('按这份预览做第8集')).toBeUndefined()
})

it('keeps a task tied to its target and distinguishes routing from delivery', () => {
  expect(context.assignment('第8集视频任务发给剧变')).toBe('提交视频◉')
  expect(context.assignment('第8集视频任务派出去')).toBe('提交视频◉')
  expect(context.assignment('第8集视频任务发给我')).toBe('第8集视频任务发给我')
  expect(context.assignment('第8集发视频任务出去')).not.toBe('提交视频◉')
  expect(context.assignment('视频任务给他下')).not.toContain('提交')
})
