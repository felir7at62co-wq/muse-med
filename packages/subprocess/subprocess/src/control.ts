/** Inherited byte-channel protocol and parent-exit check shared by subprocess launchers and Node children. */

import { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { Worker } from 'node:worker_threads'

/** Child descriptor reserved for the optional subprocess control channel. */
export const SUBPROCESS_CONTROL_FD = 7

/** Private launch marker consumed before a Node child executes application code. */
export const SUBPROCESS_CONTROL_ENV = 'DSH_SUBPROCESS_CONTROL' as const

/** Interval between parent checks, which bounds how long an orphaned child keeps running. */
const PARENT_CHECK_MS = 1000

/**
 * Consume the launch marker and open the inherited control pipe at fd 7.
 * The returned stream owns the descriptor. Call once before executing untrusted code;
 * messages remain untrusted even though the endpoint was inherited.
 * @returns a connected byte-mode duplex stream owned by the caller.
 * @throws when the marker is missing/invalid or the inherited descriptor cannot be opened.
 */
export function openInheritedControlChannel(): Duplex {
  const marker = process.env[SUBPROCESS_CONTROL_ENV]
  Reflect.deleteProperty(process.env, SUBPROCESS_CONTROL_ENV)
  if (marker !== 'pipe') throw new Error('subprocess control channel was not inherited')
  return new Socket({ fd: SUBPROCESS_CONTROL_FD, readable: true, writable: true, allowHalfOpen: true })
}

/**
 * Kill this process with SIGKILL within about one second after the process that spawned it exits.
 * Node has no parent-exit event, so an unreferenced worker thread compares `process.ppid` with the id
 * read at call time once per second; the check therefore also stops a child whose main thread is blocked
 * in synchronous code and cannot observe control-channel closure, and it never keeps the child alive.
 * It does nothing on Windows, where a child keeps the exited parent's id and the Job runner's
 * kill-on-close limit stops children, or when the parent id is 1 at call time: a PID-namespace init
 * such as bubblewrap's, or a parent that already exited. Call once, before executing untrusted code.
 * Untrusted code in the same process can still end the thread, so this cleans up orphans and confines nothing.
 */
export function exitWhenParentExits(): void {
  if (process.platform === 'win32') return
  const parent = process.ppid
  if (parent <= 1) return
  const check = `const parent=${parent};setInterval(()=>{if(process.ppid!==parent)process.kill(process.pid,'SIGKILL')},${PARENT_CHECK_MS})`
  new Worker(check, { eval: true, env: {}, name: 'dsh-parent-exit-check' }).unref()
}
