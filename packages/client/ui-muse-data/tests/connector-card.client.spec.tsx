// @vitest-environment jsdom
/** The connector token fill-in card a `muse_connector_token` result draws: the form, the save, the saved state and the failures. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { MuseConnectorCard, MuseConnectorCardResult, MuseConnectorCardView } from '@deepseek-ai/dsh-muse-account/types'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { afterEach, expect, it, vi } from 'vitest'
import { BotConnectorCard, ConnectorCard, connectorCardOf, ToolConnectorCard, type ConnectorCardInjected } from '../src/client/ConnectorCard.tsx'
import { ConnectorHistoryRow } from '../src/client/ConnectorHistoryRow.tsx'
import { en } from '../src/client/locales.ts'

const FAKE = 'fake-token-0000-1234'

afterEach(cleanup)

const t = makeTranslate(en)
const meta = (connector: string) => ({ kind: 'muse_connector_card', connector })

/** A save that answers `results` in order, then the last one again. */
function saver(...results: (MuseConnectorCardResult | undefined)[]) {
  let n = 0
  return vi.fn<ConnectorCardInjected['save']>(async () => await Promise.resolve(results[Math.min(n++, results.length - 1)]))
}

/** Type into the token field (and the user id field when there is one) and press Save. */
async function fill(view: ReturnType<typeof render>, token: string, user?: string): Promise<void> {
  fireEvent.change(view.getByLabelText(en.connectorCardToken), { target: { value: token } })
  if (user !== undefined) fireEvent.change(view.getByLabelText(en.connectorCardUser), { target: { value: user } })
  await act(async () => { fireEvent.click(view.getByRole('button', { name: en.connectorCardSave })) })
}

it('takes the token in a password field, saves it for its call and then shows what saving found without the token', async () => {
  const save = saver({ status: 'saved', card: { connector: 'nexus', status: 'ready', tail: '1234' } })
  const view = render(<ConnectorCard t={t} callId="call-1" connector="nexus" card={{ connector: 'nexus', status: 'open' }} save={save} />)
  expect(view.getByRole('form', { name: 'Enter your Spend token' })).toBeTruthy()
  const field = view.getByLabelText(en.connectorCardToken)
  expect(field.getAttribute('type')).toBe('password')
  expect(field.getAttribute('autocomplete')).toBe('off')
  expect(view.queryByLabelText(en.connectorCardUser)).toBeNull()
  expect(view.getByText(en.connectorCardNote)).toBeTruthy()
  expect((view.getByRole('button', { name: en.connectorCardSave }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(field, { target: { value: '   ' } })
  expect((view.getByRole('button', { name: en.connectorCardSave }) as HTMLButtonElement).disabled).toBe(true)
  await fill(view, FAKE)
  expect(save).toHaveBeenCalledWith('call-1', FAKE, undefined)
  expect(view.queryByRole('form')).toBeNull()
  expect(view.getByRole('region', { name: 'Spend token saved' }).textContent).toBe('Spend token savedConnected. Ends in 1234')
  expect(view.container.textContent).not.toContain(FAKE)
})

it('tells how to get a 剧变 account token on its card, and again when the saved token is expired, and says nothing of the kind elsewhere', async () => {
  const save = saver({ status: 'saved', card: { connector: 'jubian', status: 'expired', reason: 'expired' } })
  const view = render(<ConnectorCard t={t} callId="call-1" connector="jubian" card={{ connector: 'jubian', status: 'open' }} save={save} />)
  expect(view.getByText(en.connectorCardHowJubian).textContent).toContain('Admin-Token')
  await fill(view, FAKE)
  expect(view.getByText(en.connectorCardHowJubian)).toBeTruthy()
  for (const connector of ['nexus', 'drama-shell', 'jubian-billing'] as const) {
    const other = render(<ConnectorCard t={t} callId="call-9" connector={connector} card={{ connector, status: 'open' }} save={save} />)
    expect(other.container.textContent).not.toContain('Admin-Token')
    other.unmount()
  }
  const ready = render(<ConnectorCard t={t} callId="call-8" connector="jubian" card={{ connector: 'jubian', status: 'ready', tail: '1234' }} save={save} />)
  expect(ready.container.textContent).not.toContain('Admin-Token')
})

it('asks the billing card for a user id and sends it as a number, or nothing when it is left empty', async () => {
  const save = saver({ status: 'not-saved', code: 'invalid-user' })
  const view = render(<ConnectorCard t={t} callId="call-2" connector="jubian-billing" card={undefined} save={save} />)
  await fill(view, FAKE, ' 42 ')
  expect(save).toHaveBeenLastCalledWith('call-2', FAKE, 42)
  await fill(view, FAKE, ' ')
  expect(save).toHaveBeenLastCalledWith('call-2', FAKE, undefined)
  expect(view.getByRole('alert').textContent).toBe(en.connectorCardInvalidUser)
  expect((view.getByLabelText(en.connectorCardToken) as HTMLInputElement).value).toBe(FAKE)
})

it('says why a save failed, with the reason the server gave, and that a lost reply saved nothing it knows of', async () => {
  const save = saver({ status: 'not-saved', code: 'uncertain', reason: 'timed out' }, undefined, { status: 'not-saved', code: 'owner-only' })
  const view = render(<ConnectorCard t={t} callId="call-3" connector="jubian" card={undefined} save={save} />)
  await fill(view, FAKE)
  expect(view.getByRole('alert').textContent).toBe(`${en.connectorCardUncertain} Reason: timed out`)
  await fill(view, FAKE)
  expect(view.getByRole('alert').textContent).toBe(en.connectorCardLost)
  await fill(view, FAKE)
  expect(view.getByRole('alert').textContent).toBe(en.connectorCardOwnerOnly)
  expect(view.getByRole('form')).toBeTruthy()
})

it('disables the form while a save is on its way', async () => {
  let answer: (result: MuseConnectorCardResult) => void = () => undefined
  const save = vi.fn<ConnectorCardInjected['save']>(async () => await new Promise((resolve) => { answer = resolve }))
  const view = render(<ConnectorCard t={t} callId="call-4" connector="drama-shell" card={undefined} save={save} />)
  fireEvent.change(view.getByLabelText(en.connectorCardToken), { target: { value: FAKE } })
  fireEvent.click(view.getByRole('button', { name: en.connectorCardSave }))
  expect((view.getByRole('button', { name: en.connectorCardSaving }) as HTMLButtonElement).disabled).toBe(true)
  expect((view.getByLabelText(en.connectorCardToken) as HTMLInputElement).disabled).toBe(true)
  await act(async () => { answer({ status: 'saved', card: { connector: 'drama-shell', status: 'saved-here', reason: 'gateway signed out' } }) })
  expect(view.getByRole('region').textContent).toBe(`Drama Shell token saved${en.connectorCardSavedHere}Reason: gateway signed out`)
})

it('shows a card the Session already saved as saved, so a reopened page offers no second save', () => {
  const save = saver()
  for (const [status, text] of [['expired', en.connectorCardExpired], ['failed', en.connectorCardFailed]] as const) {
    const view = render(<ConnectorCard t={t} callId="call-5" connector="nexus" card={{ connector: 'nexus', status }} save={save} />)
    expect(view.getByRole('region').textContent).toBe(`Spend token saved${text}`)
    expect(view.queryByRole('form')).toBeNull()
    cleanup()
  }
  expect(save).not.toHaveBeenCalled()
})

it('reads the card only from presentation metadata of the card kind with a known connector', () => {
  expect(connectorCardOf(meta('jubian'))).toBe('jubian')
  for (const bare of [undefined, null, 'muse_connector_card', { kind: 'muse_connector_card' }, { kind: 'other', connector: 'nexus' }, meta('github')]) {
    expect(connectorCardOf(bare)).toBeUndefined()
  }
})

type Block = Extract<ToolCallViewProps, { phase: 'result' }>['block']
const ARGS = JSON.stringify({ action: 'save', connector: 'nexus', token: FAKE })
const result = (data: unknown, isError = false, text = 'Saved. Ends in 1234'): Block => ({
  kind: 'tool-result', seq: 1, time: 1, callId: 'call-1', name: 'muse_connector_token', args: PartialArguments.EMPTY,
  call: { name: 'muse_connector_token', argsRaw: ARGS }, callTime: 0, content: text === '' ? [] : [{ type: 'text', text }], isError, meta: data, subCalls: [],
})

/** The Session projections a slot reads: the card view of `cards`, or none yet. */
function projections(cards?: Record<string, MuseConnectorCard>) {
  const view: MuseConnectorCardView | undefined = cards === undefined ? undefined : { cards }
  return { useProjection: (key: string, select: (value: MuseConnectorCardView | undefined) => unknown) => (key === 'museConnectorCards' ? select(view) : undefined) }
}

it('shows only the localized summary for a historical call, even with raw arguments and a legacy card result', () => {
  const view = render(<ConnectorHistoryRow {...{ t, phase: 'result', block: result(meta('nexus'), false, FAKE),
    callId: 'call-1', toolName: 'muse_connector_token', openFile: vi.fn(), loadImage: vi.fn(),
    ...projections() } as Parameters<typeof ConnectorHistoryRow>[0]} />)
  expect(view.getByText(en.connectorRow)).toBeTruthy()
  expect(view.container.outerHTML).not.toContain(FAKE)
  expect(view.container.querySelector('form, input, button')).toBeNull()
})

it('draws the card in a Bot bubble only for a result that shows one, with the saved state the Session projects', () => {
  const hold = vi.fn()
  const save = saver()
  const bot = (block: Block, cards?: Record<string, MuseConnectorCard>) => <BotConnectorCard {...{ t, save, callId: 'call-1', turn: 1, hold, block,
    ...projections(cards) } as Parameters<typeof BotConnectorCard>[0]} />
  const view = render(bot(result(meta('nexus'))))
  expect(view.getByRole('form', { name: 'Enter your Spend token' })).toBeTruthy()
  expect(hold).toHaveBeenLastCalledWith(true)
  view.rerender(bot(result(meta('nexus')), { other: { connector: 'jubian', status: 'ready' }, 'call-1': { connector: 'nexus', status: 'ready', tail: '9999' } }))
  expect(view.getByRole('region').textContent).toBe('Spend token savedConnected. Ends in 9999')
  view.rerender(bot(result(meta('nexus'), true)))
  expect(view.container.textContent).toBe('')
  expect(hold).toHaveBeenLastCalledWith(false)
  view.rerender(bot(result(undefined)))
  expect(view.container.textContent).toBe('')
})

it('draws a running row, then the card or a row that opens to the result text, and never shows the arguments', () => {
  const save = saver()
  const tool = (phase: Partial<ToolCallViewProps>, cards?: Record<string, MuseConnectorCard>) => <ToolConnectorCard {...{ t, save, callId: 'call-1',
    toolName: 'muse_connector_token', openFile: vi.fn(), loadImage: vi.fn(), ...projections(cards), ...phase } as Parameters<typeof ToolConnectorCard>[0]} />
  const view = render(tool({ phase: 'start', block: { phase: 'start', args: PartialArguments.EMPTY, callId: 'call-1', name: 'muse_connector_token',
    argsRaw: ARGS, turn: 1, step: 1, time: 0, subCalls: [] } }))
  expect(view.getAllByText(en.loading).length).toBeGreaterThan(0)
  expect(view.container.textContent).not.toContain(FAKE)
  view.rerender(tool({ phase: 'result', block: { ...result(undefined), content: [{ type: 'reasoning', text: 'Not shown' }, { type: 'text', text: 'Saved. Ends in 1234' }] } }))
  fireEvent.click(view.getByRole('button', { name: /Connector token/u }))
  expect(view.getByText('Saved. Ends in 1234')).toBeTruthy()
  expect(view.queryByText(/Not shown/u)).toBeNull()
  expect(view.container.textContent).not.toContain(FAKE)
  view.rerender(tool({ phase: 'result', block: result(undefined, false, '') }))
  expect(view.queryByText('Saved. Ends in 1234')).toBeNull()
  view.rerender(tool({ phase: 'result', block: result(meta('jubian'), true, 'Not owner') }))
  expect(view.queryByRole('form')).toBeNull()
  view.rerender(tool({ phase: 'result', block: result(meta('jubian')) }))
  expect(view.getByRole('form', { name: 'Enter your Jubian account token' })).toBeTruthy()
  view.rerender(tool({ phase: 'result', block: result(meta('jubian')) }, { 'call-1': { connector: 'jubian', status: 'expired' } }))
  expect(view.getByRole('region').textContent).toBe(`Jubian account token saved${en.connectorCardExpired}${en.connectorCardHowJubian}`)
})
