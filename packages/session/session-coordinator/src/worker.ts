/** Ordinary workers can report only assignments actually consumed by their own Session. */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from './index.ts'
import type { CoordinationTaskId } from './types.ts'

/** Preset contribution identity. */
export const name = 'muse-coordination-worker'
/** Report registration waits for the optional coordination service. */
export const inject = ['tools']

/**
 * Add the report tool without removing or replacing ordinary execution capabilities.
 * @param ctx - Ordinary worker preset scope.
 */
export async function apply(ctx: Context): Promise<void> {
  const fiber = ctx.inject(['sessionCoordinator'], (scope) => {
    scope.tools.register(defineTool({
      name: 'coordinator_report', description: 'Report only the exact current Main Session assignment and revision whose coordination brief this worker consumed. Never guess a newer revision. If human input changed, Main must reconcile it first. Use present for final files. Completion is published only after the turn and owned background jobs settle; it is not human acceptance. For needs-input, summary is the one question for the user and Main relays it; ask in this Session only when a tool requires the answer here. Keep summary short; put long content in presented files.',
      parameters: {
        task_id: { type: 'string', required: true }, revision: { type: 'integer', required: true },
        outcome: { type: 'string', required: true, enum: ['completed', 'blocked', 'needs-input', 'failed'] },
        summary: { type: 'string', required: true },
        candidate_video: { type: 'string', description: '仅人工终审任务：本集工作成片路径，与 candidate_draft 一起提交。' },
        candidate_draft: { type: 'string', description: '同版草稿 draft_content.json 路径，未验收时不调用 present。' },
      },
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        if (exec.agent === undefined) throw new Error('Report requires the execution Session')
        return JSON.stringify(await scope.sessionCoordinator.report(
          exec.agent, brandString<CoordinationTaskId>(args.task_id), args.revision, args.outcome, args.summary, exec.callId,
          args.candidate_video === undefined && args.candidate_draft === undefined ? undefined
            : { video: args.candidate_video ?? '', draft: args.candidate_draft ?? '' },
        ))
      },
    }))
  })
  await fiber.await()
}
