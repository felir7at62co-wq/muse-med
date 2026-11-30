import { expect, it } from 'vitest'
import { requestedProjectProgress } from '../src/client/project-progress-request.ts'

it.each([
  '看一下项目 4543 的出片进度',
  '查一下剧变测试项目 4543 的出片进度',
  '项目编号 4543 的镜头生成状态',
  'Check the production progress for project #4543',
])('recognizes a project production query (%s)', (text) => {
  expect(requestedProjectProgress([{ type: 'text', text }])).toBe(4543)
})

it.each([
  '打开项目 4543',
  '暂不看项目 4543 的出片进度',
  '实现项目 4543 的出片进度卡',
  '查看项目 4543 和项目 4544 的出片进度',
  '看看刚完成的镜头',
  '查看项目 4543.1 的出片进度',
  '> 看一下项目 4543 的出片进度',
])('keeps ambiguous and non-progress messages out of the progress card (%s)', (text) => {
  expect(requestedProjectProgress([{ type: 'text', text }])).toBeUndefined()
})
