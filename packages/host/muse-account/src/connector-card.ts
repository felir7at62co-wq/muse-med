/** Read-only replay of connector cards in historical Sessions. No save, notice or follow-up is scheduled. */
import { MUSE_CONNECTORS, type MuseConnectorId } from '@deepseek-ai/dsh-muse-connector-token-mask'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

const CONNECTOR_CARD_KIND = 'muse_connector_card'
const NOTICE = 'muse-connector-card'

/**
 * The connector of a `muse_connector_token` result that shows a card.
 * @param meta - The result's presentation metadata.
 * @returns The connector, or undefined when the result shows no card.
 */
function connectorCardOf(meta: unknown): MuseConnectorId | undefined {
  if (typeof meta !== 'object' || meta === null || !('kind' in meta) || meta.kind !== CONNECTOR_CARD_KIND || !('connector' in meta)) return undefined
  const connector = meta.connector
  return MUSE_CONNECTORS.find(id => id === connector)
}

const cardSchema = z.object({
  connector: z.enum(MUSE_CONNECTORS),
  status: z.enum(['open', 'ready', 'expired', 'failed', 'saved-here']),
  reason: z.string().optional(),
  tail: z.string().optional(),
}).strict()
const viewSchema = z.object({ cards: z.record(z.string(), cardSchema) })
const stateSchema = z.object({
  view: viewSchema,
  /** Saved cards the model has not been told about, by call id, with the sequence number of their event. */
  pending: z.record(z.string(), z.number().int().nonnegative()),
})
const savedSchema = cardSchema.extend({ callId: z.string().min(1), status: z.enum(['ready', 'expired', 'failed', 'saved-here']) })

/** Fold state; `view` is also the Client wire value. */
export type ConnectorCardState = z.infer<typeof stateSchema>

const EMPTY: ConnectorCardState = { view: { cards: {} }, pending: {} }

/**
 * Cards from `muse_connector_token` results whose presentation metadata shows one, saved states from
 * `muse-account/connector-card` events, and the saved cards no notice has reported yet.
 */
export const connectorCardProjection: Omit<ProjectionDefinition<'museConnectorCards', ConnectorCardState>, 'wire'> & {
  readonly wire: NonNullable<ProjectionDefinition<'museConnectorCards', ConnectorCardState>['wire']>
} = {
  key: 'museConnectorCards', stateVersion: 1, stateSchema,
  init: () => EMPTY,
  apply: (state, event) => {
    switch (event.type) {
      case 'tool/result': {
        const connector = connectorCardOf(event.data.meta)
        const callId = event.data.message.toolCallId
        if (connector === undefined || event.data.message.isError === true || Object.hasOwn(state.view.cards, callId)) return state
        return { ...state, view: { cards: { ...state.view.cards, [callId]: { connector, status: 'open' } } } }
      }
      case 'muse-account/connector-card': {
        // A malformed record is skipped; throwing here would fail every later read of this Session.
        const saved = savedSchema.safeParse(event.data)
        if (!saved.success) return state
        const { callId, ...card } = saved.data
        return { view: { cards: { ...state.view.cards, [callId]: card } }, pending: { ...state.pending, [callId]: event.seq } }
      }
      case 'user/message': {
        if (event.data.source.kind !== NOTICE) return state
        const through = event.data.source.through
        const left = Object.entries(state.pending).filter(([, seq]) => seq > through)
        return left.length === Object.keys(state.pending).length ? state : { ...state, pending: Object.fromEntries(left) }
      }
      default:
        return state
    }
  },
  wire: { summary: false, viewSchema, view: state => state.view },
}
