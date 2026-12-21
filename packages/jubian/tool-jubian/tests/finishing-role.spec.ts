import { expect, it } from 'vitest'
import { operatorProof, proposalRelation } from '../src/operator-boundary.ts'

const request = '现在生成第31集P2视频'
const proof = (text: string) => operatorProof(text, 'operator')

it.each([
  '字幕你帮忙加上', '视频出来后我来审成片', '做好了跟我说一声', '剪辑由后期同事来做',
  '字幕和片尾交给我', '出片后发个消息给我', '把字幕和配乐加上', '我这边来配乐',
  '配乐和字幕你来做', '成片我来审', '剪辑我自己来', '我负责剪辑和片尾',
])('preserves only the explicit video target alongside %s', (note) => {
  const expected = proof(request).boundary
  expect(expected?.slices).toEqual([{ episode: 31, unit: 'pack', include: [2], exclude: [] }])
  expect(proof(note).boundary).toBeUndefined()
  for (const parts of [[request, note], [note, request]]) {
    const result = proof(parts.join(','))
    expect(result.boundary).toEqual(expected)
    expect(result.evidence.clauses[parts.indexOf(note)]?.roles).toContain('finishing')
  }
})

it.each([
  '第31集P2的片尾你来做', '第31集P2只做配乐和字幕', '第31集P2视频我自己做,你只管剪辑',
  '先等我审成片,再生成第31集P2视频', '字幕定下来才生成第31集P2视频',
  request + ',字幕还没确认', request + ',先审成片再提交', request + ',先通知我再提交',
  request + ',配乐交给我,视频由同事生成', request + ',做完字幕再下单',
])('does not infer video authority from %s', (text) => {
  const result = proof(text)
  expect(result.boundary).toBeUndefined()
  expect(result.evidence.missing).toContain('immediate_action')
})

it.each([
  ['我负责第12集做成视频', '你负责剪辑'],
  ['我来把第12集做成视频', '你做片尾'],
  ['第12集我做', '你来剪辑'],
  ['第12集交给我做成视频', '配乐由你负责'],
  ['同事负责生成第12集视频', '你负责配乐'],
  ['第12集做成视频', '我负责,你负责字幕'],
  ['第12集做成视频', '由我负责,你负责剪辑'],
  ['我先负责把第12集做成视频', '你负责剪辑'],
  ['由小李负责第12集做成视频', '你负责剪辑'],
  ['我出第12集视频', '你负责剪辑'],
  ['第12集视频交给你做剪辑', '我负责配乐'],
  ['第12集做成视频交给你来审核', '你负责剪辑'],
  ['第12集做成视频', '你只负责剪辑'],
  ['我负责视频', '你负责剪辑,把第12集做成视频'],
  ['第12集视频你来做', '先等我确认'],
])('rejects reverse or conditional duties in either order: %s / %s', (task, duties) => {
  for (const text of [task + ',' + duties, duties + ',' + task]) {
    expect(proof(text).boundary).toBeUndefined()
    expect(proposalRelation(text, 'operator')).toBeUndefined()
  }
})

it.each([
  ['你负责第12集做成视频', '我负责剪辑'],
  ['你负责生成第12集视频', '同事负责配乐'],
  ['你负责把第12集做成视频', '我只负责配乐'],
  ['第12集视频交给你做', '我负责剪辑'],
  ['第12集做成视频交给你来', '字幕交给我'],
  ['请给我做第12集视频', '片尾我负责'],
  ['帮我生成第12集视频', '字幕我来做'],
])('distinguishes a beneficiary from a maker: %s / %s', (task, duties) => {
  const target = proof('生成第12集视频').boundary
  expect(target).toBeDefined()
  for (const text of [task + ',' + duties, duties + ',' + task]) {
    expect(proof(text).boundary).toEqual(target)
  }
})
