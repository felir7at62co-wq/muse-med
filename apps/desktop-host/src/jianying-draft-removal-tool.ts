/** Ask the human to retire one Jianying draft without deleting its files. */
import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-user-questions'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { removeConfirmedDraft, type JianyingDraftRemovalResult } from './jianying-draft-removal.ts'

const QUESTION_ID = 'jianying-draft-removal'
const PRESERVE = '保留草稿'
const REMOVE = '移除这一份草稿'
const CONFIRMATION_REPLIES = new Set(['可以', '同意删除', '确认删除'])
const CONFIRMATION_TIMEOUT_MS = 120_000

/**
 * Register the single-draft removal tool on the Windows draft plugin's scope.
 * @param ctx - Desktop tool, library registry, and human question services.
 */
export function registerDraftRemovalTool(ctx: Context): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'jianying_draft_remove',
    description: 'Ask the user to confirm removal of exactly one named Jianying draft. '
      + 'A confirmed draft is moved out of the editor library to a recoverable local directory. '
      + 'Use this only after the user asks to delete that draft. A refusal, missing answer, or timeout preserves it.',
    parameters: {
      draft_path: { type: 'string', required: true, description: 'Full path of the one existing draft directory the user asked to delete.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        status: { type: 'string', required: true, enum: ['preserved', 'removed', 'recovery_required'] },
        draft_path: { type: 'string', required: true },
        recovery_path: { type: 'string' },
        verified: { type: 'boolean', description: 'False when the moved draft needs human verification.' },
        message: { type: 'string', description: 'Recovery instructions when both paths must be retained for human review.' },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute({ draft_path }, { agent, signal }): Promise<JianyingDraftRemovalResult> {
      const questions = ctx.get('userQuestions')
      const policy = ctx.get('sandboxPolicy')
      if (agent === undefined || questions === undefined || policy === undefined) return { status: 'preserved', draft_path }

      const deadline = new AbortController()
      const timer = setTimeout(() => { deadline.abort() }, CONFIRMATION_TIMEOUT_MS)
      const boundedSignal = AbortSignal.any([signal, deadline.signal])
      try {
        return await removeConfirmedDraft(() => policy.getProtectedWriteRoots(), draft_path, async (target) => {
          const answer = await questions.ask({
            agent, signal: boundedSignal,
            questions: [{
              id: QUESTION_ID,
              question: '确认从剪映草稿库移除这一份草稿吗？',
              detail: `    草稿名称：${basename(target)}\n    完整路径：${target}\n\n确认后，这一份草稿会移到本机可恢复目录，文件保留。也可在此确认框回复「可以」。`,
              options: [{ label: PRESERVE }, { label: REMOVE }],
              intent: { kind: 'approval', approve: REMOVE, reject: PRESERVE },
            }],
          })
          const [selection] = answer.answers
          if (selection?.id !== QUESTION_ID || answer.answers.length !== 1) return false
          return selection.custom === undefined
            ? selection.selected.length === 1 && selection.selected[0] === REMOVE
            : selection.selected.length === 0 && CONFIRMATION_REPLIES.has(selection.custom.trim())
        }, boundedSignal)
      } finally {
        clearTimeout(timer)
      }
    },
  })), 'jianying-draft-removal:tool')
}
