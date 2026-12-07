import type { Page } from '@playwright/test';
import { PAGE_BOOTSTRAP_ELEMENT, type PageBootstrap, type Platform } from '../../src/shared/types';
import type { RankCategory, RankOptions } from '../../src/shared/rank';

const EMBEDDED = new RegExp(`<script type="application/json" id="${PAGE_BOOTSTRAP_ELEMENT}">.*?</script>`, 's');

/**
 * Serves the built page with the test's own first-screen data, or none, instead of what the preview server embedded.
 * Tests that mock the API decide the account and boards themselves, so the preview server's own account must not reach the page.
 * @param page Browser page.
 * @param options `embed` returns data to embed at each page load; `edit` changes the page HTML.
 */
export async function servePage(page: Page, options: { embed?: () => PageBootstrap; edit?: (html: string) => string } = {}): Promise<void> {
  await page.route(url => url.pathname === '/', async route => {
    const response = await route.fetch();
    let html = (await response.text()).replace(EMBEDDED, '');
    if (options.embed) html = html.replace('</body>', `<script type="application/json" id="${PAGE_BOOTSTRAP_ELEMENT}">${JSON.stringify(options.embed()).replace(/</g, '\\u003c')}</script></body>`);
    if (options.edit) html = options.edit(html);
    await route.fulfill({ status: response.status(), contentType: 'text/html; charset=utf-8', body: html });
  });
}

const PLATFORM_ORDER: { id: Platform; label: string }[] = [{ id: 'hongguo', label: '红果' }, { id: 'douyin', label: '抖音' }, { id: 'lvpaopao', label: '绿泡泡' }, { id: 'fanqie', label: '番茄' }, { id: 'qimao', label: '七猫' }];
const HOT_BOARD_CATEGORIES: Partial<Record<string, RankCategory>> = { 漫剧热播榜: 'manju', 'AI 热播榜': 'ai', 真人热播榜: 'real' };

/**
 * Filter options of a mocked station, as `/api/rank/options` answers: each catalog platform lists 全部收录 and then its
 * boards under their own names; Douyin lists its 全部收录 and 抖音日增榜.
 * @param boards Collected boards by platform.
 * @param options `defaults` is opened first (红果 · 全部收录 unless given); `opensBoards` makes each platform open on its first board.
 */
export function rankOptions(boards: Partial<Record<Platform, string[]>>, options: { defaults?: RankOptions['defaults']; opensBoards?: boolean } = {}): RankOptions {
  const firstBoard = (id: Platform) => options.opensBoards ? boards[id]?.[0] : undefined;
  const defaults = options.defaults ?? { platform: 'hongguo', list: firstBoard('hongguo') ?? 'all' };
  return {
    categories: [{ id: 'manju', label: '漫剧', hint: '3D 漫剧' }, { id: 'ai', label: 'AI 剧', hint: 'AI 真人短剧' }, { id: 'real', label: '真人剧', hint: null }],
    platforms: PLATFORM_ORDER.map(({ id, label }) => ({ id, label, categories: id === 'hongguo' || id === 'douyin',
      defaultList: defaults.platform === id ? defaults.list : firstBoard(id) ?? 'all',
      lists: id === 'douyin' ? [{ id: 'all', label: '全部收录', kind: 'douyin-collected', category: null }, { id: 'douyin-gain', label: '抖音日增榜', kind: 'douyin-gain', category: null }]
        : [{ id: 'all', label: '全部收录', kind: 'collected', category: null }, ...(boards[id] ?? []).map(board => ({ id: board, label: board, kind: 'board' as const,
          category: id === 'hongguo' ? HOT_BOARD_CATEGORIES[board] ?? null : null }))] })),
    defaults, maxRangeDays: 92,
  };
}
