/**
 * DS Bot's transcription-release store over the console's append-only record, provided as `museReleaseStore`.
 *
 * DS Bot reads and appends releases through it when its Host config `transcribeReleaseStore` is `service`. The rows live in
 * the console, where a Bot's shell cannot change them; the console records the account and the time it received each row,
 * and refuses every update and delete. A failure to reach the console is thrown as the console client's coded failure, and
 * DS Bot refuses the release call it was for; nothing is kept locally to send later.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { MuseConsoleClient, MuseReleaseRow } from './console.ts'

/** The store DS Bot's releases read and append through. */
export interface MuseReleaseStore {
  /**
   * Every release row of this account, oldest first.
   * @returns All rows, read page by page to the end.
   */
  list(): Promise<MuseReleaseRow[]>
  /**
   * Keep one row.
   * @param row - The row DS Bot wrote.
   * @returns The row as the console kept it.
   */
  append(row: Record<string, unknown>): Promise<MuseReleaseRow>
}

/**
 * Provide `museReleaseStore` over the console client.
 * @param ctx - Host scope that owns the provision.
 * @param client - The console client of the signed-in account; only its release reads and appends are used.
 */
export function mountMuseReleaseStore(ctx: Context, client: Pick<MuseConsoleClient, 'releases' | 'appendRelease'>): void {
  const store: MuseReleaseStore = {
    async list() {
      const rows: MuseReleaseRow[] = []
      let since: number | undefined
      for (;;) {
        const page = await client.releases(since)
        rows.push(...page.rows)
        if (page.next === null || page.rows.length === 0) return rows
        since = page.next
      }
    },
    append: async row => await client.appendRelease(row),
  }
  ctx.effect(() => ctx.provide('museReleaseStore', store), 'muse-account: transcription release store')
}
