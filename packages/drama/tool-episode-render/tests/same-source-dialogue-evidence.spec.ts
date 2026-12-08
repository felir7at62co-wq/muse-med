/** Pending trial authority comes only from matched native calls and Host-owned results. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import * as Json from '@deepseek-ai/dsh-storage-json'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { openIssuedReceiptLedger, type IssuedReceiptLedger } from '../src/issued-receipts.ts'
import { createSameSourceDialogueTrialReader, type SameSourceDialogueTrialReader } from '../src/same-source-dialogue-evidence.ts'
import { sameSourceDialogueTrialSchema, type SameSourceDialogueTrial } from '../src/same-source-dialogue-trial.ts'

const signal = new AbortController().signal
const sha = (value: string) => createHash('sha256').update(value).digest('hex')

async function fixture(persistent = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-trial-authority-')))
  const project = join(root, 'project'), other = join(root, 'other')
  const output = join(project, 'editing', 'same-source-dialogue-trial-14-Ab12Cd', 'clip.mp4')
  await Promise.all([mkdir(join(project, 'editing', 'same-source-dialogue-trial-14-Ab12Cd'), { recursive: true }), mkdir(other)])
  const original = join(project, 'original.mp4'), reordered = join(project, 'reordered.mp4')
  await Promise.all([writeFile(original, 'original'), writeFile(reordered, 'reordered'), writeFile(output, 'trial')])
  const trial = sameSourceDialogueTrialSchema.parse({
    kind: 'muse_same_source_dialogue_trial', version: 1, project, episode: '14',
    reordered: { project, episode: '14', original: { path: original, sha256: sha('original') },
      output: { path: reordered, sha256: sha('reordered') }, startMs: 0, endMs: 4000, durationSeconds: 4,
      frameOrder: { frameRate: '24/1', sourceFrameCount: 96, audioSampleRate: 48000, audioSampleCount: 192000,
        ranges: [{ startFrame: 48, endFrame: 96 }, { startFrame: 0, endFrame: 48 }] },
      pictureClock: { status: 'matching', matchingSamples: 4 } },
    recipe: { target: { startSample: 24000, endSample: 33600 }, donor: { startSample: 120000, endSample: 128640 },
      ambience: { startSample: 168000, endSample: 168960 }, gain: .72, fadeSamples: 264 },
    output: { path: output, sha256: sha('trial') },
    video: { packetsSha256: sha('packets'), frames: 96, timeBase: '1/12288' },
    audio: { sampleRate: 48000, sampleFormat: 's16le', channels: 2, samples: 192000,
      beforeSha256: sha('before'), afterSha256: sha('after'), outsideTargetSha256: sha('outside'),
      targetBeforeSha256: sha('target-before'), targetAfterSha256: sha('target-after') },
    reviewStatus: 'pending_review', listeningVerified: false, sourceApproved: false,
  })
  const contexts: Context[] = []
  onTestFinished(async () => {
    for (const ctx of contexts.reverse()) await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const start = async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: project })
    if (persistent) {
      await ctx.plugin(Storage)
      await ctx.plugin(Json, { root: join(root, 'host') })
      await ctx.plugin(Domain, { backend: 'json', routes: {} })
    }
    let installed: { ledger: IssuedReceiptLedger | undefined; read: SameSourceDialogueTrialReader } | undefined
    await ctx.plugin(Object.assign(async (scope: Context) => {
      const ledger = persistent ? await openIssuedReceiptLedger(scope) : undefined
      installed = { ledger, read: await createSameSourceDialogueTrialReader(scope, ledger) }
    }, { inject: ['sessionProjections', 'sandboxPolicy', ...(persistent ? ['storageDomain'] : [])] }))
    if (installed === undefined) throw new Error('Trial evidence owner did not mount')
    const session = ctx.sessions.create(SessionId('trial-author'), { meta: { cwd: project } })
    return { ctx, ...installed, session }
  }
  const started = await start()
  const args = (value = trial) => ({ project: value.project, episode: 14, reorder_receipt: value.reordered,
    target: { start_sample: value.recipe.target.startSample, end_sample: value.recipe.target.endSample },
    donor: { start_sample: value.recipe.donor.startSample, end_sample: value.recipe.donor.endSample },
    ...(value.recipe.ambience === undefined ? {} : { ambience: {
      start_sample: value.recipe.ambience.startSample, end_sample: value.recipe.ambience.endSample } }),
    gain: value.recipe.gain, fade_samples: value.recipe.fadeSamples })
  let sequence = 0
  const record = (options: {
    trial?: SameSourceDialogueTrial
    arguments?: unknown
    name?: string
    isError?: boolean
    session?: typeof started.session
    body?: boolean
    before?: boolean
    resultStep?: number
  } = {}) => {
    const value = options.trial ?? trial, step = ++sequence, callId = ToolCallId(`trial-${step}`)
    const session = options.session ?? started.session
    if (options.before !== false) session.append('tool/call', { turn: 1, step, callId,
      name: options.name ?? 'drama_trial_same_source_dialogue', arguments: JSON.stringify(options.arguments ?? args(value)) })
    session.append('tool/result', { turn: 1, step: options.resultStep ?? step,
      message: createToolResultMessage({ callId, isError: options.isError ?? false,
        content: [{ type: 'text', text: JSON.stringify(value) }] }),
      ...(options.body === false ? {} : { meta: { [TOOL_BODY_META_KEY]: z.json().parse(value) } }) }, { surfaceOp: 'append' })
    return callId
  }
  return { root, project, other, trial, args, record, start, ...started }
}

it('reads an exact native success as a copied pending receipt without source or listening approval', async () => {
  const f = await fixture()
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  const callId = f.record()
  const issued = f.read(f.session, f.trial, signal)
  expect(issued).toMatchObject({ trial: f.trial, issuerSessionId: f.session.id, callId })
  expect(issued.fingerprint).toMatch(/^[a-f0-9]{64}$/u)
  issued.trial.recipe.gain = .5
  expect(f.read(f.session, f.trial, signal)).toMatchObject({ fingerprint: issued.fingerprint,
    trial: { recipe: { gain: .72 }, reviewStatus: 'pending_review', listeningVerified: false, sourceApproved: false } })
})

it.each([
  { before: false }, { name: 'another_tool' }, { isError: true }, { body: false },
  { arguments: {} }, { resultStep: 999 },
])('refuses results without the exact successful native invocation: %j', async (options) => {
  const f = await fixture()
  f.record(options)
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
})

it('binds the complete source receipt, recipe, output and technical measurements', async () => {
  const f = await fixture()
  f.record({ arguments: { ...f.args(), gain: .5 } })
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  f.record()
  for (const changed of [
    { ...f.trial, recipe: { ...f.trial.recipe, gain: .5 } },
    { ...f.trial, output: { ...f.trial.output, sha256: sha('replacement') } },
    { ...f.trial, video: { ...f.trial.video, packetsSha256: sha('other packets') } },
    { ...f.trial, audio: { ...f.trial.audio, outsideTargetSha256: sha('other outside') } },
    { ...f.trial, reordered: { ...f.trial.reordered,
      original: { ...f.trial.reordered.original, sha256: sha('different original') } } },
    { ...f.trial, listeningVerified: true },
  ]) expect(() => f.read(f.session, changed as SameSourceDialogueTrial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
})

it('does not issue a result with mismatched project, reorder, clock or reserved output', async () => {
  const f = await fixture()
  const rows = [
    { ...f.trial, reordered: { ...f.trial.reordered, project: f.other } },
    { ...f.trial, video: { ...f.trial.video, frames: 97 } },
    { ...f.trial, audio: { ...f.trial.audio, samples: 191000 } },
    { ...f.trial, output: { ...f.trial.output, path: join(f.project, 'ordinary.mp4') } },
    { ...f.trial, output: f.trial.reordered.output },
  ]
  for (const trial of rows) {
    f.record({ trial })
    expect(() => f.read(f.session, trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  }
})

it.each(['drama_trial_same_source_dialogue', 'another_tool'])('rejects duplicate call identities reused by %s', async (name) => {
  const f = await fixture()
  const callId = ToolCallId('duplicate-call')
  const call = { turn: 1, step: 1, callId, name: 'drama_trial_same_source_dialogue', arguments: JSON.stringify(f.args()) }
  f.session.append('tool/call', call)
  f.session.append('tool/call', { ...call, name })
  f.session.append('tool/result', { turn: 1, step: 1,
    message: createToolResultMessage({ callId, isError: false, content: [] }),
    meta: { [TOOL_BODY_META_KEY]: z.json().parse(f.trial) } }, { surfaceOp: 'append' })
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  f.record()
  expect(() => f.read(f.session, f.trial, signal)).not.toThrow()
  f.record()
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
})

it('keeps the exact no-padding recipe and ordinary relative project invocation', async () => {
  const f = await fixture()
  const { ambience: _roomTone, ...recipe } = f.trial.recipe
  const trial = { ...f.trial, recipe: { ...recipe, donor: { startSample: 120000, endSample: 129600 } } }
  f.record({ trial, arguments: { ...f.args(trial), project: '.' } })
  expect(f.read(f.session, trial, signal).trial.recipe).toEqual(trial.recipe)
})

it('never mirrors a subagent-issued result into an ordinary worker authority', async () => {
  const f = await fixture(true)
  const child = f.ctx.sessions.create(SessionId('trial-subagent'), { meta: { cwd: f.project, origin: 'subagent' } })
  f.record({ session: child })
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
})

it('revokes durable output identity after conflicting native issuance', async () => {
  const f = await fixture(true)
  f.record()
  const worker = f.ctx.sessions.create(SessionId('conflicting-worker'), { meta: { cwd: f.project } })
  expect(() => f.read(worker, f.trial, signal)).not.toThrow()
  f.record()
  expect(() => f.read(worker, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  await f.ctx.fiber.dispose()
  const next = await f.start()
  expect(() => next.read(next.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
})

it('rejects local, inherited and persisted reads from another workspace or a subagent', async () => {
  const f = await fixture(true)
  f.record()
  const same = f.ctx.sessions.create(SessionId('another-worker'), { meta: { cwd: f.project } })
  expect(f.read(same, f.trial, signal).issuerSessionId).toBe(f.session.id)
  const outside = f.ctx.sessions.create(SessionId('outside'), { meta: { cwd: f.other } })
  const child = f.ctx.sessions.create(SessionId('child'), { meta: { cwd: f.project, origin: 'subagent' } })
  for (const session of [outside, child, undefined]) {
    expect(() => f.read(session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  }
  const fork = f.ctx.sessions.fork(f.session, undefined, SessionId('unissued-fork'))
  const localOnly = await fixture()
  localOnly.record()
  const inherited = localOnly.ctx.sessions.fork(localOnly.session, undefined, SessionId('local-fork'))
  expect(() => localOnly.read(inherited, localOnly.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  expect(f.read(fork, f.trial, signal).fingerprint).toBe(f.read(f.session, f.trial, signal).fingerprint)
})

it('reopens exact Host evidence for an ordinary replacement worker after restart', async () => {
  const f = await fixture(true)
  f.record()
  const expected = f.read(f.session, f.trial, signal)
  await f.ctx.fiber.dispose()
  expect(() => f.read(f.session, f.trial, signal)).toThrow()
  const next = await f.start()
  expect(next.read(next.session, f.trial, signal)).toEqual(expected)
})

it('checks physical paths and cancellation even when an issued value exists', async () => {
  const f = await fixture()
  f.record()
  const cancelled = new AbortController()
  cancelled.abort(new Error('cancelled trial read'))
  expect(() => f.read(f.session, f.trial, cancelled.signal)).toThrow('cancelled trial read')
  await rm(f.trial.output.path)
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  const external = join(f.other, 'external')
  await mkdir(external)
  await writeFile(join(external, 'clip.mp4'), 'external')
  await rmdir(dirname(f.trial.output.path))
  await symlink(external, dirname(f.trial.output.path), process.platform === 'win32' ? 'junction' : 'dir')
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
})

it('uses the platform path key while retaining the full exact receipt fingerprint', async () => {
  const f = await fixture()
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  if (platform === undefined) throw new Error('Missing Node platform descriptor')
  try {
    for (const value of ['linux', 'win32'] as const) {
      Object.defineProperty(process, 'platform', { ...platform, value })
      const session = f.ctx.sessions.create(SessionId(`trial-platform-${value}`), { meta: { cwd: f.project } })
      f.record({ session })
      expect(f.read(session, f.trial, signal).trial).toEqual(f.trial)
      expect(() => f.read(session, { ...f.trial,
        output: { ...f.trial.output, path: f.trial.output.path.toUpperCase() } }, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
    }
  } finally { Object.defineProperty(process, 'platform', platform) }
})

it('ignores malformed native arguments instead of issuing from the visible result text', async () => {
  const f = await fixture()
  const callId = ToolCallId('malformed-trial')
  f.session.append('tool/call', { turn: 1, step: 1, callId, name: 'drama_trial_same_source_dialogue', arguments: '{' })
  f.session.append('tool/result', { turn: 1, step: 1,
    message: createToolResultMessage({ callId, isError: false, content: [] }),
    meta: { [TOOL_BODY_META_KEY]: z.json().parse(f.trial) } }, { surfaceOp: 'append' })
  expect(() => f.read(f.session, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
})

it('rejects a corrupted durable value whose claimed fingerprint belongs to another trial', async () => {
  const f = await fixture(true)
  f.record()
  const issued = f.read(f.session, f.trial, signal)
  if (f.ledger === undefined) throw new Error('Persistent fixture lacks its Host ledger')
  const path = process.platform === 'win32' ? f.trial.output.path.toLowerCase() : f.trial.output.path
  f.ledger.record(f.session, 'episodeSameSourceDialogueTrial', path, { project: f.project, ...issued,
    trial: { ...issued.trial, recipe: { ...issued.trial.recipe, gain: .5 } } })
  const worker = f.ctx.sessions.create(SessionId('corrupted-trial-worker'), { meta: { cwd: f.project } })
  expect(() => f.read(worker, f.trial, signal)).toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
})
