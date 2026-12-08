/**
 * The Bot recycle bin: what a Bot deletes in its shell is moved, not removed, so a deletion made by mistake can
 * be put back. The plugin puts a directory with a replacement `rm` (and the `回收站` command) at the front of
 * `PATH` and gives each shell call of a Session the facts the replacement needs, as `DSH_TRASH_*` variables.
 *
 * Nothing is refused and nothing is asked: `rm` still succeeds. Files that regenerate are deleted as before and
 * only counted, deliverables stay 14 days and everything else 7 days, and the bin is capped. The replacement acts
 * only for a Session's shell call, so people and services running `rm` on the same machine are not affected.
 * The Windows PowerShell tool and Agents that run their own command line (Claude Code, Codex) are not covered.
 */
import { chmodSync, existsSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-shell-env'
import { DEFAULT_POLICY } from './bot-trash-rule.ts'

/** Plugin name. */
export const name = 'muse-bot-trash'
/** The shell-env registry carries the per-call variables. */
export const inject = ['shellEnv']

/** Deployment choices for the recycle bin. */
export interface Config {
  /** Absolute directory holding the recycle bin; omitted, each Session's working directory holds its own. */
  root?: string
  /** Days a deliverable stays. */
  deliverableDays?: number
  /** Days anything else that is kept stays. */
  otherDays?: number
  /** Megabytes the bin may hold; the oldest go first past it. */
  capMegabytes?: number
  /** A deletion this many megabytes or larger is made for real and logged. */
  tooBigMegabytes?: number
  /** Directory of the replacement commands; defaults to `bot-trash` in the Desktop Host package. */
  binDirectory?: string
}

const MIB = 1024 ** 2

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  root: z.string(),
  deliverableDays: z.natural().min(1).default(DEFAULT_POLICY.deliverableDays),
  otherDays: z.natural().min(1).default(DEFAULT_POLICY.otherDays),
  capMegabytes: z.natural().min(1).default(DEFAULT_POLICY.capBytes / MIB),
  tooBigMegabytes: z.natural().min(1).default(DEFAULT_POLICY.tooBigBytes / MIB),
  binDirectory: z.string(),
})

const COMMANDS = ['rm', 'trash', '回收站', 'muse-bot-trash']

/**
 * Mount the recycle bin.
 * @param ctx - plugin context; `shellEnv` is injected.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Omit<Required<Config>, 'root' | 'binDirectory'> & Pick<Config, 'root' | 'binDirectory'>): void {
  // The commands are POSIX shell scripts; the Windows shell tool is PowerShell.
  if (process.platform === 'win32') return
  if (config.root !== undefined && !isAbsolute(config.root)) {
    throw new Error(`muse-bot-trash: root must be an absolute path, got ${JSON.stringify(config.root)}`)
  }
  const bin = config.binDirectory ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'bot-trash')
  if (!existsSync(join(bin, 'rm'))) {
    ctx.logger.warn(`bot recycle bin: no replacement commands in ${bin}; deletions are made as before`)
    return
  }
  for (const command of COMMANDS) {
    try {
      chmodSync(join(bin, command), 0o755)
    } catch {
      // A read-only install keeps the mode it was packed with.
    }
  }
  // The directory is added once and stays: a call without the DSH_TRASH_* variables gets the real `rm` from it.
  const path = process.env['PATH'] ?? ''
  if (!path.split(delimiter).includes(bin)) process.env['PATH'] = path === '' ? bin : `${bin}${delimiter}${path}`
  // A preset is mounted once per revision and the Host lists this plugin in more than one preset, so several mounts
  // register it in one process; they share one contributor, which lives as long as any of them.
  ctx.effect(() => ctx.shellEnv.register({
    name: 'muse-bot-trash',
    shared: true,
    variables: {
      DSH_TRASH_ROOT: { description: 'Directory whose files this Session deletes into the recycle bin `.回收站`; `rm` moves them there, `回收站 ls` lists them.' },
      DSH_TRASH_DELIVERABLE_DAYS: { description: 'Days the recycle bin keeps a deleted deliverable.' },
      DSH_TRASH_OTHER_DAYS: { description: 'Days the recycle bin keeps any other deleted file.' },
      DSH_TRASH_CAP_BYTES: { description: 'Bytes the recycle bin may hold before the oldest are cleared.' },
      DSH_TRASH_TOO_BIG_BYTES: { description: 'A deletion of this many bytes or more is made for real and logged.' },
    },
    resolve: (execution) => {
      const root = config.root ?? execution.agent?.session.header.cwd
      if (root === undefined || !isAbsolute(root)) return {}
      return {
        DSH_TRASH_ROOT: root,
        DSH_TRASH_DELIVERABLE_DAYS: String(config.deliverableDays),
        DSH_TRASH_OTHER_DAYS: String(config.otherDays),
        DSH_TRASH_CAP_BYTES: String(config.capMegabytes * MIB),
        DSH_TRASH_TOO_BIG_BYTES: String(config.tooBigMegabytes * MIB),
      }
    },
  }), 'muse-bot-trash: shell environment')
}
