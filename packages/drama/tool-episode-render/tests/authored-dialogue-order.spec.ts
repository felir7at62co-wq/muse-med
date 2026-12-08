import { expect, it } from 'vitest'
import { reviewAuthoredDialogueOrder } from '../src/authored-dialogue-order.ts'
import type { SpeechCoverageWord } from '../src/speech-coverage.ts'

const question = '这是什么？'
const answer = '这是最高级别地下金库的一枚电子密钥。'
const plan = [{ shot: 3, lines: ['这……这里面有东西！', question, answer,
  '那个保险柜里，不仅有老爷子留下的遗嘱，还有一笔隐秘基金。贺宗柏当年无意中得知了这个基金的存在，他想要的一直都是这个。'] }]
const episodeStart = 49.083333

type SpokenWord = readonly [string, number, number]
const answerWords: readonly SpokenWord[] = [
  ['这是', 9.49, 9.75], ['最', 9.75, 9.99], ['高', 9.99, 10.13], ['级', 10.13, 10.27], ['被', 10.27, 10.39],
  ['地', 10.39, 10.49], ['下', 10.49, 10.65], ['金', 10.65, 10.77], ['库', 10.77, 10.91], ['的', 10.91, 11.01],
  ['一', 11.01, 11.09], ['枚', 11.09, 11.17], ['电', 11.17, 11.29], ['子', 11.29, 11.45], ['医', 11.45, 11.59],
  ['药', 11.59, 11.95],
]
const questionWords: readonly SpokenWord[] = [['这是', 13.39, 13.91], ['什么', 13.91, 14.13]]

function evidence(rows: readonly SpokenWord[], shot = 3, clipIndex = 2): SpeechCoverageWord[] {
  return rows.map(([text, start, end], index) => ({
    id: String(index), shot, clip_index: clipIndex, word_index: index, text,
    source_start_seconds: start, source_end_seconds: end,
    start_seconds: episodeStart + start, end_seconds: episodeStart + end,
  }))
}

it('locates the answer before the question in the original EP14 shot despite recognition substitutions', () => {
  const words = evidence([
    ['这这里面有东西', 7.39, 9.49], ...answerWords, ...questionWords, ['？', 14.13, 14.20], ['那个保险柜里', 14.95, 16.03],
  ])
  const report = reviewAuthoredDialogueOrder(plan, words)
  expect(report).toEqual([{
    kind: 'authored_dialogue_out_of_order', shot: 3, start_seconds: episodeStart + 9.49, end_seconds: episodeStart + 14.13,
    expected: [
      { line_index: 2, text: question, recognized: '这是什么', anchors: ['这是什么'],
        start_seconds: episodeStart + 13.39, end_seconds: episodeStart + 14.13 },
      { line_index: 3, text: answer, recognized: '这是最高级被地下金库的一枚电子医药', anchors: ['这是最高级', '地下金库的一枚电子'],
        start_seconds: episodeStart + 9.49, end_seconds: episodeStart + 11.95 },
    ],
  }])
})

it('reports no reversal when those same recognized words follow the authored order', () => {
  const moved = answerWords.map<SpokenWord>(([text, start, end]) => [text, start + 5, end + 5])
  expect(reviewAuthoredDialogueOrder(plan, evidence([...questionWords, ...moved]))).toEqual([])
})

it('leaves a missing word or competing occurrence for listening review', () => {
  const wrongQuestion = evidence([...answerWords, ['这是', 13.39, 13.91], ['什么人', 13.91, 14.13]])
  const repeatedQuestion = evidence([...answerWords, ...questionWords, ['这是什么', 15, 16]])
  const wrongAnswer = evidence([['这是普通电子产品', 9.49, 11.95], ...questionWords])
  for (const words of [[], wrongQuestion, repeatedQuestion, wrongAnswer]) {
    expect(reviewAuthoredDialogueOrder(plan, words)).toEqual([])
  }
  expect(reviewAuthoredDialogueOrder([{ shot: 3, lines: [question, answer, question] }],
    evidence([...answerWords, ...questionWords]))).toEqual([])
})

it('does not infer a long line from a single literal anchor when only its last word differs', () => {
  const onlyPrefix = evidence([['这是最高级别地下金库的一枚电子密令', 9.49, 11.95], ...questionWords])
  expect(reviewAuthoredDialogueOrder(plan, onlyPrefix)).toEqual([])
})

it('requires both lines within the same selected clip with non-overlapping word times', () => {
  const crossShot = [...evidence(answerWords), ...evidence(questionWords, 4, 3)]
  const splitShot = [...evidence(answerWords), ...evidence(questionWords, 3, 3)]
  const overlapping = evidence([[answer, 9.49, 13.6], [question, 13.39, 14.13]])
  const brokenQuestion = evidence([...answerWords, ['这是', 13.39, 13.91], ['什么', 15.1, 15.4]])
  for (const words of [crossShot, splitShot, overlapping, brokenQuestion]) {
    expect(reviewAuthoredDialogueOrder(plan, words)).toEqual([])
  }
})
