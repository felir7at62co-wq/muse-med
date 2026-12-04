/** First-screen data embedded in the served page, so a signed-in visit shows the filter bar and its default list without further requests. */
import type { BoardDirectory, BoardPeriodView, DataOrigin, PageBootstrap, Platform, SessionInfo } from '../shared/types.ts';
import { PAGE_BOOTSTRAP_ELEMENT } from '../shared/types.ts';
import { COLLECTED_PAGE_SIZE, type RankOptions } from '../shared/rank.ts';
import type { DataRepository } from './repository.ts';
import type { ScriptLibrary } from './script-library.ts';
import { rankOptions, type RankSettings } from './rank-settings.ts';

/** Board opened first per platform when it has been collected; otherwise the first board name. */
const PREFERRED_BOARDS: Record<Platform, string> = {
  hongguo: '综合热播榜', lvpaopao: '绿泡泡 · 口碑榜', douyin: '公开短剧作品监测（视频粒度，非榜单）',
  qimao: '男生榜 · 大热榜 · 日榜', fanqie: '男频 · 阅读榜 · 都市脑洞',
};

/**
 * Lists a platform's collected board names and the board opened first.
 * @param repository Data store.
 * @param platform Platform whose boards are listed.
 * @param origin Data origin.
 * @returns Board names and the preferred board when collected, else the first name, else null.
 */
export async function boardDirectory(repository: DataRepository, platform: Platform, origin: DataOrigin): Promise<BoardDirectory> {
  const { boards } = await repository.listWorks({ platform, origin, page: 1, limit: 1 });
  return { boards, defaultBoard: boards.includes(PREFERRED_BOARDS[platform]) ? PREFERRED_BOARDS[platform] : boards[0] ?? null };
}

/**
 * Adds each listed work's current script metadata to a board period without modifying the shared view.
 * @param view Computed board period.
 * @param scripts Script library, when configured.
 * @returns A copy whose works carry `script`, null when none exists.
 */
export async function withScripts(view: BoardPeriodView, scripts: ScriptLibrary | undefined): Promise<BoardPeriodView> {
  const metadata = await scripts?.metadataForWorks(view.items.map(item => item.work.id));
  return { ...view, items: view.items.map(item => ({ ...item, work: { ...item.work, script: metadata?.[item.work.id] ?? null } })) };
}

/**
 * Builds the 数据榜 filter options from the settings and each listed catalog platform's collected boards.
 * @param repository Data store.
 * @param settings Validated 数据榜 settings.
 */
export async function readRankOptions(repository: DataRepository, settings: RankSettings): Promise<RankOptions> {
  const listed = settings.platforms.map(platform => platform.id).filter(platform => platform !== 'douyin');
  const boards = Object.fromEntries(await Promise.all(listed.map(async platform => [platform, (await boardDirectory(repository, platform, 'live')).boards] as const)));
  return rankOptions(settings, boards);
}

/**
 * Builds the first-screen data for a confirmed account: the filter options and the default list, read as the page's
 * first request would read it (a 全部收录's first page by heat, or a board's latest live day with its collected days).
 * @param repository Data store.
 * @param scripts Script library, when configured.
 * @param session Confirmed account and server mode.
 * @param settings Validated 数据榜 settings.
 * @returns The embedded data; list fields are null when the default list has nothing collected or is a Douyin list.
 */
export async function buildPageBootstrap(repository: DataRepository, scripts: ScriptLibrary | undefined, session: SessionInfo, settings: RankSettings): Promise<PageBootstrap> {
  const rank = await readRankOptions(repository, settings);
  const platform = rank.defaults.platform;
  const list = rank.platforms.find(item => item.id === platform)?.lists.find(item => item.id === rank.defaults.list);
  const empty = { session, rank, platform, catalog: null, period: null, days: null };
  if (list?.kind === 'collected') {
    const result = await repository.listWorks({ platform, origin: 'live', sort: 'heat', page: 1, limit: COLLECTED_PAGE_SIZE });
    const metadata = await scripts?.metadataForWorks(result.items.map(work => work.id));
    return { ...empty, catalog: { ...result, items: result.items.map(work => ({ ...work, script: metadata?.[work.id] ?? null })) } };
  }
  if (list?.kind !== 'board') return empty;
  const scope = { platform, board: list.id, origin: 'live' as const };
  const [view, days] = await Promise.all([repository.boardPeriod(scope), repository.boardDays(scope)]);
  return view ? { ...empty, period: await withScripts(view, scripts), days } : empty;
}

/**
 * Inserts first-screen data as a non-executable JSON element before the closing body tag.
 * `<` is escaped so no value can close the element; the page's script-src policy is unaffected.
 * @param html Served page.
 * @param bootstrap Data for the confirmed account.
 * @returns The page with the element.
 */
export function withPageBootstrap(html: string, bootstrap: PageBootstrap): string {
  const element = `<script type="application/json" id="${PAGE_BOOTSTRAP_ELEMENT}">${JSON.stringify(bootstrap).replace(/</g, '\\u003c')}</script>`;
  const end = html.lastIndexOf('</body>');
  return end < 0 ? html + element : html.slice(0, end) + element + html.slice(end);
}
