/** Publish a Console page reference in the transcript without reading private data into the model context. */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { MUSE_CONSOLE_BOARDS } from './console-cards.ts'

/**
 * Make Console card requests available in the Muse profile.
 * @param ctx - Host context that owns the tool registration.
 */
export function mountMuseConsoleCardTool(ctx: Context): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'muse_console_card',
    description: 'Show a live Muse Console (Muse 管理台) card when the user asks about its tasks, candidates, script library, projects, usage, quota, generation records or feedback. Use tasks when the user asks to open the Console without naming a page. For a task, select its known task number or a short title fragment. Let the user review and save changes in the card. Do not claim to have seen private records or changed them.',
    parameters: {
      board: { type: 'string', required: true, enum: [...MUSE_CONSOLE_BOARDS] },
      taskId: { type: 'integer', description: 'Exact task number, only for the task table.' },
      query: { type: 'string', description: 'Name or title fragment for tasks, candidates, scripts or projects, up to 120 characters.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        kind: { type: 'string', enum: ['muse-console-card'], required: true },
        board: { type: 'string', enum: [...MUSE_CONSOLE_BOARDS], required: true },
        taskId: { type: 'integer' }, query: { type: 'string' },
      } },
      render: () => [{ type: 'text', text: 'Opened the Muse Console card in the conversation. Current data is shown in the card.' }],
      presentationMeta: (_args, value) => value,
    },
    presentCall: () => ({ card: 'generic', title: 'Muse Console', kind: 'read' }),
    execute({ board, taskId, query }) {
      if (taskId !== undefined && (board !== 'tasks' || !Number.isSafeInteger(taskId) || taskId < 1)) {
        throw new ToolArgsError(['Use a positive task number with the tasks board.'])
      }
      const title = query?.trim()
      if (title !== undefined && title.length > 120) throw new ToolArgsError(['Use a title fragment of at most 120 characters.'])
      return Promise.resolve({ kind: 'muse-console-card' as const, board,
        ...(taskId === undefined ? {} : { taskId }), ...(title ? { query: title } : {}) })
    },
  })), 'muse-account: Console card tool')
}
