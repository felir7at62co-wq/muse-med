/** The sign-in mask with the real output-limit and background-job plugins Muse mounts beside it. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SpillLocator, SpillStore, type SaveTextSpill, type SpillRef } from '@deepseek-ai/dsh-spill'
import * as SpillPolicy from '@deepseek-ai/dsh-spill-policy'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import type { JobHandle, JobOutcome } from '@deepseek-ai/dsh-jobs'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, expect, it } from 'vitest'
import { mountMuseSecretRedaction, REDACTED_SECRET } from '../src/secret-redaction.ts'
import { writeMuseSession } from '../src/session.ts'

const token = 'Tk9_'.repeat(11)
const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(async context => context.fiber.dispose()))
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

/** Records what would be written to spill files instead of writing them. */
class RecordingSpillStore extends SpillStore {
  readonly saves: SaveTextSpill[] = []
  async saveText(input: SaveTextSpill): Promise<SpillRef> {
    this.saves.push(input)
    return { locator: SpillLocator(`/spill/${input.suggestedName}`), bytes: Buffer.byteLength(input.content, 'utf8'), retrievalHint: 'recorded' }
  }
}

async function signedIn(): Promise<{ readonly ctx: Context; readonly sessionFile: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'muse-secret-composition-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl: 'https://muse.test', username: 'owner', cookie: `__Host-muse=${token}` })
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  return { ctx, sessionFile }
}

const mountMask = async (ctx: Context, sessionFile: string): Promise<void> => {
  await ctx.plugin({ inject: ['tools'], apply: (scope: Context) => { mountMuseSecretRedaction(scope, { sessionFile }) } }).await()
}

for (const order of ['mask mounted after the output limit', 'mask mounted before the output limit'] as const) {
  it(`keeps the output limit and writes no token to a spill file when the ${order}`, async () => {
    const { ctx, sessionFile } = await signedIn()
    await ctx.plugin(RecordingSpillStore)
    const store = ctx.get('spillStore')
    if (!(store instanceof RecordingSpillStore)) throw new Error('the recording spill store is not mounted')
    if (order === 'mask mounted after the output limit') {
      await ctx.plugin(SpillPolicy, { maxInlineTokens: 64 })
      await mountMask(ctx, sessionFile)
    } else {
      await mountMask(ctx, sessionFile)
      await ctx.plugin(SpillPolicy, { maxInlineTokens: 64 })
    }
    const body = `${'log line\n'.repeat(400)}cookie __Host-muse=${token}\n${'log line\n'.repeat(400)}`
    ctx.tools.register(defineContentToolFixture({
      name: 'big', description: 'Print a long log.', parameters: {},
      async execute(): Promise<ContentBlock[]> { return [{ type: 'text', text: body }] },
    }))
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(SessionId(`spill-${order.length}`))
    const result = await executeToolFixture(ctx, { name: 'big', arguments: {}, callId: ToolCallId('big-1'), signal: new AbortController().signal, agent })
    const inline = JSON.stringify(result.content)
    expect(inline).not.toContain(token)
    expect(inline.length).toBeLessThan(body.length / 4)
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]?.content).not.toContain(token)
    expect(store.saves[0]?.content).toContain(`__Host-muse=${REDACTED_SECRET}`)
  })
}

it('a finished background job read through job_output is masked, and with Muse presets its notice carries no output', async () => {
  const { ctx, sessionFile } = await signedIn()
  await ctx.plugin(LocalJobRegistry, {})
  await ctx.plugin(ToolJobs, { completionDelivery: 'quiet', inlineOutputBytes: 0 })
  await mountMask(ctx, sessionFile)
  const harness = await mountAgentLoopTestHarness(ctx)
  const owner = SessionId('background-owner')
  const agent = await harness.create(owner)
  const start = async (): Promise<{ readonly id: string; readonly settle: (outcome: JobOutcome) => void }> => {
    let handle: JobHandle | undefined
    let settle: ((outcome: JobOutcome) => void) | undefined
    const id = ctx.jobs.start({ kind: 'bash', label: 'cat session.json', owner,
      run: (job) => { handle = job; return { cancel() {}, done: new Promise<JobOutcome>((resolve) => { settle = resolve }) } } })
    if (handle === undefined || settle === undefined) throw new Error('the job did not start')
    handle.append(await readFile(sessionFile, 'utf8'), { channel: 'stdout' })
    return { id, settle }
  }
  const finished = await start()
  finished.settle({ status: 'completed', detail: 'exit code: 0' })
  await setImmediate()
  const notices = JSON.stringify(harness.claim(agent, 'next-step', 1))
  expect(notices).toContain('job_output')
  expect(notices).not.toContain(token)
  const running = await start()
  const read = await executeToolFixture(ctx, {
    name: 'job_output', arguments: { job_id: running.id }, callId: ToolCallId('read-1'), signal: new AbortController().signal, agent })
  expect(JSON.stringify(read.content)).not.toContain(token)
  expect(JSON.stringify(read.content)).toContain(REDACTED_SECRET)
  running.settle({ status: 'completed', detail: 'exit code: 0' })
})
