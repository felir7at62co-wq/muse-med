/**
 * The `muse` command's connection to the Muse Host inside a turn: one request per connection on the Host's local socket,
 * with the credential the Host gave this shell call. The Host decides what the turn may read and words its refusals;
 * this side checks only that the reply is well formed and within its size limit.
 *
 * @module
 */
import { createConnection } from 'node:net'
import { MuseConsoleError } from '../console.ts'
import type { MuseCliArg } from './commands.ts'
import { TURN_REPLY_MAX_BYTES, turnReply, type MuseTurnAbilities, type MuseTurnReply, type MuseTurnRequest } from './turn-wire.ts'

/** A refusal or failure the Host answered with; `guidance` is the Host's sentence. */
export class MuseTurnRefusal extends Error {
  /**
   * @param code - The Host's code: a console failure, or one of the turn refusals `turn-wire.ts` names.
   * @param guidance - What to do next, as the Host wrote it.
   * @param reason - The console's own sentence, where it gave one.
   */
  constructor(readonly code: string, readonly guidance: string, readonly reason?: string) {
    super(`Muse turn: ${code}`)
  }
}

const UNREACHABLE = '连不上 Muse 的本机口子：Muse 可能已经退出或者重启了。在这一轮的前台命令里再试一次。什么都没读。'

/** Reads through the Host for the turn this shell call belongs to. */
export class MuseTurnClient {
  /**
   * @param socket - The Host's socket path or pipe name (`DSH_MUSE_SOCKET`).
   * @param turn - The credential (`DSH_MUSE_TURN`).
   * @param timeoutMs - How long one request may take, the Host's console calls included.
   */
  constructor(private readonly socket: string, private readonly turn: string, private readonly timeoutMs: number) {}

  /**
   * The ability list as this turn may see it.
   * @returns The list; `me` is absent in a turn this account did not ask.
   * @throws MuseTurnRefusal for a Host refusal, MuseConsoleError for a reply that is late, missing or malformed.
   */
  async abilities(): Promise<MuseTurnAbilities> {
    const reply = await this.ask('abilities', {})
    if (!('abilities' in reply)) throw new MuseConsoleError('invalid-response')
    return reply.abilities
  }

  /**
   * One read.
   * @param name - The ability.
   * @param args - Its arguments.
   * @returns The console's answer as the Host passed it on.
   * @throws MuseTurnRefusal for a Host refusal, MuseConsoleError for a reply that is late, missing or malformed.
   */
  async ability(name: string, args: Readonly<Record<string, MuseCliArg>>): Promise<unknown> {
    const reply = await this.ask(name, args)
    if (!('answer' in reply)) throw new MuseConsoleError('invalid-response')
    return reply.answer
  }

  /**
   * Send one request and read its reply.
   * @param name - `abilities` or an ability.
   * @param args - The arguments.
   * @returns The successful reply.
   */
  private async ask(name: string, args: Readonly<Record<string, MuseCliArg>>): Promise<Exclude<MuseTurnReply, { ok: false }>> {
    const request: MuseTurnRequest = { version: 1, turn: this.turn, do: name, args: { ...args } }
    const text = await exchange(this.socket, `${JSON.stringify(request)}\n`, this.timeoutMs)
    let value: unknown
    // The reply's text is never quoted: a malformed reply is reported as one.
    try { value = JSON.parse(text) } catch (_error) { throw new MuseConsoleError('invalid-response') }
    const parsed = turnReply.safeParse(value)
    if (!parsed.success) throw new MuseConsoleError('invalid-response')
    const reply = parsed.data
    if (!reply.ok) throw new MuseTurnRefusal(reply.code, reply.guidance, reply.reason)
    return reply
  }
}

/**
 * Write one request line and read the whole reply, which ends when the Host closes the connection.
 * @param socket - The socket path or pipe name.
 * @param line - The request line.
 * @param timeoutMs - The deadline for the whole exchange.
 * @returns The reply text.
 */
async function exchange(socket: string, line: string, timeoutMs: number): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    let settled = false
    const connection = createConnection(socket)
    const settle = (error: Error | undefined): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== undefined) {
        connection.destroy()
        reject(error)
        return
      }
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const timer = setTimeout(() => { settle(new MuseConsoleError('timeout')) }, timeoutMs)
    connection.on('connect', () => { connection.write(line) })
    connection.on('data', (chunk: Buffer) => {
      bytes += chunk.byteLength
      if (bytes > TURN_REPLY_MAX_BYTES) { settle(new MuseConsoleError('invalid-response')); return }
      chunks.push(chunk)
    })
    connection.on('end', () => { settle(undefined) })
    connection.on('error', (_error) => { settle(new MuseTurnRefusal('unavailable', UNREACHABLE)) })
  })
}
