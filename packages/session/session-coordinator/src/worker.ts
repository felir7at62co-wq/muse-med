/** Ordinary workers can report only assignments actually consumed by their own Session. */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import type {} from './index.ts'
import type { SourceReviewNextStep, SourceReviewProgress } from './source-review-next-step.ts'
import type { CoordinationTaskId } from './types.ts'

/** Preset contribution identity. */
export const name = 'muse-coordination-worker'
/** Report registration waits for the optional coordination service. */
export const inject = ['tools']

const nativeReview = z.object({ path: z.string().min(1), review_id: z.string().min(1), next: z.enum(['scan', 'next']) })
const reviewContract = z.object({ properties: z.object({ method: z.object({ enum: z.array(z.string()) }),
  file_path: z.object({ type: z.literal('string') }), review_id: z.object({ type: z.literal('string') }),
  observations: z.object({ type: z.literal('array') }) }) })

/**
 * Add the report tool without removing or replacing ordinary execution capabilities.
 * @param ctx - Ordinary worker preset scope.
 */
export async function apply(ctx: Context): Promise<void> {
  const fiber = ctx.inject(['sessionCoordinator'], (scope) => {
    // Optional recovery uses the same tool policy. An approval requirement leaves the report blocked.
    const pipeline = new ToolExecutionPipeline(scope.isolate('approval'))
    scope.tools.register(defineTool({
      name: 'coordinator_report', description: 'Report only the exact current Main Session assignment and revision whose coordination brief this worker consumed. Never guess a newer revision. If human input changed, Main must reconcile it first. Use present for final files. Completion is published only after the turn and owned background jobs settle; it is not human acceptance. For needs-input, summary is the one question for the user and Main relays it; ask in this Session only when a tool requires the answer here. Keep summary short; put long content in presented files.',
      parameters: {
        task_id: { type: 'string', required: true }, revision: { type: 'integer', required: true },
        outcome: { type: 'string', required: true, enum: ['completed', 'blocked', 'needs-input', 'failed'] },
        summary: { type: 'string', required: true },
      },
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        if (exec.agent === undefined) throw new Error('Report requires the execution Session')
        let step: SourceReviewNextStep | undefined
        const task = await scope.sessionCoordinator.report(
          exec.agent, brandString<CoordinationTaskId>(args.task_id), args.revision, args.outcome, args.summary, exec.callId,
          (candidate) => { step = candidate },
        )
        if (step === undefined || !scope.sessionCoordinator.isUnattendedProduction(exec.agent)) return JSON.stringify(task)
        exec.signal.throwIfAborted()
        const tool = ['video_source_review', 'video_inspect'].find((name) => {
          const definition = scope.tools.executable(name, exec.agent, exec.toolSet)
          const contract = reviewContract.safeParse(definition?.parameters).data
          return definition?.output.preserveBodyMeta === true && contract !== undefined
            && ['scan', 'next', 'observe', 'status'].every(method => contract.properties.method.enum.includes(method))
        })
        let review: z.infer<typeof nativeReview> | undefined
        if (tool !== undefined) {
          const call = await pipeline.prepare({ agent: exec.agent, signal: exec.signal,
            ...exec.toolSet === undefined ? {} : { toolSet: exec.toolSet },
            name: tool, callId: ToolCallId(`${exec.callId}/source-review`), rootCallId: exec.rootCallId, parent: exec.token,
            arguments: { method: 'scan', file_path: step.video, episode: step.episode } })
          const result = await pipeline.complete(call.exec, call.kind === 'dispatch' ? await pipeline.dispatch(call.exec) : call)
          exec.signal.throwIfAborted()
          if (!result.isError && typeof result.value === 'string') {
            try {
              const readback = nativeReview.safeParse(JSON.parse(result.value)).data
              if (readback?.path === step.video) review = readback
            } catch (error) { if (!(error instanceof SyntaxError)) throw error }
          }
        }
        const progress: SourceReviewProgress = { episode: step.episode, package: step.package, file_path: step.video,
          status: review === undefined ? 'unavailable' : 'scan_saved', pending_packages: [...step.pendingPackages] }
        const saved = await scope.sessionCoordinator.recordLocalSourceReview(exec.agent, task, progress)
        if (saved === undefined) return JSON.stringify(task)
        return JSON.stringify({ ...saved, local_source_review: { ...progress,
          ...(review === undefined ? {} : { review_id: review.review_id, tool, next_method: review.next,
            next: `如尚未加载 ${tool}，先用 tool_search。使用当前 review_id 和 next_method 继续，在同一任务查看并逐帧记录画面证据。` }) } })
      },
    }))
  })
  await fiber.await()
}
