import { expect, it } from 'vitest'
import { declareNext, mappingNext, redeclareNext, reviewNext, sourceNext, sourceRecheckNext } from '../src/manuscript-delivery-hints.ts'

it('names a runnable continuity call for a file with no review and keeps the draft way out', () => {
  const text = reviewNext('final/第1-3集.docx', { kind: 'missing' })
  expect(text).toContain('manuscript_revision {"action":"continuity","task":"<本轮用户要求与审校目标，写明保留项>","documents":[{"role":"current","path":"final/第1-3集.docx"}]}')
  expect(text).toContain('Word 交付须审校最终 .docx 本身')
  expect(text).toContain('"delivery_mode":"draft","candidate_paths":["final/第1-3集.docx"]')
})

it('tells an unfinished review to retry, narrow the range, or deliver a draft', () => {
  const text = reviewNext('a.md', { kind: 'unfinished', reason: 'output_limit', unknowns: 1 })
  expect(text).toContain('reason: output_limit，1 项未知')
  expect(text).toContain('缩小 documents 的 episodes 或 lines 范围')
  expect(reviewNext('a.md', { kind: 'issues', overflow: false })).toContain('审校还有未解决的问题')
  expect(reviewNext('a.md', { kind: 'issues', overflow: true })).toContain('已超出记录上限')
  expect(reviewNext('a.md', { kind: 'stale' })).toContain('旧审校作废')
})

it('keeps the video source arguments in every call that must carry them', () => {
  expect(declareNext('a.docx', true, true)).toContain('"delivery_mode":"reviewed","candidate_paths":["a.docx"],"source_mode":"video","video_dir"')
  expect(declareNext('a.docx', false, false)).toContain('先调用 manuscript_revision {"action":"continuity"')
  expect(redeclareNext('a.docx', true)).toContain('"source_mode":"video"')
  expect(redeclareNext('a.docx', false)).not.toContain('source_mode')
})

it('describes each source gap with the source_fidelity call that closes it', () => {
  expect(sourceNext('a.md', { kind: 'missing' })).toContain('"action":"source_fidelity"')
  expect(sourceNext('a.md', { kind: 'failing', reasons: ['unknown/reviewed，1 项未知'] })).toContain('unknown/reviewed，1 项未知')
  expect(sourceNext('a.md', { kind: 'overflow' })).toContain('分批重新核对')
  expect(sourceRecheckNext('a.md')).toContain('manuscript_revision source_fidelity')
  expect(mappingNext('3、4')).toContain('draft_lines 覆盖第 3、4 行')
})
