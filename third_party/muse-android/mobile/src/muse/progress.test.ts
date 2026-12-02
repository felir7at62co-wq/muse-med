import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TeamState } from '../connection.ts'
import { crewOf, durationText, mineOf, type ConsoleTask } from './progress.ts'

const now = new Date(2026, 11, 2, 15, 0).getTime()
const today = new Date(2026, 11, 2, 0, 0).getTime()

test('「我的」 lists what waits on the user, then what failed today, then what runs, and counts what finished today', () => {
  const team = {
    revision: 1,
    bots: [
      {
        id: 'whale', name: '转写', tasks: [
          { id: 't1', title: '转写 · 闪婚老公是大佬', status: 'running', sessionId: 's1', startedAt: now - 40 * 60_000 },
          { id: 't2', title: '转写 · 旧剧', status: 'completed', sessionId: 's1', endedAt: today + 1000 },
          { id: 't3', title: '转写 · 昨天的', status: 'completed', sessionId: 's1', endedAt: today - 1000 },
        ],
      },
      { id: 'chief', name: '主理人', tasks: [{ id: 't4', title: '分镜 · 误入婚房', status: 'waiting_approval', sessionId: 's2', summary: '确认花钱' }] },
      {
        id: 'cutter', name: '剪辑', tasks: [
          { id: 't5', title: '出片 · 第 7 集', status: 'failed', sessionId: 's3', roomId: 'r1', endedAt: today + 5000, error: '模型超时' },
          { id: 't6', title: '出片 · 上周', status: 'failed', sessionId: 's3', endedAt: today - 86_400_000 },
        ],
      },
      { id: 'writer', name: '编剧' },
    ],
    work: { bots: { writer: { said: '在写第 3 集' }, whale: { tool: 'bash' } } },
  } as TeamState
  const { rows, doneToday } = mineOf(team, now)
  assert.deepEqual(rows.map(row => [row.key, row.state]), [['chief:t4', 'waiting'], ['cutter:t5', 'failed'], ['whale:t1', 'running'], ['writer:chat', 'running']])
  assert.equal(doneToday, 1, 'yesterday\'s finished task is not counted')
  assert.equal(rows[1].line, '模型超时')
  assert.deepEqual(rows[1].target, { kind: 'room', id: 'r1' }, 'a task in a group opens the group')
  assert.equal(rows[3].title, '在写第 3 集', 'a Bot at work in its chat shows what it said')
  assert.ok(!rows.some(row => row.key === 'whale:chat'), 'a Bot with a running task is listed once')
})

test('「组里」 shows only the people the console names, the account itself first, overdue dramas first', () => {
  const rows: ConsoleTask[] = [
    { id: 1, title: '误入婚房', editor: 'me', gens: ['lin'], due: '2026-12-05', stage: { name: '出片', done: 5, total: 20 } },
    { id: 2, title: '离婚后她惊艳全城', editor: 'jie', due: '2026-12-01', stage: { name: '出片', done: 48, total: 60 } },
    { id: 3, title: '闪婚老公是大佬', editor: 'me', asset: 'stranger', due: '2026-12-09', stage: { name: '剧本' } },
    { id: 4, title: '交过了', editor: 'me', delivered: '2026-11-30', stage: { name: '交付' } },
  ]
  const people = crewOf({ rows, names: { lin: '小林', jie: '阿杰' } }, { id: 'me', name: '张三' }, '2026-12-02')
  assert.deepEqual(people.map(person => [person.name, person.me, person.tasks.map(task => task.id)]), [
    ['张三', true, [1, 3]],
    ['阿杰', false, [2]],
    ['小林', false, [1]],
  ], 'someone the console does not name for this account (stranger) is left out; the others in Chinese order')
  assert.deepEqual(people[1].tasks[0], { id: 2, title: '离婚后她惊艳全城', stage: '出片', done: 48, total: 60, due: '2026-12-01', overdue: true })
  assert.equal(people[0].tasks[1].total, undefined, 'a stage without counts has no bar')
  const before = crewOf({ rows }, { id: 'me', name: '张三' }, '2026-12-02')
  assert.deepEqual(before.map(person => person.name), ['张三'], 'before the console names people, only the account itself is shown')
})

test('a running time is in minutes, or hours and minutes', () => {
  const minutes = (count: number) => `${count} 分钟`
  const hours = (h: number, m: number) => `${h} 小时 ${m} 分钟`
  assert.equal(durationText(40 * 60_000, minutes, hours), '40 分钟')
  assert.equal(durationText(125 * 60_000, minutes, hours), '2 小时 5 分钟')
  assert.equal(durationText(5_000, minutes, hours), '1 分钟')
})
