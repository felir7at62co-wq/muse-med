import { z } from 'zod'

/** Worker stage identity and the exact revisions of all declared prerequisites. */
export const stepSchema = z.strictObject({
  episode: z.number().int().positive(),
  stage: z.enum(['prepare', 'voice', 'cloud', 'edit', 'music', 'subtitles', 'check', 'candidate']),
  unit: z.string().trim().min(1).max(80),
  after: z.array(z.strictObject({ id: z.string().min(1).max(128), revision: z.number().int().positive() })).max(64),
})
/** Coordinator-owned timing and file evidence stored with a dispatched stage. */
export const scheduledSchema = stepSchema.extend({
  queued: z.number().nonnegative(),
  started: z.number().nonnegative().optional(),
  ended: z.number().nonnegative().optional(),
  modelStepMs: z.number().nonnegative().optional(),
  toolMs: z.number().nonnegative().optional(),
  calls: z.number().int().nonnegative().optional(),
  cloudWaitMs: z.number().nonnegative().optional(),
  watchPending: z.boolean().optional(),
  evidence: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
})
/** Production stage supplied by Main for an explicitly unattended request. */
export type ProductionStep = z.infer<typeof stepSchema>
/** Persisted stage including the coordinator's observations. */
export type ScheduledStep = z.infer<typeof scheduledSchema>
