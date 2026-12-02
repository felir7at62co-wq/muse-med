/**
 * Cloud Muse's plugin logs in the journal: every `ctx.logger` message as one line on stdout,
 * which systemd keeps in the journal.
 *
 * Without an exporter, `ctx.logger` messages only reach the logger's in-memory buffer, so a server
 * runs without any record of what its plugins reported. This exporter is mounted on the cloud only:
 * the row in `config/desktop.cordis.patch.yml` is enabled by `MUSE_JOURNAL_LOG`, which the release
 * drop-in sets.
 *
 * Each line starts with a syslog priority (`<3>` error, `<4>` warn, `<6>` info, `<7>` debug), which
 * journald reads as the entry's priority, then the logger name and the formatted message. Newlines
 * are flattened so one message stays one entry, long lines are cut, and key-shaped text (provider
 * keys, bearer tokens, JWTs, private keys, `key=`/`token=`/`password=` values, credentials in URLs)
 * is masked before anything is written.
 */
import { Logger } from '@deepseek-ai/cordis'
import type { Context, Exporter, Message } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** Plugin name of the cloud journal exporter. */
export const name = 'muse-journal-log'

/** Lowest severity written: `error` writes only errors, `debug` writes everything. */
export type JournalLogLevel = 'error' | 'warn' | 'info' | 'debug'

/** Configuration of the journal exporter. */
export interface Config {
  /** Lowest severity written; defaults to `info`. */
  level?: JournalLogLevel
  /** Longest line written, in characters, after masking; defaults to 4000. */
  maxLength?: number
}

/** Schema of the journal exporter's configuration. */
export const Config: z<Config> = z.object({
  level: z.union(['error', 'warn', 'info', 'debug']).default('info'),
  maxLength: z.number().default(4000),
})

const RANK: Record<JournalLogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 }
const PRIORITY: Record<Message['type'], number> = { error: 3, warn: 4, info: 6, debug: 7 }

const MASKS: readonly [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key]'],
  [/\b(sk|ak|rk|pk)-[A-Za-z0-9_-]{16,}/g, '$1-…'],
  [/\b(AKIA|AKLT|ASIA)[A-Za-z0-9]{12,}/g, '$1…'],
  [/\b(gh[pousr]_|github_pat_|glpat-|xox[abpr]-)[A-Za-z0-9_-]{8,}/g, '$1…'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, 'eyJ…'],
  [/\b([Bb]earer|[Bb]asic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 …'],
  [/(\/\/[^/\s:@]+:)[^/\s@]+@/g, '$1…@'],
  [/((?:api[_-]?key|access[_-]?key|secret[_-]?key|app[_-]?secret|client[_-]?secret|secret|token|access[_-]?token|refresh[_-]?token|password|passwd|cookie|authorization|session[_-]?id|signature|sig)["']?\s*[:=]\s*["']?)[^\s"'&,;}]{4,}/gi, '$1…'],
]

/**
 * Mask key-shaped text in one log line.
 * @param text - formatted log text.
 * @returns the text with secrets replaced by a short marker.
 */
export function maskSecrets(text: string): string {
  let out = text
  for (const [pattern, replacement] of MASKS) out = out.replace(pattern, replacement)
  return out
}

/**
 * Render one logger message as one journal line.
 * @param exporter - exporter whose formatters and length cap apply.
 * @param message - structured log record.
 * @param maxLength - longest line written, after masking.
 * @returns the line, without its trailing newline.
 */
export function journalLine(exporter: Exporter, message: Message, maxLength: number): string {
  const text = maskSecrets(Logger.format(exporter, message)).replace(/\s*\r?\n\s*/g, ' ⏎ ')
  const line = `<${PRIORITY[message.type]}>[${message.type}] ${message.name}: ${text}`
  return line.length > maxLength ? `${line.slice(0, maxLength)}…` : line
}

/**
 * Register the journal exporter.
 * @param ctx - plugin context; the exporter is removed when the plugin is disposed.
 * @param config - lowest severity and line cap.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const level = config.level ?? 'info'
  const maxLength = config.maxLength ?? 4000
  const exporter: Exporter = {
    colors: false,
    // Each line is cut after masking; the formatter's own per-line cap only bounds the work.
    maxLength: maxLength * 4,
    levels: { default: RANK[level] },
    export(message) {
      process.stdout.write(`${journalLine(exporter, message, maxLength)}\n`)
    },
  }
  ctx.logger.exporter(exporter)
}
