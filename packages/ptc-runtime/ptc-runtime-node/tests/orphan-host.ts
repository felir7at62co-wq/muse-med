/**
 * Host stand-in for the parent-exit regression, run directly by Node: `orphan-host.ts <launch-json> <cwd>`.
 * It starts the worker from `{ args, env }`, prints `worker <pid>`, runs a program that creates `<cwd>/spinning`
 * and then blocks the worker's event loop, and idles until the test kills it.
 */
import { spawn } from 'node:child_process'
import { Duplex } from 'node:stream'
import { createProcessRpc } from '../src/rpc.ts'
import type { HostMethods, ProgramMethods } from '../src/protocol.ts'

const launchJson = process.argv[2]
const cwd = process.argv[3]
if (launchJson === undefined || cwd === undefined) throw new Error('usage: orphan-host.ts <launch-json> <cwd>')
const launch = JSON.parse(launchJson) as { args: string[]; env: Record<string, string> }
// The worker gets its own process group, as the local subprocess provider gives it.
const worker = spawn(process.execPath, launch.args, {
  env: launch.env, detached: true, stdio: ['ignore', 'ignore', 'inherit', 'ignore', 'ignore', 'ignore', 'ignore', 'pipe'],
})
process.stdout.write(`worker ${worker.pid}\n`)
const control = Array.from(worker.stdio)[7]
if (!(control instanceof Duplex)) throw new Error('missing worker control channel')
const channel = createProcessRpc<ProgramMethods, HostMethods>(control, 100_000, {
  ready() {
    void channel.run(cwd, {
      code: 'const { writeFileSync } = await import("node:fs"); writeFileSync("spinning", ""); while (true) {}',
      retainsState: false, namespaces: [], maxOutputBytes: 10_000,
    })
  },
  invoke() { throw new Error('the regression program calls no bindings') },
  log() {},
  outputLimit() {},
}, [], (error) => { process.stderr.write(`orphan-host: control channel failed: ${error.message}\n`) })
