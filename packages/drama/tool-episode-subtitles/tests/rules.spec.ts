import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle, SubprocessOutputReader } from '@deepseek-ai/dsh-subprocess'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import { bundledRulesDirectory, pythonRules } from '../src/rules.ts'
import type { RulesShot, RulesShotResult } from '../src/types.ts'

const shot: RulesShot = { key: 'episode-1-shot-1', audio_sha256: 'a'.repeat(64), words: [], lines: ['阿青回家'],
  names: ['阿青'], decisions: [], flags: [] }
const result: RulesShotResult = { key: shot.key, cues: [], items: [], pending: 0 }

const output = (text: string, lossy = false): SubprocessOutputReader => ({
  readFrom: () => ({ text, nextOffset: Buffer.byteLength(text), lossy }),
})

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocess)
  const waitForExit = vi.fn(async () => true)
  const streams: { stdout?: SubprocessOutputReader; stderr?: SubprocessOutputReader } = {}
  const handle: SubprocessHandle = { stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
    collected: streams, done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit }
  const spawn = vi.spyOn(ctx.subprocess, 'spawn').mockReturnValue(handle)
  onTestFinished(() => { spawn.mockRestore() })
  const directory = bundledRulesDirectory()
  const python = vi.fn(async () => 'rules-python')
  const rules = pythonRules({ subprocess: ctx.subprocess, python, directory, maxChars: 18,
    spaceWidth: 0.5, timeoutMs: 5_000, graceMs: 200, maxOutputBytes: 1_024 })
  return { rules, python, spawn, streams, waitForExit, directory }
}

it('reuses the bundled digest and sends the measured shot and layout to one Python process', async () => {
  const { rules, python, spawn, streams, directory, waitForExit } = await fixture()
  await expect(rules.run([])).resolves.toEqual([])
  expect(python).not.toHaveBeenCalled()
  expect(spawn).not.toHaveBeenCalled()

  const digest = await rules.digest()
  expect(digest).toMatch(/^[a-f0-9]{64}$/)
  streams.stdout = output(JSON.stringify({ rules_sha256: digest, shots: [result] }))
  await expect(rules.run([shot])).resolves.toEqual([result])
  expect(spawn).toHaveBeenCalledOnce()
  expect(spawn.mock.calls[0]?.[0]).toMatchObject({ argv: ['rules-python', '-B', '-I', join(directory, 'run.py')],
    cwd: directory, env: { PYTHONUTF8: '1' }, graceMs: 200, stdio: {
      stdin: { data: JSON.stringify({ max_chars: 18, space_width: 0.5, shots: [shot] }) },
      stdout: { maxBytes: 1_024 }, stderr: { maxBytes: 65_536 },
    } })
  expect(waitForExit).toHaveBeenCalledOnce()
})

it.each(['missing', 'truncated', 'blank'] as const)('reports a %s response with bounded diagnostics', async (kind) => {
  const { rules, streams, waitForExit } = await fixture()
  if (kind === 'truncated') streams.stdout = output('{"shots":[]}', true)
  if (kind === 'blank') streams.stdout = output('  \n')
  if (kind !== 'missing') streams.stderr = output('\nPython dependency unavailable\n')

  const refusal = rules.run([shot])
  await expect(refusal).rejects.toHaveProperty('code', 'EPISODE_SUBTITLES_RULES_UNAVAILABLE')
  await expect(refusal).rejects.toThrow(kind === 'missing' ? '没有诊断输出' : 'Python dependency unavailable')
  expect(waitForExit).toHaveBeenCalledOnce()
})

it('returns the runner’s interpreter error before accepting the result', async () => {
  const { rules, streams } = await fixture()
  streams.stdout = output(JSON.stringify({ error: { code: 'missing_pypinyin', message: 'pypinyin must be installed' } }))

  const refusal = rules.run([shot])
  await expect(refusal).rejects.toHaveProperty('code', 'EPISODE_SUBTITLES_RULES_UNAVAILABLE')
  await expect(refusal).rejects.toThrow('pypinyin must be installed')
})

it.each(['digest', 'shape', 'count'] as const)('rejects a rules response with a mismatched %s', async (kind) => {
  const { rules, streams } = await fixture()
  const digest = await rules.digest()
  const returned = { rules_sha256: kind === 'digest' ? 'invalid' : digest,
    shots: kind === 'shape' ? {} : kind === 'count' ? [] : [result] }
  streams.stdout = output(JSON.stringify(returned))

  await expect(rules.run([shot])).rejects.toHaveProperty('code', 'EPISODE_SUBTITLES_RULES_MISMATCH')
})

it('waits for process exit before reporting a caller’s cancellation', async () => {
  const { rules, spawn, waitForExit } = await fixture()
  const failure = new Error('subtitle job cancelled')
  const signal = AbortSignal.abort(failure)

  await expect(rules.run([shot], signal)).rejects.toBe(failure)
  expect(spawn.mock.calls[0]?.[0].signal?.aborted).toBe(true)
  expect(waitForExit).toHaveBeenCalledOnce()
})

it('reports the deadline even when the Python process has already returned a successful exit code', async () => {
  const { rules, waitForExit } = await fixture()
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  try {
    await expect(rules.run([shot])).rejects.toHaveProperty('code', 'EPISODE_SUBTITLES_RULES_TIMEOUT')
    expect(waitForExit).toHaveBeenCalledOnce()
  } finally {
    deadline.mockRestore()
  }
})
