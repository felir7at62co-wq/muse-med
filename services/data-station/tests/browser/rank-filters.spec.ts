import { expect, test, type Page } from '@playwright/test';
import { servePage } from './page-fixture';
import type { BoardDayList, BoardPeriodView, CatalogResponse, Work } from '../../src/shared/types';
import type { RankCategory, RankOptions } from '../../src/shared/rank';

const at = '2026-11-13T06:00:00.000Z';
const BOARDS = ['漫剧热播榜', 'AI 热播榜', '真人热播榜', '综合新剧榜', '综合收藏榜'];
const TAGS: Record<RankCategory, string> = { manju: '漫剧', ai: 'AI剧', real: '真人剧' };
/** The station's default options: 红果 · 全部收录 first, then the 大类 hot boards in 大类 order. */
const options: RankOptions = {
  categories: [{ id: 'manju', label: '漫剧', hint: '3D 漫剧' }, { id: 'ai', label: 'AI 剧', hint: 'AI 真人短剧' }, { id: 'real', label: '真人剧', hint: null }],
  platforms: [
    { id: 'hongguo', label: '红果', categories: true, defaultList: 'all', lists: [{ id: 'all', label: '全部收录', kind: 'collected', category: null },
      { id: '漫剧热播榜', label: '漫剧热播', kind: 'board', category: 'manju' }, { id: 'AI 热播榜', label: 'AI 热播', kind: 'board', category: 'ai' },
      { id: '真人热播榜', label: '真人热播', kind: 'board', category: 'real' }, { id: '综合新剧榜', label: '综合新剧', kind: 'board', category: null },
      { id: '综合收藏榜', label: '综合收藏', kind: 'board', category: null }] },
    { id: 'douyin', label: '抖音', categories: true, defaultList: 'all', lists: [{ id: 'all', label: '全部收录', kind: 'douyin-collected', category: null }, { id: 'douyin-gain', label: '抖音日增榜', kind: 'douyin-gain', category: null }] },
    { id: 'fanqie', label: '番茄', categories: false, defaultList: 'all', lists: [{ id: 'all', label: '全部收录', kind: 'collected', category: null }] },
  ],
  defaults: { platform: 'hongguo', list: 'all' }, maxRangeDays: 92,
};

function work(board: string, rank: number, format: string, title: string): Work {
  const sourceId = `90000000000000${BOARDS.indexOf(board)}${rank}`;
  return {
    id: `hongguo:${sourceId}`, sourceId, platform: 'hongguo', kind: 'drama', title, author: null, description: '大类筛选浏览器测试夹具。',
    coverUrl: null, sourceUrl: 'https://example.invalid/work', tags: [format, '都市'], category: format, episodeCount: null, wordCount: null,
    serialStatus: null, publishedAt: null, metrics: [{ key: 'heat', label: '热度', value: 1000 - rank }], rank, rankChange: null, board,
    origin: 'live', observedAt: at, sourceUpdatedAt: null, topics: [], firstCollectedAt: at,
  };
}

const works: Work[] = [
  work('真人热播榜', 1, '真人剧', '真人热播第一'), work('AI 热播榜', 1, 'AI剧', 'AI 热播第一'), work('漫剧热播榜', 1, '漫剧', '漫剧热播第一'),
  work('综合新剧榜', 1, 'AI剧', '新剧 AI'), work('综合新剧榜', 2, '真人剧', '新剧真人'), work('综合新剧榜', 3, '漫剧', '新剧漫剧'),
  work('综合新剧榜', 4, '真人剧', '新剧真人二'),
];

async function mockApi(page: Page) {
  const requests: URL[] = [];
  await servePage(page);
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    requests.push(url);
    const json = (value: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
    const category = url.searchParams.get('category') as RankCategory | null;
    const inCategory = (item: Work) => !category || item.tags.includes(TAGS[category]);
    if (url.pathname === '/api/session') return json({ id: 'browser-user', name: '本地预览', role: 'member', mode: 'local-preview' });
    if (url.pathname === '/api/rank/options') return json(options);
    if (url.pathname === '/api/facets') return json({ groups: [] });
    if (url.pathname === '/api/works') {
      const items = url.searchParams.get('platform') === 'hongguo' ? works.filter(inCategory) : [];
      return json({ items, total: items.length, page: 1, limit: 10, categories: [], boards: BOARDS } satisfies CatalogResponse);
    }
    if (url.pathname === '/api/boards/days') return json({ days: [{ date: '2026-11-13', observedAt: at }], truncated: false } satisfies BoardDayList);
    if (url.pathname === '/api/boards/period') {
      const board = url.searchParams.get('board')!;
      const from = url.searchParams.get('from') ?? '2026-11-13', to = url.searchParams.get('to') ?? '2026-11-13';
      const range = from !== to;
      // A day keeps official ranks; a range recounts positions after the 大类 filter, as the station does.
      return json({ platform: 'hongguo', board, origin: 'live', period: range ? 'range' : 'day', date: to, start: from, end: to, daysInPeriod: range ? 7 : 1,
        days: [{ date: '2026-11-13', observedAt: at }], previous: null, category,
        items: works.filter(item => item.board === board && inCategory(item)).map((item, index) => ({ position: range ? index + 1 : item.rank, daysOnBoard: 1,
          averageRank: item.rank, bestRank: item.rank, lastDate: '2026-11-13', work: item })),
      } satisfies BoardPeriodView);
    }
    if (url.pathname.startsWith('/api/covers/')) return route.fulfill({ status: 404, body: '' });
    throw new Error(`Unexpected API request: ${url.pathname}`);
  });
  return requests;
}

const categoryTab = (page: Page, name: string) => page.getByRole('group', { name: '大类筛选' }).getByRole('button', { name, exact: true });
const listChips = (page: Page) => page.getByRole('group', { name: '榜单筛选' }).getByRole('button');
const listChip = (page: Page, name: string) => page.getByRole('group', { name: '榜单筛选' }).getByRole('button', { name, exact: true });
const titles = (page: Page) => page.getByTestId('work-row').locator('.work-copy strong');

test('opens 红果 · 全部收录 and keeps only the chosen 大类’s hot board beside the boards that rank every 大类', async ({ page }) => {
  const requests = await mockApi(page);
  await page.goto('/');
  await expect(categoryTab(page, '全部')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: '平台筛选' }).getByRole('button')).toHaveText(['红果', '抖音', '番茄', '抖音搜索']);
  await expect(listChips(page)).toHaveText(['全部收录', '漫剧热播', 'AI 热播', '真人热播', '综合新剧', '综合收藏']);
  await expect(listChip(page, '全部收录')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: /红果 · 全部收录/ })).toBeVisible();
  await expect(titles(page)).toHaveCount(7);

  await categoryTab(page, '真人剧').click();
  await expect(listChips(page)).toHaveText(['全部收录', '真人热播', '综合新剧', '综合收藏']);
  await expect(titles(page)).toHaveText(['真人热播第一', '新剧真人', '新剧真人二']);
  expect(requests.some(url => url.pathname === '/api/works' && url.searchParams.get('category') === 'real')).toBe(true);

  await listChip(page, '真人热播').click();
  await expect(titles(page)).toHaveText(['真人热播第一']);
  await expect(page.getByTestId('format-note')).toHaveCount(0);

  await listChip(page, '综合新剧').click();
  await expect(titles(page)).toHaveText(['新剧真人', '新剧真人二']);
  await expect(page.getByTestId('work-row').locator('td').first()).toHaveText('02');
  await expect(page.getByTestId('format-note')).toHaveText('只显示真人剧，名次沿用综合新剧全部大类的官方名次');

  // A hot board of another 大类 gives way to the chosen 大类's own hot board.
  await listChip(page, '真人热播').click();
  await categoryTab(page, '漫剧').click();
  await expect(listChip(page, '漫剧热播')).toHaveAttribute('aria-pressed', 'true');
  await expect(titles(page)).toHaveText(['漫剧热播第一']);

  await listChip(page, '综合新剧').click();
  await page.getByRole('group', { name: '日期筛选' }).getByRole('button', { name: '近 7 天', exact: true }).click();
  await expect(page.getByTestId('format-note')).toHaveText('只显示漫剧，按每天的榜合算后重新排名');
  await expect(page.getByTestId('work-row').locator('td').first()).toHaveText('01');

  await categoryTab(page, '全部').click();
  await expect(titles(page)).toHaveCount(4);
  await expect(page.getByTestId('format-note')).toHaveCount(0);

  await page.getByRole('group', { name: '平台筛选' }).getByRole('button', { name: '番茄', exact: true }).click();
  await expect(categoryTab(page, '漫剧')).toBeDisabled();
  await expect(page.getByTestId('rank-bar')).toContainText('这个平台没有大类');
  await expect(listChips(page)).toHaveText(['全部收录']);
  expect(requests.some(url => url.pathname === '/api/works' && url.searchParams.get('platform') === 'fanqie' && url.searchParams.has('category'))).toBe(false);
});

test('filters 全部收录 by first-collected date and keeps the 大类 across reloads', async ({ page }) => {
  await page.clock.setFixedTime(new Date(at));
  const requests = await mockApi(page);
  await page.goto('/');
  const dates = page.getByRole('group', { name: '日期筛选' });
  await expect(dates.getByRole('button')).toHaveText(['不限', '近 7 天', '近 30 天', '本月', '自选']);
  await expect(page.getByTestId('rank-range')).toHaveText('不限收录日期');
  await dates.getByRole('button', { name: '近 30 天', exact: true }).click();
  await expect.poll(() => requests.some(url => url.pathname === '/api/works' && url.searchParams.get('from') === '2026-10-15' && url.searchParams.get('to') === '2026-11-13')).toBe(true);
  await expect(page.getByTestId('rank-range')).toHaveText('10-15 至 11-13');
  await categoryTab(page, 'AI 剧').click();
  await expect(titles(page)).toHaveText(['AI 热播第一', '新剧 AI']);
  await page.reload();
  await expect(categoryTab(page, 'AI 剧')).toHaveAttribute('aria-pressed', 'true');
  await expect(dates.getByRole('button', { name: '近 30 天', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(titles(page)).toHaveText(['AI 热播第一', '新剧 AI']);
  // A board has no 不限; its first choice is the latest collected day.
  await listChip(page, '综合新剧').click();
  await expect(dates.getByRole('button')).toHaveText(['最新一天', '近 7 天', '近 30 天', '本月', '自选']);
  await expect(dates.getByRole('button', { name: '近 30 天', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await dates.getByRole('button', { name: '最新一天', exact: true }).click();
  await listChip(page, '全部收录').click();
  await expect(dates.getByRole('button', { name: '不限', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: 'artifacts/rank-filters.png', fullPage: true });
});
