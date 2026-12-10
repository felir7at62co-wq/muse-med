import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { SUBPROCESS_CONTROL_ENV } from '@deepseek-ai/dsh-subprocess/control'
import { expect, it, onTestFinished } from 'vitest'
import { bootstrapArgs } from '../src/launch.ts'

// A zombie awaiting its new parent's reap counts as exited.
function running(pid: number): boolean {
  const state = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()
  return state !== '' && !state.startsWith('Z')
}

async function until(condition: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (!condition()) {
    if (Date.now() >= end) return false
    await delay(50)
  }
  return true
}

it.skipIf(process.platform === 'win32')('a source worker blocked in model code exits within seconds after its host process is killed', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-ptc-parent-exit-'))
  const args = bootstrapArgs({ processPathFromHostPath: path => path }, { kind: 'node-script', executable: process.execPath }, 100_000)
  const launch = JSON.stringify({ args, env: { [SUBPROCESS_CONTROL_ENV]: 'pipe' } })
  const host = spawn(process.execPath, [fileURLToPath(new URL('./orphan-host.ts', import.meta.url)), launch, directory], { stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = new Promise((resolve) => { host.once('exit', resolve) })
  let output = ''
  host.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })
  const started: number[] = []
  onTestFinished(async () => {
    for (const pid of started) if (running(pid)) process.kill(pid, 'SIGKILL')
    host.kill('SIGKILL')
    await exited
    await rm(directory, { recursive: true, force: true })
  })
  expect(await until(() => /^worker \d+\n/.test(output), 10_000)).toBe(true)
  const pid = Number(/^worker (\d+)/.exec(output)?.[1])
  started.push(pid)
  // The program creates the marker in the same synchronous step that enters its endless loop.
  expect(await until(() => existsSync(join(directory, 'spinning')), 30_000)).toBe(true)
  expect(running(pid)).toBe(true)
  host.kill('SIGKILL')
  await exited
  expect(await until(() => !running(pid), 10_000)).toBe(true)
})
