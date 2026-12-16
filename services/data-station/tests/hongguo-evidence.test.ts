import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/server/app.ts';
import { DataRepository } from '../src/server/repository.ts';
import type { Work } from '../src/shared/types.ts';

const host = 'http://127.0.0.1:4317', board = '综合热播榜', at = '2026-12-14T04:00:00.000Z';
function work(id: string, title: string, tags: string[], description: string, heat: number | null, unit?: string): Work {
  return { id: `hongguo:${id}`, sourceId: id, platform: 'hongguo', kind: 'drama', title, author: null, description,
    coverUrl: null, sourceUrl: 'https://example.invalid/work', tags, category: '', episodeCount: null, wordCount: null,
    serialStatus: null, publishedAt: null, metrics: [{ key: 'heat', label: '热度', value: heat, ...(unit ? { unit } : {}) }],
    rank: Number(id), rankChange: null, board, origin: 'live', observedAt: at, sourceUpdatedAt: null };
}

describe('Hongguo catalog topic evidence', () => {
  let database: PGlite, repository: DataRepository;
  beforeAll(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    await repository.ingestBatch({ platform: 'hongguo', observedAt: at, coverage: 'synthetic', works: [
      work('1', '都市剧甲', ['都市'], '', 10), // Both tag and text hit: platform takes precedence.
      work('2', '都市剧乙', [], '', 20),
      work('3', '丙', ['无法识别的原标签'], '都市生活', 123, '次'),
      work('4', '无题材丁', ['无法识别的原标签'], '', 50),
      work('5', '系统剧戊', [], '', null),
    ] });
  });
  afterAll(async () => { await database.close(); });

  it('splits current topic evidence without double counting and exposes unknown coverage', async () => {
    const summary = await repository.hongguoCatalogThemes(8);
    const urban = summary.themes.find(topic => topic.id === 'urban')!;
    expect(summary).toMatchObject({ catalogCount: 5, untagged: 1, evidenceCoverage: { missingTagsWorks: 2, unclassifiedWorks: 1 } });
    expect(urban).toMatchObject({ catalogCount: 3, onBoardCount: 3, heatSampleCount: 3, heat: 153 });
    expect(urban.evidence.platform).toMatchObject({ catalogCount: 1, catalogHeatSampleCount: 1,
      onBoardCount: 1, heatSampleCount: 1, unsupportedHeatSamples: 0, heat: 10,
      series: [{ date: '2026-12-14', onBoardCount: 1, heatSampleCount: 1, unsupportedHeatSamples: 0, heat: 10 }] });
    expect(urban.evidence.textOnly).toMatchObject({ catalogCount: 2, catalogHeatSampleCount: 2,
      onBoardCount: 2, heatSampleCount: 1, unsupportedHeatSamples: 1, heat: 20,
      series: [{ date: '2026-12-14', onBoardCount: 2, heatSampleCount: 1, unsupportedHeatSamples: 1, heat: 20 }] });
    expect(urban.evidence.platform.catalogCount + urban.evidence.textOnly.catalogCount).toBe(urban.catalogCount);
    expect(urban.evidence.platform.catalogHeatSources[0]).toMatchObject({ board, sampleCount: 1 });
    expect(urban.evidence.textOnly.catalogHeatSources[0]).toMatchObject({ board, sampleCount: 2 });
  });

  it('returns source evidence for member pages and leaves unclassified works unknown', async () => {
    const app = createApp({ repository, identity: async request => request.headers.get('x-test-member')
      ? { id: 'member', name: 'member', role: 'member' } : null }).app;
    const path = '/api/catalog/hongguo/themes/urban/works';
    expect((await app.request(host + path)).status).toBe(401);
    const page = await (await app.request(host + path, { headers: { 'x-test-member': '1' } })).json();
    expect(page.total).toBe(3);
    expect(page.items.map((item: { topicEvidence: unknown }) => item.topicEvidence)).toEqual([
      { source: 'platform', evidence: '都市' }, { source: 'text', evidence: '都市剧乙 ' }, { source: 'text', evidence: '丙 都市生活' },
    ]);
    const unknown = await repository.hongguoCatalogThemeWorks('unclassified', 1, 10);
    expect(unknown?.items[0]).toMatchObject({ id: 'hongguo:4', topicEvidence: { source: 'unknown', evidence: null } });
  });

  it('uses current metadata for historical board samples without claiming historical tags', async () => {
    const next = { ...work('1', '都市剧甲', [], '', 11), board: '其他榜', observedAt: '2026-12-15T04:00:00.000Z' };
    await repository.ingestBatch({ platform: 'hongguo', observedAt: next.observedAt, coverage: 'synthetic', works: [next] });
    const summary = await repository.hongguoCatalogThemes(8);
    const urban = summary.themes.find(topic => topic.id === 'urban')!;
    expect(urban.evidence.platform).toMatchObject({ catalogCount: 0, onBoardCount: 0, heatSampleCount: 0, heat: null });
    expect(urban.evidence.textOnly).toMatchObject({ catalogCount: 3, onBoardCount: 3, heatSampleCount: 2, unsupportedHeatSamples: 1, heat: 30 });
    expect(summary.evidenceCoverage.missingTagsWorks).toBe(3);
  });
});
