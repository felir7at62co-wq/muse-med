import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CommonActions, StackRouter, type NavigationAction } from '@react-navigation/routers'
import type { TeamState } from '../connection.ts'
import { openChat } from '../nav/open-chat.ts'
import { elapsedText, homeLists, rowTime } from './home.ts'

const team = {
  revision: 1,
  mainBotIds: ['chief'],
  bots: [
    { id: 'writer', name: '编剧', lastAt: 300 },
    { id: 'chief', name: '主理人', lastAt: 100 },
    { id: 'cutter', name: '剪辑', lastAt: 500 },
    { id: 'pinned', name: '数据', lastAt: 50, pinned: true },
    { id: 'gone', name: '旧的', lastAt: 900, hidden: true },
  ],
  rooms: [{ id: 'r1', name: '二组剧组群', lastAt: 400 }],
} as TeamState

test('the home page keeps the Main Bot on top, then pinned rows, then the latest first', () => {
  const { mains, entries } = homeLists(team)
  assert.deepEqual(mains.map(bot => bot.id), ['chief'], 'the Main Bot is on top whatever its time')
  assert.deepEqual(entries.map(entry => entry.item.id), ['pinned', 'cutter', 'r1', 'writer'])
  const found = homeLists(team, '剪')
  assert.deepEqual([found.mains.length, found.entries.map(entry => entry.item.id)], [0, ['cutter']])
})

test('a row shows the hour today, 昨天 yesterday and the date before', () => {
  const now = new Date(2026, 11, 2, 15, 30).getTime()
  assert.equal(rowTime(new Date(2026, 11, 2, 9, 5).getTime(), now, '昨天'), '09:05')
  assert.equal(rowTime(new Date(2026, 11, 1, 23, 59).getTime(), now, '昨天'), '昨天')
  assert.equal(rowTime(new Date(2026, 10, 28, 8, 0).getTime(), now, '昨天'), '11/28')
  assert.equal(rowTime(new Date(2025, 10, 28, 8, 0).getTime(), now, '昨天'), '2025/11/28')
  assert.equal(rowTime(undefined, now, '昨天'), '')
})

test('the Inbox writes waiting time as the desktop does', () => {
  assert.equal(elapsedText(5_000), '5s')
  assert.equal(elapsedText(130_000), '2m 10s')
  assert.equal(elapsedText(3_725_000), '1h 2m 5s')
})

test('a chat opens over the home page, and the stack keeps one chat', () => {
  const names = ['Home', 'Progress', 'Needs', 'Chat', 'BotDetails', 'Settings']
  const options = { routeNames: names, routeParamList: {}, routeGetIdList: {} }
  const router = StackRouter({ initialRouteName: 'Home' })
  let state = router.getRehydratedState(router.getInitialState(options), options)
  const container = {
    getState: () => state,
    dispatch(action: NavigationAction) {
      const next = router.getStateForAction(state, action as never, options)
      if (next !== null) state = router.getRehydratedState(next, options)
    },
  }
  const stack = () => state.routes.map(route => `${route.name}${(route.params as { id?: string } | undefined)?.id ? `:${(route.params as { id: string }).id}` : ''}`)
  openChat(container, { kind: 'bot', id: 'chief' })
  assert.deepEqual(stack(), ['Home', 'Chat:chief'])
  container.dispatch(CommonActions.navigate('BotDetails', { botId: 'chief' }))
  openChat(container, { kind: 'bot', id: 'writer' })
  assert.deepEqual(stack(), ['Home', 'Chat:writer'], 'another chat takes the open one\'s place')
  container.dispatch(CommonActions.goBack())
  container.dispatch(CommonActions.navigate('Needs'))
  openChat(container, { kind: 'room', id: 'r1', focus: 'approval-a1' })
  assert.deepEqual(stack(), ['Home', 'Needs', 'Chat:r1'], 'from the Inbox the chat opens over it, and back returns there')
})
