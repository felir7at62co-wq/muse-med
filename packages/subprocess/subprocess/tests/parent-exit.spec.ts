import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, onTestFinished } from 'vitest'

const control = new URL('../src/control.ts', import.meta.url).href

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

it.skipIf(process.platform === 'win32')('kills a child blocked in synchronous code within seconds after its parent is killed', { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-parent-exit-'))
  const marker = join(directory, 'spinning')
  const child = `import {writeFileSync} from 'node:fs';import {exitWhenParentExits} from ${JSON.stringify(control)};`
    + `exitWhenParentExits();writeFileSync(${JSON.stringify(marker)},'');while(true){}`
  // The parent starts the child in its own process group, as the local subprocess provider does, then idles.
  const parentSource = 'import {spawn} from "node:child_process";'
    + `const child=spawn(process.execPath,["--input-type=module","--eval",${JSON.stringify(child)}],{stdio:"ignore",detached:true});`
    + 'process.stdout.write(child.pid+"\\n");setInterval(()=>{},1000)'
  const parent = spawn(process.execPath, ['--input-type=module', '--eval', parentSource], { stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = new Promise((resolve) => { parent.once('exit', resolve) })
  let output = ''
  parent.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })
  const started: number[] = []
  onTestFinished(async () => {
    for (const pid of started) if (running(pid)) process.kill(pid, 'SIGKILL')
    parent.kill('SIGKILL')
    await exited
    await rm(directory, { recursive: true, force: true })
  })
  expect(await until(() => /^\d+\n/.test(output), 10_000)).toBe(true)
  const pid = Number(output.trim())
  started.push(pid)
  expect(await until(() => existsSync(marker), 10_000)).toBe(true)
  expect(running(pid)).toBe(true)
  parent.kill('SIGKILL')
  await exited
  expect(await until(() => !running(pid), 10_000)).toBe(true)
})
