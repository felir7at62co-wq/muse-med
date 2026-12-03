import { StackActions, type NavigationAction, type NavigationState, type PartialState } from '@react-navigation/core'
import type { ChatTarget } from '../screens/TeamList.tsx'

// Components outside Stack.Navigator (the drawer and the notice banner) receive the
// NavigationContainer ref, which exposes CommonActions and dispatch but not stack
// helpers like popTo. Dispatching StackActions.popTo works from both the container
// and any screen or modal sheet inside the stack.
// Muse: the home page is the root, so a chat opens on top of what is shown when none is open
// (popTo would replace the page under it). A chat opened from the Inbox leaves the Inbox as its back destination.
export function openChat(navigation: { dispatch: (action: NavigationAction) => void; getState?: () => StateLike }, target?: ChatTarget) {
  const state = navigation.getState?.()
  const routes = state?.routes ?? []
  const inbox = routes[state?.index ?? 0]?.name === 'Needs'
  if (target !== undefined && navigation.getState !== undefined && (inbox || !routes.some(route => route.name === 'Chat'))) {
    navigation.dispatch(StackActions.push('Chat', target))
    return
  }
  navigation.dispatch(StackActions.popTo('Chat', target, target === undefined ? { merge: true } : undefined))
}

type StateLike = NavigationState | PartialState<NavigationState> | undefined

// Which chat is currently visible on top of the root stack, accounting for the
// launch state before explicit route params are set (where Chat falls back to the
// first Main Bot).
export function activeChatTarget(state: StateLike, fallbackBotId?: string): ChatTarget | undefined {
  const index = state?.index ?? 0
  const top = state?.routes?.[index]
  if (top?.name !== 'Chat') return undefined
  const params = top.params as Partial<ChatTarget> | undefined
  if ((params?.kind === 'bot' || params?.kind === 'room') && typeof params.id === 'string' && params.id !== '') {
    return { kind: params.kind, id: params.id }
  }
  return fallbackBotId ? { kind: 'bot', id: fallbackBotId } : undefined
}
