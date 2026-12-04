/** Native Host ownership retained while a reviewed source is rendered and published. */
import { isAbsolute } from 'node:path'
import { realpathSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import {
  GenerationSessionBindings,
  captureGenerationBinding,
  type GenerationExecutionLease,
} from '@deepseek-ai/dsh-tool-jubian/generation-binding'
import { createVideoSourceQaVerifier } from '@deepseek-ai/dsh-tool-video-inspect/source-qa'
import type { EpisodeSourceAuthorityFactory, EpisodeSourceQaAuthority } from './episode-source-authority-types.ts'

const evidenceTools = new Set(['video_ocr', 'video_inspect', 'video_source_review'])
const evidenceEpochSchema = z.object({ revision: z.number().int(), unknown: z.number().int(),
  sources: z.record(z.string(), z.number().int()), native: z.record(z.string(), z.string()) })
type EvidenceEpoch = z.infer<typeof evidenceEpochSchema>

function sourceKey(path: unknown): string {
  if (typeof path !== 'string' || !isAbsolute(path)) return ''
  try {
    const real = realpathSync.native(path)
    return process.platform === 'win32' ? real.toLowerCase() : real
  } catch { return '' }
}

function callSource(args: unknown): string {
  try {
    const input: unknown = typeof args === 'string' ? JSON.parse(args) : args
    return sourceKey(z.object({ file_path: z.string() }).safeParse(input).data?.file_path)
  } catch { return '' }
}

/** Keep monotonic per-source revisions; unknown or evicted evidence invalidates all outstanding leases. */
function observeEvidence(state: EvidenceEpoch, event: SessionEvent): EvidenceEpoch {
  let native = state.native, key: string
  if (event.type === 'video/review') key = sourceKey(event.data.kind === 'start' ? event.data.review.path : event.data.path)
  else if (event.type === 'tool/call' && evidenceTools.has(event.data.name)) {
    key = callSource(event.data.arguments)
    native = { ...native, [event.data.callId]: key }
  } else if (event.type === 'tool/result' && Object.hasOwn(native, event.data.message.toolCallId)) {
    const { [event.data.message.toolCallId]: completed, ...pending } = native
    key = completed ?? ''
    native = pending
  } else if ((event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch') && evidenceTools.has(event.data.name)) {
    key = callSource(event.data.arguments)
  } else return state
  if (!key) return { ...state, native, revision: event.seq, unknown: event.seq }
  if (!Object.hasOwn(state.sources, key) && Object.keys(state.sources).length >= 2048) {
    return { revision: event.seq, unknown: event.seq, native, sources: { [key]: event.seq } }
  }
  return { ...state, native, revision: event.seq, sources: { ...state.sources, [key]: event.seq } }
}

/** Refuse restored copies, delegated children, and registry replacements. */
function assertOwner(ctx: Context, agent: Agent, sessionId: SessionId): void {
  if (agent.id !== sessionId || agent.session.id !== sessionId || agent.session.header.origin === 'subagent'
    || ctx.agents.get(sessionId) !== agent || ctx.sessions.get(sessionId) !== agent.session) {
    throw new Error('SOURCE_QA_SESSION: source review requires its registered ordinary Session')
  }
}

/**
 * Retain real Session, workspace, model, directory and source-review owners.
 * @param ctx - Native Host scope supplying the controller, filesystem and projection owners.
 * @returns A factory that acquires an exact saved binding when supplied, otherwise captures the named Session.
 * Publication claims the actual Agent maintenance slot and consumes the authority before queued input wakes.
 * Maintenance excludes the Agent driver, not arbitrary Host appends; source events revoke the authority monotonically.
 */
export async function createEpisodeSourceAuthorityResolver(ctx: Context): Promise<EpisodeSourceAuthorityFactory> {
  for (const name of ['sessionController', 'agents', 'sessions', 'generationWorkspaceAuthority',
    'workingDirectory', 'fs', 'sandboxPolicy', 'sessionProjections', 'tools'] as const) {
    if (ctx.get(name) === undefined) throw new Error(`SOURCE_QA_HOST_UNAVAILABLE: missing ${name}`)
  }
  const verifySourceQa = await createVideoSourceQaVerifier(ctx)
  const fallbackBindings = new GenerationSessionBindings(ctx)
  const epoch = await ctx.sessionProjections.register<'episodeSourceAuthorityEpoch', EvidenceEpoch>({
    key: 'episodeSourceAuthorityEpoch', stateVersion: 2, stateSchema: evidenceEpochSchema,
    init: () => ({ revision: -1, unknown: -1, sources: {}, native: {} }), apply: observeEvidence,
  })
  const lifetime = new AbortController()
  const pending = new Set<Promise<unknown>>()
  const held = new Set<{ session: Session; check(): void; release(): void }>()
  const track = <T>(operation: () => Promise<T>): Promise<T> => {
    const task = operation()
    pending.add(task)
    void task.then(() => { pending.delete(task) }, () => { pending.delete(task) })
    return task
  }
  ctx.on('session/event', (session) => {
    for (const entry of held) if (entry.session === session) entry.check()
  }, { global: true })
  ctx.on('session/disposed', (session) => {
    for (const entry of held) if (entry.session === session) entry.release()
  }, { global: true })
  // Retained projection readers remain readable after their registrations unload.
  ctx.effect(() => async () => {
    lifetime.abort(new Error('SOURCE_QA_OWNER_DISPOSED: Host source-review scope unloaded'))
    await Promise.allSettled([...pending])
    for (const entry of [...held]) entry.release()
  }, 'episode.sourceAuthority')

  return (sessionId, projectDir, signal, expected) => track(async () => {
    const ownerSignal = AbortSignal.any([signal, lifetime.signal])
    ownerSignal.throwIfAborted()
    if (expected !== undefined && expected.sessionId !== sessionId) {
      throw new Error('SOURCE_QA_SESSION: saved binding names another Session')
    }
    const observed = ctx.sessions.get(sessionId)
    let rootId = sessionId, reviewSession = observed
    const ancestry = new Set<SessionId>()
    while (reviewSession?.header.origin === 'subagent') {
      if (ancestry.has(rootId) || !reviewSession.header.parentSession) throw Error('SOURCE_QA_SESSION: invalid delegation ancestry')
      ancestry.add(rootId)
      rootId = reviewSession.header.parentSession
      reviewSession = ctx.sessions.get(rootId)
      if (!reviewSession && ancestry.has(rootId)) throw Error('SOURCE_QA_SESSION: invalid delegation ancestry')
    }
    const found = await ctx.sessionController.resolveAgent(rootId)
    if ('error' in found) throw found.error
    ownerSignal.throwIfAborted()
    const agent = found.agent
    assertOwner(ctx, agent, rootId)
    const sourceSession = observed ?? agent.session
    const revision = epoch.stateOf(sourceSession).revision
    let lease: GenerationExecutionLease | undefined
    try {
      const bindings = ctx.get('jubianGenerationSessionBindings') ?? fallbackBindings
      const owner = ctx.generationWorkspaceAuthority
      const readOnly = owner.captureReview !== undefined && owner.acquireReview !== undefined
      const current = readOnly ? await captureGenerationBinding(ctx, agent, ownerSignal, true) : undefined
      if (readOnly && !current) {
        throw Error('SOURCE_QA_OWNER_UNAVAILABLE: original read-only review ownership is missing or revoked')
      }
      if (readOnly && expected && !isDeepStrictEqual(agent.model.current(), expected.model)) {
        throw Error('SOURCE_QA_OWNER_UNAVAILABLE: current selection does not match the captured review')
      }
      const captured = !readOnly && expected === undefined
        ? await bindings.capture(agent, ownerSignal)
        : undefined
      const ownedBinding = expected ? { ...expected, sessionId: rootId } : current ?? captured?.binding
      const binding = ownedBinding && { ...ownedBinding, sessionId }
      lease = readOnly && ownedBinding ? await owner.acquireReview?.(ownedBinding, ownerSignal)
        : expected === undefined ? captured?.lease : await bindings.acquire(agent, { ...expected, sessionId: rootId }, ownerSignal)
      if (binding === undefined || lease === undefined) {
        throw new Error('SOURCE_QA_OWNER_UNAVAILABLE: native workspace, model or directory owner unavailable')
      }
      const execution = lease
      const revoked = new AbortController()
      const active = AbortSignal.any([ownerSignal, revoked.signal, execution.signal])
      let detachOwner: (() => Promise<void>) | undefined
      const release = () => {
        if (!revoked.signal.aborted) revoked.abort(new Error('SOURCE_QA_AUTHORITY_RELEASED: source authority released'))
        active.removeEventListener('abort', release)
        held.delete(entry)
        execution.release()
        const detach = detachOwner
        detachOwner = undefined
        void detach?.()
      }
      const watched = new Set<string>()
      const check = () => {
        const current = epoch.stateOf(sourceSession)
        const changed = !watched.size || watched.has('') ? current.revision > revision
          : current.unknown > revision || [...watched].some(key => (current.sources[key] ?? -1) > revision)
        if (changed && !revoked.signal.aborted) {
          revoked.abort(new Error('SOURCE_QA_CHANGED: source review changed after authority acquisition'))
        }
      }
      const entry = { session: sourceSession, check, release }
      const assertCurrent = () => {
        active.throwIfAborted()
        check()
        active.throwIfAborted()
        assertOwner(ctx, agent, rootId)
        if (sourceSession !== agent.session && ctx.sessions.get(sessionId) !== sourceSession) throw Error('SOURCE_QA_SESSION: delegated reviewer changed')
        execution.assertCurrent()
      }
      active.addEventListener('abort', release, { once: true })
      held.add(entry)
      if (readOnly) detachOwner = agent.ctx.effect(() => release, 'episode.sourceReadLease')
      assertCurrent()
      const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
      const [project, workspace, sandbox] = await Promise.all([
        ctx.fs.resolve(projectDir, { cwd: binding.workingDirectory, signal: active }),
        ctx.fs.resolve(binding.workspacePath, { signal: active }),
        ctx.fs.resolve(policy.workspaceRoot, { signal: active }),
      ])
      const projectPath = ctx.fs.processPath(project)
      const workspaceRoot = ctx.fs.processPath(workspace)
      if (!isAbsolute(projectPath) || !isAbsolute(workspaceRoot)
        || !ctx.fs.contains(workspace, project) || !ctx.fs.contains(sandbox, project)
        || (await ctx.fs.stat(project, active))?.type !== 'directory'
        || (await ctx.fs.stat(workspace, active))?.type !== 'directory'
        || (await ctx.fs.stat(sandbox, active))?.type !== 'directory') {
        throw new Error('SOURCE_QA_PROJECT: project is outside the original authorized workspace')
      }
      assertCurrent()
      const assertProject = async (operationSignal: AbortSignal) => {
        assertCurrent()
        const currentPolicy = ctx.sandboxPolicy.resolve({ session: agent.session })
        const [currentProject, currentWorkspace, currentSandbox] = await Promise.all([
          ctx.fs.resolve(projectDir, { cwd: binding.workingDirectory, signal: operationSignal }),
          ctx.fs.resolve(binding.workspacePath, { signal: operationSignal }),
          ctx.fs.resolve(currentPolicy.workspaceRoot, { signal: operationSignal }),
        ])
        if (currentProject.targetKey !== project.targetKey || currentWorkspace.targetKey !== workspace.targetKey
          || currentSandbox.targetKey !== sandbox.targetKey || !ctx.fs.contains(currentWorkspace, currentProject)
          || !ctx.fs.contains(currentSandbox, currentProject) || (await ctx.fs.stat(currentProject, operationSignal))?.type !== 'directory') {
          release()
          throw new Error('SOURCE_QA_PROJECT: authorized project identity changed')
        }
        assertCurrent()
      }
      const authority: EpisodeSourceQaAuthority = {
        binding, sessionId, publicationOwner: rootId, workspaceRoot, signal: active, assertCurrent, release,
        verify: (evidence, operationSignal) => track(async () => {
          const verifying = AbortSignal.any([active, operationSignal])
          watched.add(sourceKey(evidence.mediaPath))
          await assertProject(verifying)
          if (evidence.sessionId !== sessionId) throw new Error('SOURCE_QA_SESSION: evidence belongs to another Session')
          for (const file of [evidence.mediaPath, evidence.ocrPath, evidence.inspectionPath]) {
            const target = await ctx.fs.resolve(file, { cwd: projectPath, signal: verifying })
            if (!ctx.fs.contains(file === evidence.mediaPath ? project : workspace, target)
              || !ctx.fs.contains(sandbox, target) || (await ctx.fs.stat(target, verifying))?.type !== 'file') {
              throw new Error('SOURCE_QA_PROJECT: source or Session evidence is outside its original authorized root')
            }
          }
          const chain = evidence.jubianEraseUpscale
          if (chain) {
            const chainProject = await ctx.fs.resolve(chain.projectDir, { cwd: projectPath, signal: verifying })
            if (chainProject.targetKey !== project.targetKey) throw Error('SOURCE_QA_PROJECT: native processing belongs to another project')
          }
          if (evidence.localRepair || evidence.localDialoguePatch || chain) {
            const presets = ctx.get('agentPresets')
            const composed = agent.session.header.agentPreset !== undefined || presets?.composedPreset(agent.ctx) !== undefined
            const verifyLocal = composed ? presets?.serviceFor(agent, 'episodeLocalSourceVerification') : ctx.get('episodeLocalSourceVerification')
            if (!verifyLocal) throw Error('SOURCE_QA_HOST_UNAVAILABLE: 等待源片处理回执核验服务。')
            await verifyLocal(agent.session, evidence, verifying)
          }
          await verifySourceQa(sourceSession, evidence, verifying)
          await assertProject(verifying)
        }),
        withPublication: publish => track(async () => {
          assertCurrent()
          return publishWhenIdle(agent, active, async (maintenance) => {
            try {
              const publishing = AbortSignal.any([active, maintenance])
              await assertProject(publishing)
              const result = await publish(publishing)
              await assertProject(publishing)
              return result
            } finally {
              // Release before maintenance wakes queued input; an in-flight directory ensure must not inherit this guard.
              release()
            }
          })
        }),
      }
      return authority
    } catch (error) {
      lease?.release()
      throw error
    }
  })
}

/** Wait for the existing driver or maintenance operation without taking its turn or changing its model. */
async function publishWhenIdle<T>(agent: Agent, signal: AbortSignal, publish: (maintenance: AbortSignal) => Promise<T>): Promise<T> {
  for (;;) {
    signal.throwIfAborted()
    let result: Promise<T>
    try { result = agent.runMaintenance(publish) }
    catch (error) {
      if (!(error instanceof Error) || !error.message.endsWith(' already has active work')) throw error
      const interrupted = Promise.withResolvers<never>()
      const cancel = () => { interrupted.reject(signal.reason) }
      signal.addEventListener('abort', cancel, { once: true })
      try { await Promise.race([agent.whenIdle(), interrupted.promise]) }
      finally { signal.removeEventListener('abort', cancel) }
      continue
    }
    return await result
  }
}
