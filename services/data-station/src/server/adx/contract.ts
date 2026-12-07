/** Validation of ADX ranking observations from the isolated collector. */
import { z } from 'zod';

export const ADX_BOARD_URL = 'https://adxray-app.dataeye.com/rank/playlet-popularity';
const date = z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value => {
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(value);
});
const time = z.string().datetime({ offset: true });
const entry = z.object({
  rank: z.number().int().positive(), sourceId: z.string().regex(/^\d{1,40}$/),
  title: z.string().min(1).max(500).refine(value => value.trim().length > 0),
  sourceMetrics: z.object({ consumeNum: z.string().max(100).nullable(), totalConsumeNum: z.string().max(100).nullable() }).strict(),
  materialCount: z.number().int().nonnegative().nullable(), tags: z.array(z.string().max(200)).max(100).nullable(),
}).strict();

/** One complete ADX daily ranking, retaining the source's metric text. */
export const adxSnapshotSchema = z.object({
  schema: z.literal(1), source: z.literal('ADX'), board: z.literal('短剧热力榜'), sourceUrl: z.literal(ADX_BOARD_URL),
  boardDate: date, observedAt: time,
  coverage: z.object({ total: z.number().int().min(1).max(1000), pagesRead: z.number().int().min(1).max(20), partial: z.literal(false) }).strict(),
  entries: z.array(entry).min(1).max(1000),
}).strict().superRefine((snapshot, context) => {
  const ranks = new Set(snapshot.entries.map(item => item.rank));
  if (snapshot.entries.length !== snapshot.coverage.total || ranks.size !== snapshot.coverage.total
      || snapshot.entries.some(item => item.rank > snapshot.coverage.total)) {
    context.addIssue({ code: 'custom', path: ['entries'], message: 'ranking coverage is incomplete' });
  }
});

const runCommon = { schema: z.literal(1), runId: z.string().uuid(), finishedAt: time };
/** A finished read. Failed runs carry only a fixed reason and never replace a complete snapshot. */
export const adxRunSchema = z.discriminatedUnion('status', [
  z.object({ ...runCommon, status: z.literal('complete'), reason: z.null(), snapshot: adxSnapshotSchema }).strict(),
  z.object({ ...runCommon, status: z.literal('failed'), reason: z.enum(['login-expired', 'access-denied', 'risk-control', 'rate-limited', 'network', 'vpn-down', 'vpn-auth', 'site-changed', 'incomplete', 'unknown']), snapshot: z.null() }).strict(),
]).superRefine((run, context) => {
  if (run.status === 'complete' && Date.parse(run.snapshot.observedAt) > Date.parse(run.finishedAt)) {
    context.addIssue({ code: 'custom', path: ['finishedAt'], message: 'finished before observation' });
  }
});
export type AdxRun = z.infer<typeof adxRunSchema>;
export type AdxSnapshot = z.infer<typeof adxSnapshotSchema>;
