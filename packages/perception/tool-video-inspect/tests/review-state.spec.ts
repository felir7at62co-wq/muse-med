import { Context } from '@deepseek-ai/cordis'
import Sessions, { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { expect, it, onTestFinished } from 'vitest'
import { installReviewState, reviewsOf, saveReview, VideoReviewId, type VideoReview } from '../src/review-state.ts'

it.each([false, true])('restores explicit context decisions from a checkpoint and suffix (initial explicit=%s)', async (initialExplicit) => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Sessions)
  await ctx.plugin(SessionProjections)
  const readReviews = await installReviewState(ctx)
  const session = ctx.sessions.create(SessionId('review-context-recovery'))
  const review: VideoReview = { id: VideoReviewId('original-review'), episode: '1', path: '/project/source.mp4', source_version: 'v1',
    duration: 3, scanned_until: 3, scan_complete: true,
    ...initialExplicit ? { context_policy: 'explicit' as const } : {},
    frames: [{ id: 'F00001', time: 1, reasons: ['opening'], exposed: true,
      observation: { visible: '人物站在门口面对画面。', change: '人物保持原有位置。', uncertainty: '声音来源不能靠静帧核实。' } }] }
  saveReview(readReviews, session, review)
  const checkpoint = ctx.sessionProjections.checkpoint(session)
  if (!initialExplicit) expect(reviewsOf(readReviews, session)[review.path]).not.toHaveProperty('context_policy')
  const explicit: VideoReview = { ...review, id: VideoReviewId('explicit-review'), context_policy: 'explicit' }
  saveReview(readReviews, session, explicit)
  saveReview(readReviews, session, { ...explicit, frames: explicit.frames.map(frame => ({ ...frame,
    observation: { ...frame.observation!, context_request: { needed: false, reason: '邻帧不提供声学身份，需独立音频证据。' } } })) })
  const events = session.snapshotEvents()
  const fromCheckpoint = ctx.sessionProjections.restore(checkpoint, events.slice(1), SessionLogOffset(1),
    session.header, SessionLogOffset(0))
  const full = ctx.sessionProjections.restore({}, events, SessionLogOffset(0), session.header, SessionLogOffset(0))
  expect(fromCheckpoint.checkpoint).toEqual(full.checkpoint)
  const restored = Session.create(session.id, events, session.header)
  expect(reviewsOf(readReviews, restored)).toEqual(reviewsOf(readReviews, session))
  expect(reviewsOf(readReviews, restored)[review.path]).toMatchObject({ context_policy: 'explicit', frames: [{ observation: {
    uncertainty: '声音来源不能靠静帧核实。', context_request: { needed: false, reason: '邻帧不提供声学身份，需独立音频证据。' },
  } }] })
})
