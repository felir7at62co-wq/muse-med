import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const socket = vi.hoisted(() => vi.fn(function () { return {} }))
vi.mock('node:net', () => ({ Socket: socket }))
const worker = vi.hoisted(() => {
  const unref = vi.fn()
  return { unref, Worker: vi.fn<(source: string, options: object) => { unref: () => void }>(function () { return { unref } }) }
})
vi.mock('node:worker_threads', () => ({ Worker: worker.Worker }))

import { exitWhenParentExits, openInheritedControlChannel, SUBPROCESS_CONTROL_ENV } from '../src/control.ts'

afterEach(() => {
  vi.unstubAllEnvs()
  socket.mockClear()
  worker.Worker.mockClear()
  worker.unref.mockClear()
})

describe('inherited control channel', () => {
  it('consumes the provider marker and opens a duplex descriptor before allowing another open', () => {
    vi.stubEnv(SUBPROCESS_CONTROL_ENV, 'pipe')
    openInheritedControlChannel()
    expect(socket).toHaveBeenCalledExactlyOnceWith({ fd: 7, readable: true, writable: true, allowHalfOpen: true })
    expect(process.env[SUBPROCESS_CONTROL_ENV]).toBeUndefined()
    expect(() => openInheritedControlChannel()).toThrow('not inherited')
    expect(socket).toHaveBeenCalledOnce()
  })

  it.each([undefined, 'invalid'])('rejects an absent or invalid launch marker: %s', (marker) => {
    vi.stubEnv(SUBPROCESS_CONTROL_ENV, marker)
    expect(() => openInheritedControlChannel()).toThrow('not inherited')
    expect(process.env[SUBPROCESS_CONTROL_ENV]).toBeUndefined()
    expect(socket).not.toHaveBeenCalled()
  })
})

describe('parent-exit check', () => {
  // Node exposes both values as configurable data properties.
  function withProcess(platform: NodeJS.Platform, ppid: number, run: () => void): void {
    const prior = { platform: Object.getOwnPropertyDescriptor(process, 'platform'), ppid: Object.getOwnPropertyDescriptor(process, 'ppid') }
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    Object.defineProperty(process, 'ppid', { configurable: true, value: ppid })
    try { run() } finally {
      if (prior.platform !== undefined) Object.defineProperty(process, 'platform', prior.platform)
      if (prior.ppid !== undefined) Object.defineProperty(process, 'ppid', prior.ppid)
    }
  }

  it('starts one unreferenced thread with an empty environment that kills the process once the parent id changes', () => {
    withProcess('darwin', 4242, exitWhenParentExits)
    expect(worker.Worker).toHaveBeenCalledExactlyOnceWith(expect.any(String), { eval: true, env: {}, name: 'dsh-parent-exit-check' })
    expect(worker.unref).toHaveBeenCalledOnce()
    const check = worker.Worker.mock.calls[0]?.[0]
    const ticks: { run: () => void; ms: number }[] = []
    const thread = { pid: 77, ppid: 4242, kill: vi.fn() }
    runInNewContext(String(check), { process: thread, setInterval: (run: () => void, ms: number) => { ticks.push({ run, ms }) } })
    expect(ticks.map(tick => tick.ms)).toEqual([1000])
    ticks[0]?.run()
    expect(thread.kill).not.toHaveBeenCalled()
    thread.ppid = 1
    ticks[0]?.run()
    expect(thread.kill).toHaveBeenCalledExactlyOnceWith(77, 'SIGKILL')
  })

  it('does nothing on Windows, where the exited parent id never changes', () => {
    withProcess('win32', 4242, exitWhenParentExits)
    expect(worker.Worker).not.toHaveBeenCalled()
  })

  it('does nothing when the parent id is already 1', () => {
    withProcess('linux', 1, exitWhenParentExits)
    expect(worker.Worker).not.toHaveBeenCalled()
  })
})
