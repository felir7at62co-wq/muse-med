/** The Muse command forwards its process inputs and publishes the command's exit status. */
import { homedir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { runMuseCli } from '../src/cli/run.ts'

vi.mock('../src/cli/run.ts', () => ({ runMuseCli: vi.fn() }))

it('uses the host arguments, environment, streams and clock for the Muse command', async () => {
  const savedExitCode = process.exitCode
  const run = vi.mocked(runMuseCli)
  run.mockImplementationOnce(async ({ argv, env, home, stdout, stderr, now }) => {
    expect(argv).toEqual(process.argv.slice(2))
    expect(env).toBe(process.env)
    expect(home).toBe(homedir())
    expect(stdout).toBe(process.stdout)
    expect(stderr).toBe(process.stderr)
    expect(now()).toBeInstanceOf(Date)
    return 2
  })
  try {
    await import('../src/cli/bin.ts')
    expect(run).toHaveBeenCalledOnce()
    expect(process.exitCode).toBe(2)
  } finally {
    process.exitCode = savedExitCode
  }
})
