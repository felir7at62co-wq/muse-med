/** Scoped tool that declares filesystem deliveries in their owning Session. */
import type {} from '@deepseek-ai/dsh-working-directory'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { FsError } from '@deepseek-ai/dsh-fs'
import { ToolArgsError, ToolContextUnavailableError, defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { PresentedFile } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Apply mounted workflow checks before a final file declaration succeeds.
     * @mode serial
     * @param files - Absolute final file paths after filesystem validation.
     * @param signal - Initiating delivery cancellation.
     */
    'deliverables/validate'(files: readonly string[], signal: AbortSignal): Promise<void>
    /**
     * Settle the description each file of one present call shows, after validation and before the call succeeds.
     * A listener calls `next()`, then returns those files in the same order with any description replaced; the
     * returned descriptions are what the tool result and the durable delivery record carry.
     * @mode waterfall
     * @param exec - The present call whose files these are.
     * @param files - The call's files in order, with paths already resolved for display.
     * @param next - Remaining listeners, ending in the files as the model described them.
     */
    'deliverables/describe'(exec: ToolExecution, files: readonly PresentedFile[],
      next: () => Promise<readonly PresentedFile[]>): Promise<readonly PresentedFile[]>
  }
}

/** Stable Loader identity. */
export const name = 'tool-present'

/** Per-call delivery limit. */
export interface Config {
  /** Maximum number of files in one call. */
  maxFiles: number
}

/** Validated delivery limit. */
export const Config: z<Config> = z.object({
  maxFiles: z.number().default(8),
})

/** Services used by the scoped delivery tool. */
export const inject = ['tools', 'fs', 'agents', 'workingDirectory']

/**
 * Register present with durable file references in its tool result.
 * @param ctx - agent-scoped services.
 * @param config - maximum files per call.
 */
export function apply(ctx: Context, config: Config): void {
  if (!Number.isSafeInteger(config.maxFiles) || config.maxFiles < 1) {
    throw new Error('present requires a positive integer maxFiles')
  }
  const pending = new WeakMap<ToolExecution, { session: Session; turn: number; files: PresentedFile[] }>()
  ctx.tools.register(defineTool({
    name: 'present',
    description: 'Declare existing files as final deliverables for the user. '
      + 'Hosts may show presented files only after your turn ends, so call it once the files are final. '
      + 'If the user needs to review files earlier, such as before a tool call that waits for their answer, link them in your message instead. '
      + 'Use it when the user needs a separate file, especially Office documents, spreadsheets, and slide decks; '
      + 'prefer your final response when that suffices. The user opens the current files; their contents are not copied.',
    parameters: {
      files: {
        type: 'array', required: true,
        // 4 is the recommended per-call count; `maxFiles` is the enforced ceiling above it.
        description: 'Usually the 1-2 most important deliverables; at most 4 per call.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: 'Path of an existing regular file. Relative paths use the Session working directory.' },
            description: { type: 'string', description: 'Brief description for the user.' },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          turn: { type: 'integer', required: true },
          files: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                description: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.files.map(file => `Presented ${file.path}`).join('\n') }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) throw new ToolContextUnavailableError('present requires an agent Session')
      const boundary = ctx.agents.turnBoundaryOf(exec.agent.session)
      if (boundary.openTurnStartSeq === null) throw new ToolContextUnavailableError('present requires an open turn')
      if (args.files.length === 0 || args.files.length > config.maxFiles) throw new ToolArgsError([`present accepts 1 to ${config.maxFiles} files`])
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const options = { cwd, signal: exec.signal }
      const files: PresentedFile[] = []
      const resolved: string[] = []
      for (const file of args.files) {
        if (file.path.trim().length === 0) throw new ToolArgsError(['present requires a non-empty file path'])
        const entry = await ctx.fs.lstat(file.path, { cwd }, exec.signal)
        if (entry !== undefined && entry.type !== 'file') throw new FsError(`Cannot present ${file.path}: not a regular file`, 'FS_NOT_REGULAR_FILE')
        const target = await ctx.fs.resolve(file.path, options)
        const info = await ctx.fs.stat(target, exec.signal)
        if (info === undefined) throw new FsError(`Cannot present ${file.path}: file not found. Check the path, create the file if needed, and retry.`, 'FS_NOT_FOUND')
        if (info.type !== 'file') throw new FsError(`Cannot present ${file.path}: not a regular file`, 'FS_NOT_REGULAR_FILE')
        resolved.push(target.displayPath)
        files.push({ ...file, path: ctx.fs.processPath(target) })
      }
      await ctx.serial('deliverables/validate', resolved, exec.signal)
      exec.signal.throwIfAborted()
      const described = await ctx.waterfall('deliverables/describe', exec, files, () => Promise.resolve(files))
      exec.signal.throwIfAborted()
      if (described.length !== files.length || described.some((file, index) => file.path !== files[index]?.path)) {
        throw new Error('deliverables/describe must return the presented files in order with their paths unchanged')
      }
      const shown = described.map(file => ({ ...file }))
      pending.set(exec, { session: exec.agent.session, turn: boundary.lastTurn, files: shown })
      return { turn: boundary.lastTurn, files: shown }
    },
  }))
  ctx.on('tools/result', (exec, result) => {
    const delivery = pending.get(exec)
    pending.delete(exec)
    if (delivery === undefined || result.isError) return
    const { session, turn, files } = delivery
    session.append('deliverables/presented', {
      turn, callId: exec.callId, files,
    })
  })
}
