/** Latest Data Board ranking snapshot for a committed conversation request. */
import type { MuseDataBoardChoice, MuseDataBoardPreview } from '@deepseek-ai/dsh-muse-account/types'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface ResourceProtocolMap {
    /** The latest collected ranking preview for the selected Hongguo board. */
    'muse-data-board': MuseDataBoardPreview
  }
}

/**
 * Resolve one snapshot per request and selection.
 * @param requestId - ID of the committed message requesting the preview.
 * @param board - Selected Hongguo board.
 * @returns Resource address for the selected board in this card.
 */
export function dataBoardRankingAddress(requestId: string, board: MuseDataBoardChoice): string {
  return `dsh-resource://muse-data-board/${board}/${encodeURIComponent(requestId)}`
}

/**
 * Read a board key from a selector or resource address.
 * @param value - Candidate key at the string boundary.
 * @returns Supported key, when recognized.
 */
export function dataBoardChoice(value: string | undefined): MuseDataBoardChoice | undefined {
  return value === 'comprehensive' || value === 'comic' ? value : undefined
}
