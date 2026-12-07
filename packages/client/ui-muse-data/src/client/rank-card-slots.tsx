/** Where the rank card draws: a Bot's message bubble (`bot.tool.card`) and a conversation's tool row (`tool.call.toolview`). */
import { useLayoutEffect, useState } from 'react'
import { DisclosureRow, IconDatabaseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ToolCallOwnerProps, ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { RankCard, rankCardOf, type RankCompose } from './RankCard.tsx'
import drawer from './DrawerData.module.css'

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

/** What a rank card registration injects. */
export interface RankCardInjected {
  useAccountEpoch: <T>(select: (value: number) => T) => T
}

/**
 * The card's message box: 引用 adds a quote; 让 Muse 看这份 fills an empty draft, else adds a quote.
 * @param inputActions - The session's input actions.
 * @param empty - Whether the draft is blank.
 * @returns The message box.
 */
function composeOf(inputActions: InputActions, empty: boolean): RankCompose {
  return {
    quote: (text, summary) => { inputActions.insertQuote(text, summary) },
    ask: (text, summary) => {
      if (empty) inputActions.setDraft(text)
      else inputActions.insertQuote(text, summary)
    },
  }
}

/**
 * The rank card in a Bot's message bubble; a call whose result carries no card draws nothing and says so through `hold`.
 * @param props - The settled call, the bubble's `hold` and the injected reads.
 * @returns The card, or nothing.
 */
export function BotRankCard(props: PropsRuntime<'bot.tool.card'> & PropsLocale<'museData'> & RankCardInjected) {
  const { block, hold, t, useResource, useAccountEpoch } = props
  const compose = composeOf(props.inputActions, props.useInput(state => state.draft.trim() === ''))
  const card = block.isError ? undefined : rankCardOf(block.meta)
  const draws = card !== undefined
  useLayoutEffect(() => { hold(draws) }, [hold, draws])
  if (card === undefined) return null
  return <RankCard t={t} useResource={useResource} useAccountEpoch={useAccountEpoch} card={card} compose={compose} />
}

/**
 * The rank card as a conversation's tool row: a running row until the call settles, the card after it, and a row that opens
 * to the result text otherwise.
 * @param props - The tool call at its current stage and the injected reads.
 * @returns The row or the card.
 */
export function ToolRankCard(props: ToolCallViewProps & PropsLocale<'museData'> & RankCardInjected) {
  const { t, useResource, useAccountEpoch } = props
  const [open, setOpen] = useState(false)
  const compose = composeOf(props.inputActions, props.useInput(state => state.draft.trim() === ''))
  const settled = props.phase === 'result' ? props.block : undefined
  const card = settled === undefined || settled.isError ? undefined : rankCardOf(settled.meta)
  if (card !== undefined) {
    return <RankCard t={t} useResource={useResource} useAccountEpoch={useAccountEpoch} card={card} compose={compose} />
  }
  const reason = settled === undefined ? '' : settled.content.flatMap(item => (item.type === 'text' ? [item.text] : [])).join('\n')
  return <DisclosureRow title={t('rankCardTitle')} icon={<IconDatabaseOutlineRegular size={14} />} running={settled === undefined}
    open={open && reason !== ''} expandable={reason !== ''} expandOnRowClick onToggle={() => { setOpen(value => !value) }}
    collapsedContent={<span className={drawer.quiet}>{t(settled === undefined ? 'loading' : 'dataFailed')}</span>}>
    <pre className={drawer.quiet}>{reason}</pre>
  </DisclosureRow>
}
