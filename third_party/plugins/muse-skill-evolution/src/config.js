/** Validated limits and user-owned locations for independent Skill learning. */
import { isAbsolute } from 'node:path'
import Schema from '@deepseek-ai/schemastery'

/** Optional after-exam proposals: opened exam material in, one locked single-place Skill change out to the exam inbox. */
export const AfterExamConfig = Schema.object({
  enabled: Schema.boolean().default(false),
  root: Schema.string(),
  evidencePrefix: Schema.string().default('知识库/考后'),
  skillsFile: Schema.string(),
  dropBox: Schema.string(),
  receiptBox: Schema.string(),
  provider: Schema.string(),
  model: Schema.string(),
  reasoningEffort: Schema.string(),
  scanMs: Schema.number().step(1).min(1000).max(86_400_000).default(300_000),
  doneMarker: Schema.string().default('status: done'),
  inputMaxChars: Schema.number().step(1).min(4000).max(1_000_000).default(80_000),
  fileMaxBytes: Schema.number().step(1).min(1024).max(16_777_216).default(262_144),
  changeMaxChars: Schema.number().step(1).min(20).max(100_000).default(2000),
  whyMaxChars: Schema.number().step(1).min(20).max(10_000).default(300),
  expectMaxChars: Schema.number().step(1).min(10).max(10_000).default(120),
  by: Schema.string().default('muse-skill-evolution'),
})

/**
 * Product-overridable learning limits; timers only defer work until the source Bot is idle.
 * `queueOrder` picks which ready queued turn is reviewed first (`newest`, or `oldest` so that no turn waits behind a stream of newer ones);
 * `maxIdleWaitMs` lets a turn queued that long be reviewed without waiting for its Bot to be idle (0 waits for idleness without limit).
 */
export const Config = Schema.object({
  enabled: Schema.boolean().default(true),
  autoApplyOwned: Schema.boolean().default(true),
  autoSubmitFeedback: Schema.boolean().default(true),
  maxFeedbackPerDay: Schema.number().step(1).min(0).max(1000).default(4),
  home: Schema.string(),
  skillsRoot: Schema.string(),
  idleMs: Schema.number().step(1).min(0).max(86_400_000).default(600_000),
  idleScope: Schema.union(['source', 'host']).default('source'),
  queueOrder: Schema.union(['newest', 'oldest']).default('newest'),
  maxIdleWaitMs: Schema.number().step(1).min(0).max(86_400_000).default(0),
  maxQueueAgeDays: Schema.number().step(1).min(1).max(3650).default(7),
  provider: Schema.string(),
  model: Schema.string(),
  reasoningEffort: Schema.string(),
  minToolCalls: Schema.number().step(1).min(1).max(1000).default(3),
  inputMaxChars: Schema.number().step(1).min(4000).max(1_000_000).default(24_000),
  outputMaxTokens: Schema.number().step(1).min(256).max(64_000).default(4096),
  requestTimeoutMs: Schema.number().step(1).min(100).max(1_800_000).default(120_000),
  maxSkills: Schema.number().step(1).min(1).max(1000).default(20),
  maxRuns: Schema.number().step(1).min(1).max(100_000).default(1000),
  maxProposals: Schema.number().step(1).min(1).max(100_000).default(200),
  maxVersions: Schema.number().step(1).min(1).max(100_000).default(1000),
  descriptionMaxChars: Schema.number().step(1).min(20).max(2000).default(300),
  catalogDescriptionMaxChars: Schema.number().step(1).min(0).max(2000).default(160),
  contentMaxChars: Schema.number().step(1).min(100).max(100_000).default(8000),
  toolOutputMaxChars: Schema.number().step(1).min(1000).max(1_000_000).default(24_000),
  toolResultMaxChars: Schema.number().step(1).min(0).max(100_000).default(400),
  afterExam: AfterExamConfig.default({}),
})

/** Settings that earlier releases accepted and that now fail activation with an explanation. */
export const REMOVED_SETTINGS = {
  maxReviewsPerDay: 'maxReviewsPerDay was removed: reviews per UTC day are counted in status and never limited. Set enabled:false to stop reviews.',
}

/**
 * Reject removed settings and incomplete after-exam locations before any state is touched.
 * @param {object} input - Raw configuration as supplied by cordis.yml.
 * @param {object} config - Schema-validated configuration.
 */
export function assertUsableConfig(input, config) {
  for (const [key, message] of Object.entries(REMOVED_SETTINGS)) if (input !== null && typeof input === 'object' && Object.hasOwn(input, key)) throw new Error(message)
  if ((config.provider === undefined) !== (config.model === undefined)) throw new Error('provider and model must be set together')
  if (config.reasoningEffort !== undefined && config.provider === undefined) throw new Error('reasoningEffort requires provider and model')
  if (!config.afterExam.enabled) return
  for (const key of ['root', 'skillsFile', 'dropBox']) {
    const value = config.afterExam[key]
    if (typeof value !== 'string' || !isAbsolute(value)) throw new Error(`afterExam.${key} must be an absolute path when afterExam.enabled is true`)
  }
  if (config.afterExam.receiptBox !== undefined && !isAbsolute(config.afterExam.receiptBox)) throw new Error('afterExam.receiptBox must be an absolute path')
  if ((config.afterExam.provider === undefined) !== (config.afterExam.model === undefined)) throw new Error('afterExam.provider and afterExam.model must be set together')
  if (config.afterExam.reasoningEffort !== undefined && config.afterExam.provider === undefined) throw new Error('afterExam.reasoningEffort requires afterExam.provider and afterExam.model')
  if (doneMarker(config.afterExam.doneMarker) === undefined) throw new Error('afterExam.doneMarker must be a frontmatter "key: value" pair')
  if (isAbsolute(config.afterExam.evidencePrefix) || config.afterExam.evidencePrefix.split('/').some(part => part === '' || part === '.' || part === '..')) throw new Error('afterExam.evidencePrefix must be a relative path')
}

/**
 * Split the configured completion marker into its frontmatter field and value.
 * @param {string} marker - Marker such as `status: done`.
 * @returns {{ field: string, value: string } | undefined} Field and value, or undefined for a malformed marker.
 */
export function doneMarker(marker) {
  const match = /^([A-Za-z_][\w-]*):\s*(\S(?:.*\S)?)$/u.exec(marker.trim())
  return match === null ? undefined : { field: match[1], value: match[2] }
}
