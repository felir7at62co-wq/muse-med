/** Subtitle rules process input, lifecycle, and result validation. */
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  SubprocessRuntime, type SubprocessCollectedOutputs, type SubprocessHandle, type SubprocessSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import { expect, it, onTestFinished, vi } from 'vitest'
import { bundledRulesDirectory, pythonRules } from '../src/rules.ts'
import type { RulesShot, RulesShotResult } from '../src/types.ts'

const shot: RulesShot = {
  key: '01-01', audio_sha256: 'abc', words: [], lines: ['开场'], names: [], decisions: [], flags: [],
}
const result: RulesShotResult = { key: shot.key, cues: [], items: [], pending: 0 }

class RulesSubprocess extends SubprocessRuntime {
  resolveExecutable(): never { throw new Error('The interpreter is resolved by the caller') }
  terminalEnvironment(): never { throw new Error('Rules run without a terminal') }
  spawnTerminal(): never { throw new Error('Rules run without a terminal') }

  readonly spawn = vi.fn<(spec: SubprocessSpawnSpec) => SubprocessHandle>()
}

function output(text: string, lossy = false) {
  return { readFrom: vi.fn(() => ({ text, nextOffset: Buffer.byteLength(text), lossy })) }
}

function setup(collected: SubprocessCollectedOutputs = {}, timeoutMs = 5000) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const subprocess = new RulesSubprocess(ctx)
  const directory = bundledRulesDirectory()
  const python = vi.fn(async () => 'rules-python')
  const handle = {
    collected, stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
    done: Promise.resolve({ exitCode: 0, signal: null }), terminate: vi.fn(), waitForExit: vi.fn(async () => true),
  } satisfies SubprocessHandle
  subprocess.spawn.mockReturnValue(handle)
  const rules = pythonRules({ subprocess, python, directory, maxChars: 12, spaceWidth: 0.5,
    timeoutMs, graceMs: 100, maxOutputBytes: 2048 })
  return { subprocess, directory, python, handle, rules }
}

it('skips the interpreter when no shots need subtitles', async () => {
  const { rules, python, subprocess } = setup()
  await expect(rules.run([])).resolves.toEqual([])
  expect(python).not.toHaveBeenCalled()
  expect(subprocess.spawn).not.toHaveBeenCalled()
})

it('sends layout and shot data to isolated Python and returns matching results after exit', async () => {
  const { handle, rules, subprocess, directory } = setup()
  const digest = rules.digest()
  expect(rules.digest()).toBe(digest)
  const stdout = output(JSON.stringify({ rules_sha256: await digest, shots: [result] }))
  subprocess.spawn.mockReturnValue({ ...handle, collected: { stdout } })
  await expect(rules.run([shot])).resolves.toEqual([result])
  const signal = subprocess.spawn.mock.calls[0]?.[0].signal
  expect(signal).toBeInstanceOf(AbortSignal)
  expect(subprocess.spawn).toHaveBeenCalledExactlyOnceWith({
    argv: ['rules-python', '-B', '-I', join(directory, 'run.py')], cwd: directory, env: { PYTHONUTF8: '1' },
    signal, graceMs: 100, stdio: {
      stdin: { data: JSON.stringify({ max_chars: 12, space_width: 0.5, shots: [shot] }) },
      stdout: { maxBytes: 2048 }, stderr: { maxBytes: 65_536 },
    },
  })
  expect(handle.waitForExit).toHaveBeenCalledBefore(stdout.readFrom)
})

it.each([
  { collected: {}, message: '没有诊断输出' },
  { collected: { stdout: output('partial', true), stderr: output('  stream limit\n') }, message: 'stream limit' },
  { collected: { stdout: output(' '), stderr: output(' ') }, message: '没有诊断输出' },
] satisfies { collected: SubprocessCollectedOutputs; message: string }[])(
  'reports missing or incomplete output with $message', async ({ collected, message }) => {
    const { rules } = setup(collected)
    const run = rules.run([shot])
    await expect(run).rejects.toMatchObject({ code: 'EPISODE_SUBTITLES_RULES_UNAVAILABLE' })
    await expect(run).rejects.toThrow(message)
  },
)

it('reports the runner diagnostic without forwarding partial subtitles', async () => {
  const { rules } = setup({ stdout: output(JSON.stringify({
    error: { code: 'missing_pypinyin', message: 'pypinyin is missing' }, shots: [result],
  })) })
  const run = rules.run([shot])
  await expect(run).rejects.toMatchObject({ code: 'EPISODE_SUBTITLES_RULES_UNAVAILABLE' })
  await expect(run).rejects.toThrow('pypinyin is missing')
})

it.each([
  { digestMatches: false, shots: [result] },
  { digestMatches: true, shots: undefined },
  { digestMatches: true, shots: [] },
])('rejects a different rules digest or an incomplete set of shots', async ({ digestMatches, shots }) => {
  const { rules, handle, subprocess } = setup()
  const stdout = output(JSON.stringify({ rules_sha256: digestMatches ? await rules.digest() : 'different', shots }))
  subprocess.spawn.mockReturnValue({ ...handle, collected: { stdout } })
  await expect(rules.run([shot])).rejects.toMatchObject({ code: 'EPISODE_SUBTITLES_RULES_MISMATCH' })
})

it('waits for exit when the process result rejects', async () => {
  const { rules, subprocess, handle } = setup()
  const failure = new Error('process transport closed')
  subprocess.spawn.mockImplementation(() => ({ ...handle, done: Promise.reject(failure) }))
  await expect(rules.run([shot])).rejects.toBe(failure)
  expect(handle.waitForExit).toHaveBeenCalledOnce()
})

it('preserves caller cancellation and waits for the child to exit', async () => {
  const controller = new AbortController()
  const cancellation = new Error('subtitle generation cancelled')
  const { rules, subprocess, handle } = setup()
  subprocess.spawn.mockImplementation((spec) => {
    controller.abort(cancellation)
    expect(spec.signal?.reason).toBe(cancellation)
    return handle
  })
  await expect(rules.run([shot], controller.signal)).rejects.toBe(cancellation)
  expect(handle.waitForExit).toHaveBeenCalledOnce()
})

it('reports timeout even when the stopped child exits zero', async () => {
  const { rules, subprocess, handle } = setup({}, 10)
  subprocess.spawn.mockImplementation(({ signal }) => ({
    ...handle,
    done: new Promise(resolve => signal?.addEventListener('abort', () => {
      resolve({ exitCode: 0, signal: null })
    }, { once: true })),
  }))
  await expect(rules.run([shot])).rejects.toMatchObject({ code: 'EPISODE_SUBTITLES_RULES_TIMEOUT' })
  expect(handle.waitForExit).toHaveBeenCalledOnce()
})
