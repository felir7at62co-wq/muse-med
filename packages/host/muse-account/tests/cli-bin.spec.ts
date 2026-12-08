/** Muse CLI process arguments and exit status. */
import { homedir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { runMuseCli } from '../src/cli/run.ts'

vi.mock('../src/cli/run.ts', () => ({ runMuseCli: vi.fn() }))

it('passes process inputs to the console client and sets its exit status', async () => {
  const run = vi.mocked(runMuseCli)
  run.mockImplementationOnce(async ({ now }) => {
    expect(now()).toBeInstanceOf(Date)
    return 17
  })
  const previousExitCode = process.exitCode
  try {
    await import('../src/cli/bin.ts')
    expect(run).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledWith({
      argv: process.argv.slice(2),
      env: process.env,
      home: homedir(),
      stdout: process.stdout,
      stderr: process.stderr,
      now: expect.any(Function),
    })
    expect(process.exitCode).toBe(17)
  } finally {
    process.exitCode = previousExitCode
  }
})
