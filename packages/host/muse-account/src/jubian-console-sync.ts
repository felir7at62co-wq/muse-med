/**
 * The desktop 剧变 token copied to this person's 剧变 connector on the gateway, so the company console reads their 剧变
 * projects with it, and refreshes of one project's console copy after a 剧变 tool changes that project.
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-tools'
import { MuseConnectorError, type MuseConnectorClient } from './connectors.ts'
import type { MuseJubianConsoleSave } from './types.ts'

/**
 * 剧变 tool methods whose success changes what the gateway reads for a project: asset registrations, renames and
 * deletions, and storyboard card writes with their video tasks.
 */
const JUBIAN_WRITES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['jubian_asset', new Set(['register', 'publish', 'publish_batch', 'rename', 'remove', 'audio_delete_apply'])],
  ['jubian_storyboard', new Set(['create', 'create_batch', 'save', 'edit_apply', 'select_assets', 'audio_apply', 'delete_apply',
    'generate', 'submit_video', 'submit_video_batch'])],
])

/** A connector failure's code; any other failure reads as `unavailable`. */
const codeOf = (error: unknown): string => error instanceof MuseConnectorError ? error.code : 'unavailable'

/** The reference that holds the desktop token, the refresh spacing and the clock. */
export interface MuseJubianConsoleSyncOptions {
  /** Credential reference whose value is the desktop 剧变 token. */
  readonly tokenRef: string
  /** Shortest time between two refresh requests for the same 剧变 project, in ms. */
  readonly refreshIntervalMs: number
  /** Milliseconds of a monotonic clock. */
  readonly now: () => number
}

/** The connector calls the copy and the refreshes make. */
export type MuseJubianConsoleClient = Pick<MuseConnectorClient, 'jubianSaveToken' | 'jubianRefresh' | 'states'>

/**
 * Copies each new value of the desktop 剧变 token to the gateway, one copy at a time in the order the values were saved,
 * and asks the gateway to read a project again after a successful 剧变 write to it, at most once per project per
 * `refreshIntervalMs`. A cleared token leaves the gateway's copy. Refreshes are best effort: none is awaited or retried,
 * and a failed one logs one warning. No log line, status or failure carries the token.
 */
export class MuseJubianConsoleSync {
  private status: MuseJubianConsoleSave = { state: 'idle' }
  private copies: Promise<void> = Promise.resolve()
  // A copy refused because nobody was signed in runs again at the next sign-in.
  private waitingForSignIn = false
  private readonly refreshed = new Map<number, number>()
  private readonly ref: CredentialRef

  /**
   * @param ctx - The plugin scope; its listeners end with it, and `credentials` is read when a token changes.
   * @param client - Gateway connector calls with the saved Muse login.
   * @param options - Token reference, refresh spacing and clock.
   */
  constructor(private readonly ctx: Context, private readonly client: MuseJubianConsoleClient,
    private readonly options: MuseJubianConsoleSyncOptions) {
    this.ref = credentialRef(options.tokenRef)
    ctx.on('credentials/reference-updated', (ref) => {
      if (ref !== this.ref) return
      // Read now, so each copy sends the value its own change saved.
      const read = this.read()
      this.enqueue(() => this.copy(read))
    })
    ctx.on('muse-account/session-changed', () => {
      // Checked after earlier copies end, so a copy refused just before this sign-in still runs.
      this.enqueue(async () => { if (this.waitingForSignIn) await this.copyAtSignIn() })
    })
    ctx.on('tools/result', (exec, result) => {
      if (!result.isError) this.refreshAfter(exec.name, exec.arguments)
    })
  }

  /**
   * The latest copy, after every copy already started has finished.
   * @returns The status the 剧变 Settings card shows.
   */
  async latest(): Promise<MuseJubianConsoleSave> {
    await this.copies
    return this.status
  }

  private enqueue(copy: () => Promise<void>): void {
    this.copies = this.copies.then(copy)
  }

  /** @returns The token, undefined when it is cleared, or undefined in place of the whole answer when the store failed. */
  private async read(): Promise<{ readonly token: string | undefined } | undefined> {
    try {
      return { token: (await this.ctx.get('credentials')?.resolve(this.ref))?.value }
    } catch (_error) {
      // The credential store failed; the copy reports `unavailable` and the error text, which may hold the value, is not kept.
      return undefined
    }
  }

  private async copy(read: Promise<{ readonly token: string | undefined } | undefined>): Promise<void> {
    const answer = await read
    if (answer === undefined) {
      this.fail('unavailable', undefined)
      return
    }
    const token = answer.token
    if (token === undefined) {
      // A cleared token leaves the gateway's copy; only a copy still waiting for a sign-in is dropped.
      if (this.waitingForSignIn) {
        this.waitingForSignIn = false
        this.status = { state: 'idle' }
      }
      return
    }
    try {
      const saved = await this.client.jubianSaveToken(token)
      this.waitingForSignIn = false
      this.status = { state: 'saved', connector: saved.state, ...saved.reason == null ? {} : { reason: saved.reason } }
    } catch (error) {
      if (error instanceof MuseConnectorError && error.code === 'sign-in-required') {
        this.waitingForSignIn = true
        this.status = { state: 'signed-out' }
        return
      }
      this.fail(codeOf(error), error instanceof MuseConnectorError ? error.reason : undefined)
    }
  }

  private async copyAtSignIn(): Promise<void> {
    let held: boolean
    try {
      held = (await this.client.states()).some(entry => entry.id === 'jubian' && entry.state !== 'none')
    } catch (error) {
      // Signed out again, or the gateway did not answer: the copy keeps waiting for the next sign-in.
      if (!(error instanceof MuseConnectorError && error.code === 'sign-in-required')) {
        this.ctx.logger.warn(`Muse could not check the console's 剧变 connector at sign-in: ${codeOf(error)}`)
      }
      return
    }
    if (!held) {
      await this.copy(this.read())
      return
    }
    this.waitingForSignIn = false
    this.status = { state: 'idle' }
  }

  private fail(code: string, reason: string | undefined): void {
    this.status = { state: 'failed', code, ...reason === undefined ? {} : { reason } }
    this.ctx.logger.warn(`Muse could not store the 剧变 token for the console: ${code}`)
  }

  private refreshAfter(name: string, args: unknown): void {
    const methods = JUBIAN_WRITES.get(name)
    if (methods === undefined || typeof args !== 'object' || args === null) return
    const { method, script_id: project } = args as { readonly method?: unknown; readonly script_id?: unknown }
    if (typeof method !== 'string' || !methods.has(method)) return
    if (typeof project !== 'number' || !Number.isSafeInteger(project) || project < 1) return
    const now = this.options.now()
    for (const [id, at] of this.refreshed) if (now - at >= this.options.refreshIntervalMs) this.refreshed.delete(id)
    if (this.refreshed.has(project)) return
    this.refreshed.set(project, now)
    this.client.jubianRefresh(project).catch((error: unknown) => {
      this.ctx.logger.warn(`Muse could not ask the console to read 剧变 project ${project} again: ${codeOf(error)}`)
    })
  }
}
