/** Windows process-table sampling during gate execution. */
import { spawn } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { runGate } from './run-gates.ts'

vi.mock('node:child_process', async (original) => {
  const api = await original<typeof import('node:child_process')>()
  return { ...api, spawn: vi.fn(api.spawn) }
})

it.skipIf(process.platform !== 'win32')('keeps running the gate when the sampler cannot start PowerShell', async () => {
  const original = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  const launch = vi.mocked(spawn)
  launch.mockImplementationOnce(original.spawn).mockImplementationOnce(() => {
    throw Object.assign(new Error('spawn UNKNOWN'), { code: 'UNKNOWN', syscall: 'spawn' })
  })
  const gate = {
    id: 'sampling', label: 'sampling', displayCommand: 'node -e hello',
    command: process.execPath, args: ['-e', 'process.stdout.write("gate completed")'],
  }
  const result = await runGate(gate, new AbortController().signal)
  expect(launch.mock.calls.slice(0, 2).map(([command]) => command)).toEqual([process.execPath, 'powershell'])
  expect(result).toMatchObject({ status: 'passed', exitCode: 0 })
  expect(result.output.filter(chunk => chunk.stream === 'stdout').map(chunk => chunk.text).join('')).toBe('gate completed')
})
