import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { shutdownDesktopHost } from '../src/shutdown.ts'

afterEach(() => { vi.unstubAllGlobals() })

function fixture(connected = true) {
  const exitSignal = new Error('test process exit')
  const exit = vi.fn((): never => { throw exitSignal })
  const host = Object.assign(new EventEmitter(), { connected, exit })
  const received = (): void => { host.emit('message', { type: 'shutdown-received' }) }
  const disconnect = vi.fn((): void => { host.connected = false; host.emit('disconnect') })
  Object.assign(host, { disconnect })
  vi.stubGlobal('process', host)
  const stopped = Promise.withResolvers<undefined>()
  const sent = Promise.withResolvers<undefined>()
  const shutdown = vi.fn(() => stopped.promise)
  const acknowledge = vi.fn(() => sent.promise)
  const application = Promise.resolve({ shutdown: { shutdown } })
  return { stopped, sent, shutdown, acknowledge, received, disconnect, exit, exitSignal, application }
}

it('waits for teardown and for the shell to confirm it observed the acknowledgement', async () => {
  const f = fixture()
  const result = shutdownDesktopHost(f.application, f.acknowledge, true)
  const exited = expect(result).rejects.toBe(f.exitSignal)
  await vi.waitFor(() => { expect(f.shutdown).toHaveBeenCalledWith(0, 1) })
  expect(f.acknowledge).not.toHaveBeenCalled()
  expect(f.exit).not.toHaveBeenCalled()
  f.stopped.resolve(undefined)
  await vi.waitFor(() => { expect(f.acknowledge).toHaveBeenCalledOnce() })
  expect(f.exit).not.toHaveBeenCalled()
  f.sent.resolve(undefined)
  await f.sent.promise
  expect(f.exit).not.toHaveBeenCalled()
  expect(f.disconnect).not.toHaveBeenCalled()
  f.received()
  await exited
  expect(f.disconnect).toHaveBeenCalledOnce()
  expect(f.exit).toHaveBeenCalledOnce()
})

it.each(['teardown', 'acknowledgement'] as const)('keeps failed %s from authorizing an exit', async (failure) => {
  const f = fixture()
  const error = new Error('shutdown rejected')
  const result = expect(shutdownDesktopHost(f.application, f.acknowledge, true)).rejects.toBe(error)
  if (failure === 'teardown') f.stopped.reject(error)
  else { f.stopped.resolve(undefined); f.sent.reject(error) }
  await result
  if (failure === 'teardown') expect(f.acknowledge).not.toHaveBeenCalled()
  expect(f.exit).not.toHaveBeenCalled()
})

it('retains startup failure ownership without forcing a successful process exit', async () => {
  const f = fixture()
  await shutdownDesktopHost(Promise.reject(new Error('startup failed')), f.acknowledge, true)
  expect(f.shutdown).not.toHaveBeenCalled()
  expect(f.acknowledge).not.toHaveBeenCalled()
  expect(f.exit).not.toHaveBeenCalled()
})

it('finishes a stopped Host after its IPC channel has already disconnected', async () => {
  const f = fixture(false)
  f.stopped.resolve(undefined)
  await expect(shutdownDesktopHost(f.application, f.acknowledge, true)).rejects.toBe(f.exitSignal)
  expect(f.acknowledge).not.toHaveBeenCalled()
  expect(f.exit).toHaveBeenCalledOnce()
})
