import { describe, expect, it } from 'vitest';
import { selectionMarks, type MarkInput } from '../src/server/hits/marks.ts';
import { resolveHitRules } from '../src/server/hits/rules.ts';

const DAY = 86_400_000;
const now = Date.parse('2026-12-01T00:00:00.000Z');
const rules = resolveHitRules().selection;
const input = (patch: Partial<MarkInput> = {}): MarkInput => ({ board: '真人热播榜', tags: ['都市'], category: '', description: '', firstSeenAt: new Date(now - 3 * DAY).toISOString(),
  collection: 1_000_000, douyin: { gain: 1_200_000, rising: true }, fanqieIp: false, now, ...patch });

describe('selection marks', () => {
  it('marks a new, modern drama whose Douyin topic grows over the line, and scores it above a drama without them', () => {
    const marks = selectionMarks(input(), rules);
    expect(marks).toEqual({ line: 'A', genre: '真人', isNew: true, firstSeenAt: new Date(now - 3 * DAY).toISOString(), douyinGain: 1_200_000,
      douyinOverLine: true, douyinRising: true, collectionAdjusted: 1_000_000, modern: true, score: 40 + 20 + 15 + 10 + 8 });
    const plain = selectionMarks(input({ firstSeenAt: new Date(now - 15 * DAY).toISOString(), douyin: null, tags: [] }), rules);
    expect(plain).toMatchObject({ isNew: false, douyinGain: null, douyinOverLine: false, douyinRising: false, modern: null });
    expect(plain.score).toBeLessThan(marks.score);
    // Exactly at the line counts as over it; just below does not.
    expect(selectionMarks(input({ douyin: { gain: 1_000_000, rising: false } }), rules)).toMatchObject({ douyinOverLine: true, douyinRising: false });
    expect(selectionMarks(input({ douyin: { gain: 999_999, rising: false } }), rules).douyinOverLine).toBe(false);
  });

  it('ranks each genre apart, discounts a 漫剧 collection, sends a Fanqie adaptation to the B line, and lets historical words win', () => {
    expect(selectionMarks(input({ board: '漫剧热播榜' }), rules)).toMatchObject({ genre: '漫剧', collectionAdjusted: 500_000 });
    expect(selectionMarks(input({ board: 'AI 热播榜' }), rules).genre).toBe('AI');
    expect(selectionMarks(input({ fanqieIp: true }), rules).line).toBe('B');
    expect(selectionMarks(input({ tags: ['都市', '古装'] }), rules).modern).toBe(false);
    expect(selectionMarks(input({ tags: ['年代'] }), rules).modern).toBe(true);
    expect(selectionMarks(input({ collection: null }), rules).collectionAdjusted).toBeNull();
    expect(selectionMarks(input({ firstSeenAt: null }), rules).isNew).toBe(false);
  });

  it('takes thresholds, word tables and weights from the rules file, replacing word tables whole', () => {
    const custom = resolveHitRules({ selection: { douyinGainLine: 2_000_000, newWithinDays: 2, modernWords: ['乡村'], weights: { isNew: 0 } } }).selection;
    expect(custom.modernWords).toEqual(['乡村']);
    expect(custom.ancientWords).toEqual(rules.ancientWords);
    const marks = selectionMarks(input(), custom);
    expect(marks).toMatchObject({ douyinOverLine: false, isNew: false, modern: null });
    expect(() => resolveHitRules({ selection: { comicCollectionFactor: 2 } })).toThrow();
    expect(() => resolveHitRules({ selection: { surprise: 1 } })).toThrow();
  });
});
