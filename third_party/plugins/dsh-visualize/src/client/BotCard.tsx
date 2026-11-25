/**
 * The card inside a Bot's message bubble. A Bot team plugin that hides tool
 * rows declares the slot `bot.tool.card`, keyed by tool name, and gives the
 * card a place in the bubble of the words it goes with. The card says whether
 * it draws, so the bubble only makes room for one that does; the turn tail
 * then leaves the same card out.
 */

import { useLayoutEffect, useSyncExternalStore } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallOwnerProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { visualizeMetaFrom } from '../fragment.ts'
import { cardStateKey } from './card-state.ts'
import { useFollowingPath } from './data-bridge.ts'
import { documentLang, settingsLang, type VisualizeLocaleInjected } from './settings-locale.ts'
import { Frame, type VisualizePromptInjected } from './VisualizeCard.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** A tool call's card, inside the bubble of the words it goes with. `hold` says whether there is one to draw. */
    'bot.tool.card': {
      kind: 'keyed'
      scope: 'session'
      owner: { callId: string; turn: number; block: Extract<ToolCallOwnerProps, { phase: 'result' }>['block']; hold(this: void, draws: boolean): void }
    }
  }
}

/** The calls a bubble shows the card of. */
export interface BubbleCalls {
  add(callId: string): () => void
  has(callId: string): boolean
  subscribe(listener: () => void): () => void
}

/**
 * Build the register of cards shown in bubbles.
 * @returns the register.
 */
export function createBubbleCalls(): BubbleCalls {
  const calls = new Map<string, number>()
  const listeners = new Set<() => void>()
  const changed = (): void => { for (const listener of [...listeners]) listener() }
  return {
    add(callId) {
      calls.set(callId, (calls.get(callId) ?? 0) + 1)
      changed()
      return () => {
        const left = (calls.get(callId) ?? 1) - 1
        if (left > 0) calls.set(callId, left)
        else calls.delete(callId)
        changed()
      }
    },
    has: callId => calls.has(callId),
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

const NEVER = (): (() => void) => () => undefined

/**
 * Which of some calls a bubble shows the card of.
 * @param calls - the register, where there is one.
 * @param callIds - the calls.
 * @returns whether a bubble shows one of them now.
 */
export function useInBubble(calls: BubbleCalls | undefined, callIds: readonly string[]): (callId: string) => boolean {
  useSyncExternalStore(calls?.subscribe ?? NEVER, () => callIds.filter(callId => calls?.has(callId) === true).join('\n'))
  return callId => calls?.has(callId) === true
}

/** The settled card of one call; a card a later call of its turn patched draws there instead. */
export function BotCard({ callId, turn, block, hold, visualizePrompt, visualizeSession, visualizeLive, visualizeBubbles, useVisualizeLocale }: PropsRuntime<'bot.tool.card'> & VisualizePromptInjected & VisualizeLocaleInjected) {
  const lang = useVisualizeLocale?.(snapshot => settingsLang(snapshot.active)) ?? documentLang()
  const meta = visualizeMetaFrom(block.meta)
  const latest = useFollowingPath(visualizeLive, visualizeSession, turn, meta?.path, block.seq)
  const draws = meta !== undefined && latest
  useLayoutEffect(() => {
    hold(draws)
    return () => { hold(false) }
  }, [hold, draws])
  useLayoutEffect(() => draws ? visualizeBubbles?.add(callId) : undefined, [draws, visualizeBubbles, callId])
  if (!draws) return null
  return (
    <Frame
      meta={meta}
      callId={`bubble:${callId}`}
      prompt={visualizePrompt}
      stateKey={cardStateKey(visualizeSession, meta.path, callId)}
      place={{ live: visualizeLive, sessionId: visualizeSession, seq: block.seq, callId }}
      lang={lang}
    />
  )
}
