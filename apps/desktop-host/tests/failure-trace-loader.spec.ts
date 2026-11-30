/** Failure traces through the real Loader, agent loop and JSONL Session storage: the sidecar file and unchanged requests. */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { runLoaderSmoke, LOADER_SMOKE_TEST_TIMEOUT_MS } from '@deepseek-ai/dsh-loader-smoke'

// One line of the run's JSON output, or undefined when the line is not JSON.
function jsonLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    // Progress lines on stdout are not JSON records.
    return undefined
  }
}

const request = z.object({
  system: z.string().nullable(),
  messages: z.array(z.looseObject({ role: z.string(), content: z.array(z.looseObject({ type: z.string() })) })),
})

it('writes the trace beside the failed Session log and keeps it out of every later model request', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'failure-trace-loader-'))
  const patch = fileURLToPath(new URL('./fixtures/failure-trace/cordis.yml', import.meta.url))
  const base = { label: 'failure trace', cwd, configPath: patch, sourceImport: 'tsx/esm' as const, mode: 'src' as const,
    binScript: fileURLToPath(new URL('../../cli/src/bin.ts', import.meta.url)),
    tsconfigPath: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) }
  try {
    const failed = await runLoaderSmoke({ ...base, expectedExitCode: 1,
      binArgs: ['--profile', 'headless', '--patch', patch, '--json', 'Call the probe once.'] })
    expect(failed.stderr).toContain('HTTP_400')
    const header = failed.stdout.split('\n').flatMap((line) => {
      const parsed = z.object({ type: z.literal('session'), sessionId: z.string() }).safeParse(jsonLine(line))
      return parsed.success ? [parsed.data] : []
    })[0]
    if (header === undefined) throw new Error('the failed run printed no Session identity')

    const names = await readdir(join(cwd, '.sessions'), { recursive: true })
    const traceNames = names.filter(name => name.includes('failure-traces') && name.endsWith('.json'))
    expect(traceNames).toHaveLength(1)
    const logName = names.find(name => /session\.v\d+\.jsonl$/u.test(name))
    expect(logName).toBeDefined()
    // The trace folder sits in the folder of the Session log.
    expect(join(traceNames[0]!, '..', '..')).toBe(join(logName!, '..'))
    const trace: unknown = JSON.parse(await readFile(join(cwd, '.sessions', traceNames[0]!), 'utf8'))
    expect(trace).toMatchObject({
      version: 1, sessionId: header.sessionId, turn: 1, step: 2,
      error: { name: 'LlmError', code: 'HTTP_400', status: 400 },
      calls: [{ callId: 'probe-1', name: 'probe', arguments: 'note=hello there api_key=[redacted]', resultChars: 'probe result body'.length }],
    })
    const traceText = JSON.stringify(trace)
    for (const hidden of ['sk-fixture', 'probe result body', 'upstream rejected', 'Call the probe']) expect(traceText).not.toContain(hidden)
    expect(await readFile(join(cwd, 'client-error.txt'), 'utf8'))
      .toMatch(/^400 Bad Request: upstream rejected the prompt text\nLast tool calls \(UTC\): probe \d{2}:\d{2}:\d{2}$/u)

    await runLoaderSmoke({ ...base,
      binArgs: ['--profile', 'headless', '--patch', patch, '--session-id', header.sessionId, '--json', 'RESUME after the failure'] })
    const requests = (await readFile(join(cwd, 'requests.jsonl'), 'utf8')).trim().split('\n').map(line => request.parse(JSON.parse(line)))
    // The title request has its own system text; the agent requests carry the Session history.
    const agentRequests = requests.filter(entry => entry.system === null)
    expect(agentRequests).toHaveLength(3)
    const [, rejected, resumed] = agentRequests
    // The resumed request is the rejected one plus the new task: the failure added nothing to the history.
    expect(resumed!.messages.slice(0, -1)).toEqual(rejected!.messages)
    expect(resumed!.messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'RESUME after the failure' }] })
    const sent = JSON.stringify(requests)
    for (const hidden of ['Last tool calls', 'failure-traces', 'failure trace']) expect(sent).not.toContain(hidden)
    expect((await readdir(join(cwd, '.sessions'), { recursive: true })).filter(name => name.endsWith('.json') && name.includes('failure-traces')))
      .toHaveLength(1)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}, 2 * LOADER_SMOKE_TEST_TIMEOUT_MS)
