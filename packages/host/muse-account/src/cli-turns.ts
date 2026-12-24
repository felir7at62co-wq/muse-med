/**
 * The Host side of the `muse` command inside a Muse turn.
 *
 * Every model shell call made for an agent gets two managed variables from the shell-env registry: `DSH_MUSE_TURN`, a
 * credential minted for that call, and `DSH_MUSE_SOCKET`, this Host's local socket. The command presents the credential
 * on the socket instead of reading the saved sign-in, and the Host reads under the same turn rule as `muse_console_read`
 * (`readInTurn`), judging who asked again for each request from the call's agent. A credential ends when the call's
 * result is recorded or this plugin unloads, so a background job the call left running cannot use it. Nothing here
 * changes the console: a change ability is refused.
 *
 * On macOS and Linux the socket sits in a directory only this system user may enter; on Windows it is a pipe with an
 * unguessable name. The credential is required on every request either way.
 *
 * @module
 */
import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-shell-env'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { callBotOf } from './call-labels.ts'
import { CONSOLE_FAILURES, museConsoleFailure, type MuseConsoleClient } from './console.ts'
import {
  abilitiesInTurn, notThePersonsTurnText, OUTSIDE_READS, OUTSIDE_UNREADABLE, readInTurn, turnOf, type TurnAbilities,
} from './console-tools.ts'
import { MUSE_SOCKET_ENV, MUSE_TURN_ENV, TURN_REQUEST_MAX_BYTES, turnRequest } from './cli/turn-wire.ts'

/** Where the Host keeps the `muse` command's local socket. */
export interface MuseCliTurnsOptions {
  /** A directory created private to this system user, holding the socket; Windows uses a pipe name instead. */
  readonly directory: string
}

/** How long the Host waits for a connection's request line; the command writes it at once. */
const REQUEST_IDLE_MS = 10_000
/** Connections served at once; each is one short read. */
const MAX_CONNECTIONS = 16

/** A reply as the Host sends it; the command validates it with `turnReply`. */
type Reply =
  | { readonly ok: true; readonly abilities: TurnAbilities }
  | { readonly ok: true; readonly answer: unknown }
  | { readonly ok: false; readonly code: string; readonly reason?: string; readonly guidance: string }

/**
 * A refusal or failure reply.
 * @param code - The code the command maps to its exit code.
 * @param guidance - What to do next.
 * @param reason - The console's own sentence, where it gave one.
 * @returns The reply.
 */
const refusal = (code: string, guidance: string, reason?: string): Reply =>
  ({ ok: false, code, ...reason === undefined ? {} : { reason }, guidance })

const INVALID: Reply = { ok: false, code: 'invalid-request', guidance: '请求认不出来：命令行和 Muse 的版本可能对不上。什么都没读。' }
const TURN_ENDED: Reply = { ok: false, code: 'turn-ended',
  guidance: '这个凭证已经失效：Muse 给命令行的凭证只在发出它的那一次 shell 调用里有效，那次调用结束（后台任务也算）或者 Muse 重启以后就用不了。'
    + '在这一轮的前台命令里再跑一次。什么都没读。' }

/**
 * Give model shell calls the `muse` command's credential and answer the command on a local socket. Mounted only where
 * a shell-env registry exists; without one no shell call gets a credential, and the command refuses inside a turn.
 * @param ctx - The plugin scope; `tools` is injected, `museSpend` is read for who asked.
 * @param client - Console calls with the saved Muse sign-in.
 * @param options - Where the socket lives.
 */
export function mountMuseCliTurns(ctx: Context, client: MuseConsoleClient, options: MuseCliTurnsOptions): void {
  ctx.inject(['shellEnv'], (scope) => {
    /** Each live credential and the shell call it was minted for. */
    const turns = new Map<string, Readonly<ToolExecution>>()
    /** Each shell call's credentials, ended together when its result is recorded. */
    const byCall = new Map<ToolExecution['token'], string[]>()
    /** The socket once it accepts connections; no credential is minted before. */
    let listening: string | undefined
    /** Open connections, cut when the plugin unloads so a read in flight does not hold the unload. */
    const open = new Set<Socket>()

    scope.on('tools/result', (exec) => {
      for (const turn of byCall.get(exec.token) ?? []) turns.delete(turn)
      byCall.delete(exec.token)
    })

    scope.shellEnv.register({
      name: 'muse-cli-turn',
      variables: {
        [MUSE_TURN_ENV]: { description: 'Credential the `muse` command presents to this Muse; it ends with this shell call.' },
        [MUSE_SOCKET_ENV]: { description: 'Local socket where the `muse` command asks this Muse for console reads.' },
      },
      resolve: (execution) => {
        if (listening === undefined || execution.agent === undefined) return {}
        const turn = randomBytes(32).toString('base64url')
        turns.set(turn, execution)
        byCall.set(execution.token, [...byCall.get(execution.token) ?? [], turn])
        return { [MUSE_TURN_ENV]: turn, [MUSE_SOCKET_ENV]: listening }
      },
    })

    /**
     * One request answered for the call its credential belongs to.
     * @param line - The request line.
     * @returns The reply.
     */
    async function answer(line: string): Promise<Reply> {
      let value: unknown
      // A malformed line is answered as one; its text is not echoed.
      try { value = JSON.parse(line) } catch (_error) { return INVALID }
      const parsed = turnRequest.safeParse(value)
      if (!parsed.success) return INVALID
      const request = parsed.data
      const execution = turns.get(request.turn)
      if (execution === undefined) return TURN_ENDED
      const who = turnOf(scope, execution)
      let account = client
      if (who === 'desktop') {
        try { account = await client.forDesktop(execution.signal) }
        catch (error) {
          const failure = museConsoleFailure(error)
          return refusal(failure.code, CONSOLE_FAILURES[failure.code])
        }
      }
      const stillActive = () => turns.get(request.turn) === execution
        && (who !== 'desktop' || turnOf(scope, execution) === 'desktop')
      if (request.do === 'abilities') {
        try {
          const abilities = await abilitiesInTurn(account, who)
          return stillActive() ? { ok: true, abilities } : TURN_ENDED
        } catch (error) {
          const failure = museConsoleFailure(error)
          return refusal(failure.code, CONSOLE_FAILURES[failure.code], failure.reason)
        }
      }
      const outcome = await readInTurn(account, who, request.do, request.args, { bot: callBotOf(scope, execution.agent?.id) })
      if (!stillActive()) return TURN_ENDED
      switch (outcome.kind) {
        case 'not-your-turn':
          return { ok: false, code: 'not-your-turn', guidance: notThePersonsTurnText('读管理台的数据', '什么都没读。',
            `选题和剧本库的只读数据照样能读，不带人名：muse rank、muse rank douyin、muse rank reserve、muse tasks candidates、muse scripts、muse script（能力 ${[...OUTSIDE_READS].join('、')}）。`) }
        case 'missing': return { ok: false, code: 'not-found', guidance: `没有 ${request.do} 这一项。muse abilities 看能用的。什么都没读。` }
        case 'unavailable': return { ok: false, code: 'not-available', guidance: outcome.reason ?? `${request.do} 现在不能用。` }
        case 'change': return { ok: false, code: 'change-not-in-v1', guidance: `${request.do} 是改东西的。第一版命令行只读，什么都没改。` }
        case 'export': return { ok: false, code: 'not-in-v1', guidance: `${request.do} 是导出文件，第一版命令行不做；在 Muse 里用管理台工具导出。什么都没读。` }
        case 'unreadable': return { ok: false, code: 'unreadable', guidance: OUTSIDE_UNREADABLE }
        case 'failed':
          return refusal(outcome.code, CONSOLE_FAILURES[outcome.code], outcome.reason)
        case 'done': return { ok: true, answer: outcome.answer }
        // The list is answered above; a read named `abilities` cannot reach here.
        case 'list': return INVALID
        default: return assertNever(outcome)
      }
    }

    /**
     * Serve one connection: read its request line, answer it, close.
     * @param connection - The command's connection.
     */
    async function serve(connection: Socket): Promise<void> {
      open.add(connection)
      connection.on('close', () => { open.delete(connection) })
      connection.on('error', (_error) => { /* the command went away; there is nobody left to answer */ })
      connection.setTimeout(REQUEST_IDLE_MS, () => connection.destroy())
      let line: string
      // A request that is too long, cut off or late gets no reply: the command reports that the Host did not answer.
      try { line = await requestLine(connection) } catch (_error) { connection.destroy(); return }
      connection.setTimeout(0)
      const reply = await answer(line)
      if (!connection.destroyed) connection.end(`${JSON.stringify(reply)}\n`)
    }

    scope.effect(() => {
      const stop = new AbortController()
      // Read through a call, because an await in between may see the unload.
      const stopped = (): boolean => stop.signal.aborted
      let place: string | undefined
      // A command that closes its side after the request still gets its reply.
      const server = createServer({ allowHalfOpen: true }, (connection) => { void serve(connection) })
      server.maxConnections = MAX_CONNECTIONS
      const started = (async () => {
        place = await socketPlace(options.directory)
        if (stopped()) return
        await listen(server, place)
        if (process.platform !== 'win32') await chmod(place, 0o600)
        server.on('error', (error) => { scope.logger.warn('Muse command socket failed', error) })
        if (!stopped()) listening = place
      })().catch((error: unknown) => {
        scope.logger.warn('Muse command socket is unavailable; the muse command refuses inside Muse turns until Muse restarts.', error)
      })
      return async () => {
        stop.abort()
        listening = undefined
        turns.clear()
        byCall.clear()
        for (const connection of open) connection.destroy()
        await started
        if (server.listening) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
        if (place !== undefined && process.platform !== 'win32') await rm(place, { force: true })
      }
    }, 'muse-account: muse command socket')
  })
}

/**
 * Where the socket goes: a pipe name on Windows, otherwise this process's file in a directory private to this user. A
 * file a previous process with the same id left there is removed first.
 * @param directory - The socket directory.
 * @returns The socket path or pipe name.
 * @throws Error when the directory is not a directory this user owns.
 */
async function socketPlace(directory: string): Promise<string> {
  if (process.platform === 'win32') return `\\\\.\\pipe\\muse-cli-${randomBytes(16).toString('hex')}`
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const found = await lstat(directory)
  if (!found.isDirectory() || found.uid !== process.getuid?.()) throw new Error('muse command socket directory is not a directory of this user')
  await chmod(directory, 0o700)
  const place = join(directory, `${process.pid}.sock`)
  await rm(place, { force: true })
  return place
}

/**
 * Listen on a socket path, settling once it accepts connections or fails.
 * @param server - The server.
 * @param place - The socket path or pipe name.
 * @returns When listening.
 */
async function listen(server: Server, place: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(place, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

/**
 * Read one request line: everything before the first line break, or everything if the command closes first.
 * @param connection - The connection.
 * @returns The line.
 * @throws Error when it is longer than the request limit or the connection fails first.
 */
async function requestLine(connection: Socket): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    const done = (error?: Error): void => {
      connection.off('data', onData)
      connection.off('end', onEnd)
      connection.off('close', onClose)
      if (error !== undefined) { reject(error); return }
      const whole = Buffer.concat(chunks)
      const found = whole.indexOf(0x0a)
      const end = found < 0 ? whole.length : found
      if (end > TURN_REQUEST_MAX_BYTES) { reject(new Error('request too long')); return }
      resolve(whole.subarray(0, end).toString('utf8'))
    }
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk)
      bytes += chunk.byteLength
      if (chunk.includes(0x0a) || bytes > TURN_REQUEST_MAX_BYTES) done()
    }
    const onEnd = (): void => { done() }
    const onClose = (): void => { done(new Error('closed before a request')) }
    connection.on('data', onData)
    connection.on('end', onEnd)
    connection.on('close', onClose)
  })
}
