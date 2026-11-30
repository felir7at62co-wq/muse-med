/** Read the latest verified Data Station board under the current Muse Desktop login. */

import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { readMuseAccountJson } from './account-details.ts'
import { readMuseSession } from './session.ts'
import type { MuseDataBoardChoice, MuseDataBoardPreview, MuseDataBoardRankingRequest, MuseDataBoardWorkId } from './types.ts'

const memberPath = '/data/api/muse-client/data/'
const platform = 'hongguo'
const previewRows = 3
const boardNames: Readonly<Record<MuseDataBoardChoice, string>> = { comprehensive: '综合热播榜', comic: '漫剧热播榜' }

const name = z.string().trim().min(1).max(300).regex(/^[^\p{Cc}]+$/u)
const boardDirectory = z.object({ boards: z.array(name), defaultBoard: name.nullable() })
const boardPeriod = z.object({
  platform: z.literal(platform), board: name, period: z.literal('day'), origin: z.literal('live'), date: z.iso.date(),
  days: z.array(z.object({ date: z.iso.date() })).max(1),
  items: z.array(z.object({
    position: z.number().int().positive().nullable(),
    work: z.object({
      origin: z.literal('live'), title: name.nullable(),
      id: z.string().regex(/^hongguo:[A-Za-z0-9_-]{1,64}$/u).transform(value => brandString<MuseDataBoardWorkId>(value)),
    }),
  })),
})

/** Fixed Data Board failures independent of the upstream payload. */
export class MuseDataBoardError extends Error {
  /** @param code - Failure suitable for the conversation renderer. */
  constructor(readonly code: 'sign-in-required' | 'unavailable') {
    super(`Muse Data Board: ${code}`)
  }
}

interface Options {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
}

/** Member-protocol reads bound to one product Host and its current account. */
export class MuseDataBoardClient {
  private readonly stop = new AbortController()
  private readonly pending = new Set<Promise<MuseDataBoardPreview>>()

  /** @param options - Validated account origin, private session location and read deadline. */
  constructor(private readonly options: Options) {}

  /**
   * Fetch the newest recorded day for the official default Hongguo board.
   * @param caller - Conversation card's transport signal.
   * @returns The board name, Beijing date and first three published entries while the login remains current.
   */
  async preview(caller: AbortSignal): Promise<MuseDataBoardPreview> {
    return await this.read(caller)
  }

  /**
   * Fetch the latest daily ranking preview for a selected Hongguo board.
   * @param request - The supported board selected by the reader.
   * @param caller - Cancellation for the request.
   * @returns The recorded date and first three published rows in source order while the login remains current.
   */
  async ranking(request: MuseDataBoardRankingRequest, caller: AbortSignal): Promise<MuseDataBoardPreview> {
    return await this.read(caller, boardNames[request.board])
  }

  private async read(caller: AbortSignal, boardName?: string): Promise<MuseDataBoardPreview> {
    const signal = AbortSignal.any([caller, this.stop.signal, AbortSignal.timeout(this.options.requestTimeoutMs)])
    const read = this.readRanking(signal, boardName)
    this.pending.add(read)
    try { return await read }
    finally { this.pending.delete(read) }
  }

  /** Cancel active reads and settle them before releasing the account Host. */
  async dispose(): Promise<void> {
    this.stop.abort()
    await Promise.allSettled([...this.pending])
  }

  private async readRanking(signal: AbortSignal, selectedBoard?: string): Promise<MuseDataBoardPreview> {
    signal.throwIfAborted()
    const { baseUrl, sessionFile } = this.options
    const login = await readMuseSession(sessionFile, baseUrl)
    if (login === null) throw new MuseDataBoardError('sign-in-required')
    const token = login.cookie.slice('__Host-muse='.length)
    const current = async (): Promise<void> => {
      const saved = await readMuseSession(sessionFile, baseUrl)
      signal.throwIfAborted()
      if (saved?.revision !== login.revision) throw new MuseDataBoardError('unavailable')
    }

    let board = selectedBoard
    if (board === undefined) {
      const directory = boardDirectory.parse(await this.request('boards', { platform }, token, signal))
      await current()
      const preferred = directory.defaultBoard
      board = preferred !== null && directory.boards.includes(preferred) ? preferred : directory.boards[0]
    }
    if (board === undefined) return { boardName: '', date: null, rows: [] }
    const period = boardPeriod.parse(await this.request('boards/period', { platform, board, period: 'day' }, token, signal))
    await current()
    if (period.board !== board) throw new MuseDataBoardError('unavailable')
    if (period.days.length === 0 && period.items.length === 0) return { boardName: board, date: null, rows: [] }
    if (period.days[0]?.date !== period.date) throw new MuseDataBoardError('unavailable')
    const rows = period.items.slice(0, previewRows).map(({ position, work }) => ({ id: work.id, position, title: work.title }))
    return { boardName: board, date: period.date, rows }
  }

  private async request(path: 'boards' | 'boards/period', query: Record<string, string>, token: string, signal: AbortSignal): Promise<unknown> {
    const url = new URL(memberPath + path, this.options.baseUrl)
    url.search = new URLSearchParams({ ...query, origin: 'live' }).toString()
    signal.throwIfAborted()
    const response = await (this.options.fetcher ?? fetch)(url, { method: 'GET', redirect: 'error', cache: 'no-store', signal,
      headers: { accept: 'application/json', 'x-muse-account-token': token } })
    try {
      if (response.status === 401) throw new MuseDataBoardError('sign-in-required')
      if (!response.ok || response.redirected || (response.url && response.url !== url.href)
        || response.headers.get('x-muse-data-authenticated') !== '1'
        || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new MuseDataBoardError('unavailable')
      }
      const json = await readMuseAccountJson(response)
      if (JSON.stringify(json).includes(token)) throw new MuseDataBoardError('unavailable')
      return json
    } finally {
      if (!response.bodyUsed) {
        try { await response.body?.cancel() }
        catch (_error) { /* A disconnected response may already have closed its unread body. */ }
      }
    }
  }
}
