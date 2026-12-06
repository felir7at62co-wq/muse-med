/**
 * The connector token fill-in card that a `muse_connector_token` result draws, in a Bot's bubble (`bot.tool.card`) and in a
 * conversation's tool row (`tool.call.toolview`). The person types the token here and the card sends it to the account
 * Host, which stores it without the model or the Session seeing it; the Session's `museConnectorCards` projection then
 * says the card is saved, so a reopened page shows the saved state and offers no second save.
 */
import { useLayoutEffect, useState, type FormEvent } from 'react'
import { Button, DisclosureRow, IconLinkOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { MuseConnectorCard, MuseConnectorCardFailure, MuseConnectorCardResult } from '@deepseek-ai/dsh-muse-account/types'
import type { Text } from './resources.ts'
import drawer from './DrawerData.module.css'
import css from './ConnectorCard.module.css'

/** What a connector card registration injects. */
export interface ConnectorCardInjected {
  /**
   * Save a token typed into one card of the displayed Session.
   * @param callId - The call that showed the card.
   * @param token - What the person typed.
   * @param user - The 剧变 user id of a `jubian-billing` card.
   * @returns What saving did, or undefined when the reply was lost.
   */
  save: (callId: string, token: string, user: number | undefined) => Promise<MuseConnectorCardResult | undefined>
}

type Connector = MuseConnectorCard['connector']
type Key = Parameters<Text>[0]

/** The `kind` of the presentation metadata of a result that shows a card. */
const CARD_KIND = 'muse_connector_card'
const CONNECTORS: readonly Connector[] = ['nexus', 'drama-shell', 'jubian', 'jubian-billing']

const NAMES: { readonly [C in Connector]: Key } = {
  nexus: 'connectorNexus', 'drama-shell': 'connectorDramaShell', jubian: 'connectorJubian', 'jubian-billing': 'connectorJubianBilling',
}
const STATUSES: { readonly [S in Exclude<MuseConnectorCard['status'], 'open'>]: Key } = {
  ready: 'connectorCardReady', expired: 'connectorCardExpired', failed: 'connectorCardFailed', 'saved-here': 'connectorCardSavedHere',
}
/** What tells the person how to get a token, for the connectors where it is not obvious. */
const HOW_TO: { readonly [C in Connector]?: Key } = { jubian: 'connectorCardHowJubian' }
const FAILURES: { readonly [F in MuseConnectorCardFailure | 'lost']: Key } = {
  'unknown-card': 'connectorCardUnknownCard', 'not-owner': 'connectorCardNotOwner', 'invalid-token': 'connectorCardInvalidToken', 'invalid-user': 'connectorCardInvalidUser',
  'owner-only': 'connectorCardOwnerOnly', 'local-store-failed': 'connectorCardLocalStoreFailed', 'sign-in-required': 'connectorCardSignIn',
  'rate-limited': 'connectorCardRateLimited', 'not-configured': 'connectorCardNotConfigured', uncertain: 'connectorCardUncertain',
  unavailable: 'connectorCardUnavailable', lost: 'connectorCardLost',
}

/**
 * The connector of a result that shows a card.
 * @param meta - The result's presentation metadata, read from the Session log.
 * @returns The connector, or undefined when the result shows no card.
 */
export function connectorCardOf(meta: unknown): Connector | undefined {
  if (typeof meta !== 'object' || meta === null || !('kind' in meta) || meta.kind !== CARD_KIND || !('connector' in meta)) return undefined
  const connector = meta.connector
  return CONNECTORS.find(id => id === connector)
}

type Failure = { readonly code: MuseConnectorCardFailure | 'lost'; readonly reason?: string | undefined }

/** Props of one card body. */
export interface ConnectorCardProps extends ConnectorCardInjected {
  readonly t: Text
  readonly callId: string
  readonly connector: Connector
  /** The card as the Session's projection reads it; absent until the projection arrives. */
  readonly card: MuseConnectorCard | undefined
}

/**
 * The card: a token field (and a 剧变 user id field for the billing token) until it is saved, then what saving found.
 * @param props - The card, its projected state, the save and the translator.
 * @returns The form or the saved state.
 */
export function ConnectorCard({ t, callId, connector, card, save }: ConnectorCardProps) {
  const [token, setToken] = useState('')
  const [user, setUser] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure>()
  const [saved, setSaved] = useState<MuseConnectorCard>()
  const name = t(NAMES[connector])
  const howTo = HOW_TO[connector]
  const shown = card !== undefined && card.status !== 'open' ? card : saved
  if (shown !== undefined && shown.status !== 'open') {
    return <section className={css.card} aria-label={t('connectorCardSaved', { name })}>
      <p className={css.title}>{t('connectorCardSaved', { name })}</p>
      <p className={css.status}>{t(STATUSES[shown.status])}{shown.tail === undefined ? '' : ` ${t('connectorCardTail', { tail: shown.tail })}`}</p>
      {shown.reason !== undefined && <p className={drawer.quiet}>{t('connectorCardReason', { reason: shown.reason })}</p>}
      {shown.status === 'expired' && howTo !== undefined && <p className={drawer.quiet}>{t(howTo)}</p>}
    </section>
  }
  const billing = connector === 'jubian-billing'
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setFailure(undefined)
    try {
      const result = await save(callId, token, billing && user.trim() !== '' ? Number(user) : undefined)
      if (result === undefined) setFailure({ code: 'lost' })
      else if (result.status === 'saved') {
        setToken('')
        setSaved(result.card)
      } else setFailure(result)
    } finally {
      setBusy(false)
    }
  }
  const title = t('connectorCardTitle', { name })
  return <form className={css.card} aria-label={title} onSubmit={(event) => { void submit(event) }}>
    <p className={css.title}>{title}</p>
    <label className={css.field}>{t('connectorCardToken')}
      <Input type="password" autoComplete="off" spellCheck={false} value={token} disabled={busy} onChange={(event) => { setToken(event.target.value) }} />
    </label>
    {billing && <label className={css.field}>{t('connectorCardUser')}
      <Input inputMode="numeric" autoComplete="off" value={user} disabled={busy} onChange={(event) => { setUser(event.target.value) }} />
    </label>}
    {howTo !== undefined && <p className={drawer.quiet}>{t(howTo)}</p>}
    <p className={drawer.quiet}>{t('connectorCardNote')}</p>
    {failure !== undefined && <p className={drawer.failure} role="alert">
      {t(FAILURES[failure.code])}{failure.reason === undefined ? '' : ` ${t('connectorCardReason', { reason: failure.reason })}`}
    </p>}
    <div className={css.foot}>
      <Button type="submit" size="sm" disabled={busy || token.trim() === ''}>{t(busy ? 'connectorCardSaving' : 'connectorCardSave')}</Button>
    </div>
  </form>
}

/**
 * The card in a Bot's message bubble; a call whose result shows no card draws nothing and says so through `hold`.
 * @param props - The settled call, the bubble's `hold`, the Session's projections and the injected save.
 * @returns The card, or nothing.
 */
export function BotConnectorCard(props: PropsRuntime<'bot.tool.card'> & PropsLocale<'museData'> & ConnectorCardInjected) {
  const { block, hold, callId, t, save } = props
  const connector = block.isError ? undefined : connectorCardOf(block.meta)
  const card = props.useProjection('museConnectorCards', view => (view !== undefined && Object.hasOwn(view.cards, callId) ? view.cards[callId] : undefined))
  const draws = connector !== undefined
  useLayoutEffect(() => { hold(draws) }, [hold, draws])
  if (connector === undefined) return null
  return <ConnectorCard t={t} callId={callId} connector={connector} card={card} save={save} />
}

/**
 * The card as a conversation's tool row: a running row until the call settles, the card when the result shows one, and a
 * row that opens to the result text otherwise. The row never shows the call's arguments, which may hold a token.
 * @param props - The tool call at its current stage, the Session's projections and the injected save.
 * @returns The row or the card.
 */
export function ToolConnectorCard(props: ToolCallViewProps & PropsLocale<'museData'> & ConnectorCardInjected) {
  const { t, save, callId } = props
  const [open, setOpen] = useState(false)
  const settled = props.phase === 'result' ? props.block : undefined
  const connector = settled === undefined || settled.isError ? undefined : connectorCardOf(settled.meta)
  const card = props.useProjection('museConnectorCards', view => (view !== undefined && Object.hasOwn(view.cards, callId) ? view.cards[callId] : undefined))
  if (connector !== undefined) return <ConnectorCard t={t} callId={callId} connector={connector} card={card} save={save} />
  const text = settled === undefined ? '' : settled.content.flatMap(item => (item.type === 'text' ? [item.text] : [])).join('\n')
  return <DisclosureRow title={t('connectorRow')} icon={<IconLinkOutlineRegular size={14} />} running={settled === undefined}
    open={open && text !== ''} expandable={text !== ''} expandOnRowClick onToggle={() => { setOpen(value => !value) }}
    collapsedContent={settled === undefined ? <span className={drawer.quiet}>{t('loading')}</span> : undefined}>
    <pre className={drawer.quiet}>{text}</pre>
  </DisclosureRow>
}
