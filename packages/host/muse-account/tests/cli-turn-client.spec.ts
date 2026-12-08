/** The Muse turn client handles one framed reply, transport errors, and deadlines. */
import { createConnection, Socket } from 'node:net'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MuseTurnClient } from '../src/cli/turn.ts'
import { TURN_REPLY_MAX_BYTES } from '../src/cli/turn-wire.ts'

vi.mock('node:net', async original => ({ ...await original<typeof import('node:net')>(), createConnection: vi.fn() }))
vi.mock('../src/cli/turn-wire.ts', async original => ({
  ...await original<typeof import('../src/cli/turn-wire.ts')>(), TURN_REPLY_MAX_BYTES: 1024,
}))

const abilities = { ok: true, abilities: { outside: false, at: 1, abilities: [] } }
const answer = { ok: true, answer: { version: 2, at: 2, do: 'records.list', result: { items: [] } } }

function setup() {
  const socket = new Socket()
  const write = vi.spyOn(socket, 'write').mockReturnValue(true)
  vi.mocked(createConnection).mockReturnValueOnce(socket)
  onTestFinished(() => { socket.destroy() })
  const client = new MuseTurnClient('fixture-socket', 'turn-fixture', 1000)
  const reply = (wire: string) => {
    socket.emit('connect')
    socket.emit('data', Buffer.from(wire, 'utf8'))
    socket.emit('end')
  }
  return { client, socket, write, reply }
}

it('sends one request line with the turn and arguments and reads the matching reply', async () => {
  const { client, write, reply } = setup()
  const pending = client.ability('records.list', { limit: 2 })
  reply(JSON.stringify(answer))
  await expect(pending).resolves.toEqual(answer.answer)
  expect(write).toHaveBeenCalledExactlyOnceWith('{"version":1,"turn":"turn-fixture","do":"records.list","args":{"limit":2}}\n')
})

it('reads the list and rejects a response intended for a different request', async () => {
  const list = setup()
  const pending = list.client.abilities()
  list.reply(JSON.stringify(abilities))
  await expect(pending).resolves.toEqual(abilities.abilities)

  const wrongList = setup()
  const rejectedList = expect(wrongList.client.abilities()).rejects.toMatchObject({ code: 'invalid-response' })
  wrongList.reply(JSON.stringify(answer))
  await rejectedList

  const wrongAnswer = setup()
  const rejectedAnswer = expect(wrongAnswer.client.ability('records.list', {})).rejects.toMatchObject({ code: 'invalid-response' })
  wrongAnswer.reply(JSON.stringify(abilities))
  await rejectedAnswer
})

it.each(['{"incomplete":', '{"ok":true,"answer":{}}'])('refuses a malformed reply without including its text', async (wire) => {
  const { client, reply } = setup()
  const pending = expect(client.ability('records.list', {})).rejects.toMatchObject({
    code: 'invalid-response', message: 'Muse console: invalid-response',
  })
  reply(wire)
  await pending
})

it('keeps the Host refusal code and guidance', async () => {
  const { client, reply } = setup()
  const refusal = { code: 'turn-ended', reason: 'ended', guidance: 'Run again in the active turn.' }
  const pending = expect(client.abilities()).rejects.toMatchObject(refusal)
  reply(JSON.stringify({ ok: false, ...refusal }))
  await pending
})

it('closes an oversized reply and settles once even when the socket also ends', async () => {
  const { client, socket, reply } = setup()
  const pending = expect(client.abilities()).rejects.toMatchObject({ code: 'invalid-response' })
  reply('x'.repeat(TURN_REPLY_MAX_BYTES + 1))
  await pending
  expect(socket.destroyed).toBe(true)
})

it('distinguishes a request deadline from a failed connection', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const timed = setup()
  const pending = expect(timed.client.abilities()).rejects.toMatchObject({ code: 'timeout' })
  await vi.advanceTimersByTimeAsync(1000)
  await pending
  expect(timed.socket.destroyed).toBe(true)

  const refused = setup()
  const unreachable = expect(refused.client.abilities()).rejects.toMatchObject({ code: 'unavailable' })
  refused.socket.emit('error', new Error('connection refused'))
  await unreachable
  expect(refused.socket.destroyed).toBe(true)
})
