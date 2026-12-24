import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { z } from 'zod'
import type { GenerationSessionBindings } from './generation-binding.ts'
import type { GenerationWatchStore } from './generation-watch-store.ts'
import { recordedSubmissionBinding, type GenerationWatchSessionReader } from './generation-watch-attestor.ts'
import { recordedVideoPreview, recoveryProject } from './video-recovery-project.ts'
import { readVideoBatchPreviews } from './native.ts'
import { bodyHash } from './write.ts'

const assignment = z.object({ kind: z.literal('muse-coordination'), purpose: z.literal('assignment'),
  form: z.literal('relay'), sender: z.string(), taskId: z.string(), revision: z.number().int().positive() })

/**
 * Read a single, already observed assignment without starting or advancing a watcher.
 * @param persistence - Original session history.
 * @param bindings - Live workspace and model ownership.
 * @param store - Host watch checkpoints.
 * @param ledger - Native submission evidence.
 * @returns A private lookup exposing only a historical status.
 */
export function managedVideoReceipt(persistence: GenerationWatchSessionReader, bindings: Pick<GenerationSessionBindings, 'acquire'>,
  store: GenerationWatchStore, ledger: JubianLedger): Context['jubianManagedVideoReceipt'] {
  return async (worker, input) => {
    if (worker.session.header.origin === 'subagent' || worker.id === input.owner || worker.session.seq - 1 !== input.throughSeq) return
    const handle = await persistence.open(worker.id, 'read')
    try {
      if (handle.header.id !== worker.id || handle.header.origin === 'subagent') return
      const { events } = await handle.read()
      const brief = events.findLast(event => event.type === 'user/message' && assignment.safeParse(event.data.source).success)
      const human = events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
      if (events.at(-1)?.seq !== input.throughSeq || brief?.type !== 'user/message' || brief.seq < handle.inheritedEventCount
        || brief.data.id !== input.briefId
        || human?.type !== 'user/message' || human.seq <= brief.seq || human.seq !== input.humanSeq
        || human.data.id !== input.humanMessageId || 'principal' in human.data.source) return
      const source = assignment.parse(brief.data.source)
      if (source.sender !== input.owner || source.taskId !== input.taskId || source.revision !== input.revision) return
      const run = await store.load(input.runId)
      const pack = run?.packs[0]
      if (!run?.binding || run.sessionId !== worker.id || run.binding.workingDirectory !== input.cwd
        || run.groupOrigin || run.dispatchOnly || run.reviewRequired || run.packs.length !== 1 || !pack?.taskId) return
      const identity = { runId: run.id, sessionId: worker.id, key: pack.key, previewPath: pack.previewPath }
      if (!isDeepStrictEqual(recordedSubmissionBinding(events, human.seq + 1, identity), run.binding)
        || !isDeepStrictEqual(recordedSubmissionBinding(events, handle.inheritedEventCount, identity), run.binding)) return
      const lease = await bindings.acquire(worker, run.binding, AbortSignal.timeout(3000))
      if (!lease) return
      try {
        const project = await recoveryProject(input.cwd, lease.signal)
        const owner = await store.resolveVerifiedOwner(pack.key, pack.previewPath, project.directory, async (candidate) => {
          if (!isDeepStrictEqual(candidate, identity)) return false
          const record = await ledger.find(pack.key)
          if (record?.outcome !== 'accepted' || record.retained_video_reservation
            || await recordedVideoPreview(record, project, lease.signal) !== pack.previewPath) return false
          const [original] = await readVideoBatchPreviews([{ preview_path: pack.previewPath, idempotency_key: pack.key }], 1)
          return !!original && original.preview.scriptId === project.scriptId
            && original.preview.storyboardId === record.video_storyboard_id
            && (pack.storyboardId === undefined || pack.storyboardId === record.video_storyboard_id)
            && bodyHash(original.preview.payload) === record.request_sha256
        })
        if (!owner || !isDeepStrictEqual(run, await store.load(run.id))
          || !isDeepStrictEqual(project, await recoveryProject(input.cwd, lease.signal))) return
        lease.assertCurrent()
        if (worker.session.seq - 1 !== input.throughSeq) return
        return pack.outcome?.status ?? 'accepted'
      } finally { lease.release() }
    } finally { await handle.close() }
  }
}
