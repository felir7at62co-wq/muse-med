/**
 * The `output` of a tool whose result carries a `card` for the person's screen. The card goes to the surface as
 * presentation metadata; the model reads the result without it, so a card's rows and form fields do not spend the
 * Session's context.
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** `output` for a tool whose JSON result may hold a `card`: the model gets the result without it, the screen gets the card. */
export const CARD_RESULT_OUTPUT = {
  schema: { type: 'json' },
  render: (_args: unknown, value: JsonValue) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return [{ type: 'text' as const, text: JSON.stringify(value) }]
    const { card: _card, ...result } = value
    return [{ type: 'text' as const, text: JSON.stringify(result) }]
  },
  presentationMeta: (_args: unknown, value: JsonValue) => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value['card'] : undefined),
} as const
