/**
 * Settings of the unified 数据榜 filter: 大类 labels, platform order, each platform's lists and their labels, the default
 * selection and the longest date range. Every value has a default here and can be replaced by a private JSON file named in
 * `MUSE_DATA_RANK_FILE`; the file is validated at startup and an invalid one stops the station.
 */
import { z } from 'zod';
import { LVPAOPAO_BOARD_PREFIX } from '../shared/lvpaopao.ts';
import { CATEGORY_PLATFORMS, COLLECTED_LIST, DOUYIN_GAIN_LIST, RANK_CATEGORIES, type RankCategory, type RankList, type RankOptions } from '../shared/rank.ts';
import type { Platform, Work } from '../shared/types.ts';
import { platformSchema } from '../shared/work-schema.ts';
import { MAX_LISTED_DAYS } from '../shared/board-period.ts';
import { readSettingsFile } from './json-file.ts';

/** In a platform's `lists`, stands for every other collected board of that platform, in collected order. */
export const OTHER_BOARDS = '*';

const listName = z.string().trim().min(1).max(200);
const settingsSchema = z.object({
  /** Longest inclusive `from`–`to` range of a board, in days. */
  maxRangeDays: z.number().int().min(1).max(MAX_LISTED_DAYS),
  defaults: z.object({ platform: platformSchema, list: listName }).strict(),
  categories: z.array(z.object({ id: z.enum(RANK_CATEGORIES), label: z.string().trim().min(1).max(20), hint: z.string().trim().min(1).max(40).nullable() }).strict())
    .length(RANK_CATEGORIES.length).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Each 大类 appears once'),
  /** Display names by list id; a board without one shows its name without a storage prefix. */
  labels: z.record(listName, z.string().trim().min(1).max(40)),
  platforms: z.array(z.object({
    id: platformSchema,
    label: z.string().trim().min(1).max(20),
    /** List ids in order: `all`, `douyin-gain` (Douyin only), board names, and `*` for the other collected boards. */
    lists: z.array(listName).min(1).max(60).refine(items => new Set(items).size === items.length, 'Each list appears once'),
    defaultList: listName,
  }).strict()).min(1).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Each platform appears once'),
}).strict().superRefine((settings, context) => {
  for (const [index, platform] of settings.platforms.entries()) {
    const path = ['platforms', index, 'lists'];
    if (!platform.lists.includes(platform.defaultList) || platform.defaultList === OTHER_BOARDS) context.addIssue({ code: 'custom', path: ['platforms', index, 'defaultList'], message: 'The default list must be one of the platform lists' });
    // Douyin rows come from topic readings and member searches only; its stored video boards stay out of the 数据榜.
    if (platform.id === 'douyin' && platform.lists.some(list => list !== COLLECTED_LIST && list !== DOUYIN_GAIN_LIST)) context.addIssue({ code: 'custom', path, message: 'Douyin offers only all and douyin-gain' });
    if (platform.id !== 'douyin' && platform.lists.includes(DOUYIN_GAIN_LIST)) context.addIssue({ code: 'custom', path, message: 'douyin-gain belongs to Douyin' });
  }
  const platform = settings.platforms.find(item => item.id === settings.defaults.platform);
  if (!platform || !platform.lists.includes(settings.defaults.list) || settings.defaults.list === OTHER_BOARDS) context.addIssue({ code: 'custom', path: ['defaults'], message: 'The default must name a listed platform and one of its lists' });
});

export type RankSettings = z.infer<typeof settingsSchema>;

/** The owner's 12-04 choices: 红果 · 全部收录 first, the format hot boards in 大类 order, 综合热播 and 综合必看 collected but not listed. */
export const DEFAULT_RANK_SETTINGS: RankSettings = {
  maxRangeDays: 92,
  defaults: { platform: 'hongguo', list: COLLECTED_LIST },
  categories: [{ id: 'manju', label: '漫剧', hint: '3D 漫剧' }, { id: 'ai', label: 'AI 剧', hint: 'AI 真人短剧' }, { id: 'real', label: '真人剧', hint: null }],
  labels: { [COLLECTED_LIST]: '全部收录', [DOUYIN_GAIN_LIST]: '抖音日增榜', 漫剧热播榜: '漫剧热播', 'AI 热播榜': 'AI 热播', 真人热播榜: '真人热播',
    综合新剧榜: '综合新剧', 综合收藏榜: '综合收藏', 综合热播榜: '综合热播', 综合必看榜: '综合必看' },
  platforms: [
    { id: 'hongguo', label: '红果', lists: [COLLECTED_LIST, '漫剧热播榜', 'AI 热播榜', '真人热播榜', '综合新剧榜', '综合收藏榜'], defaultList: COLLECTED_LIST },
    { id: 'douyin', label: '抖音', lists: [COLLECTED_LIST, DOUYIN_GAIN_LIST], defaultList: COLLECTED_LIST },
    { id: 'lvpaopao', label: '绿泡泡', lists: [COLLECTED_LIST, OTHER_BOARDS], defaultList: COLLECTED_LIST },
    { id: 'fanqie', label: '番茄', lists: [COLLECTED_LIST, OTHER_BOARDS], defaultList: COLLECTED_LIST },
    { id: 'qimao', label: '七猫', lists: [COLLECTED_LIST, OTHER_BOARDS], defaultList: COLLECTED_LIST },
  ],
};

/**
 * Replaces default top-level settings with an override and validates the result.
 * @param override Parsed JSON whose keys replace the defaults' keys whole.
 * @throws When a value is outside its allowed range, a key is unknown, or a default names no listed list.
 */
export function resolveRankSettings(override: unknown = {}): RankSettings {
  if (!override || typeof override !== 'object' || Array.isArray(override)) throw new Error('数据榜 settings must be a JSON object');
  return settingsSchema.parse({ ...DEFAULT_RANK_SETTINGS, ...override });
}

/**
 * Reads the 数据榜 settings file, or the defaults without one.
 * @param path Absolute path from `MUSE_DATA_RANK_FILE`, or undefined for the defaults.
 */
export async function loadRankSettings(path?: string): Promise<RankSettings> {
  if (path === undefined) return resolveRankSettings();
  const text = await readSettingsFile(path, 'MUSE_DATA_RANK_FILE');
  try { return resolveRankSettings(JSON.parse(text)); }
  catch (error) { throw new Error(`数据榜 settings file is invalid: ${error instanceof z.ZodError ? error.issues.map(issue => issue.path.join('.') || issue.message).join(', ') : 'JSON'}`); }
}

/** Hongguo's own format tag of each 大类; every Hongguo ranking row carries one. */
const CATEGORY_TAGS: Record<RankCategory, string> = { manju: '漫剧', ai: 'AI剧', real: '真人剧' };
/** Hongguo's format hot boards, each listing only its own 大类. */
export const CATEGORY_HOT_BOARDS: Readonly<Record<string, RankCategory>> = { 漫剧热播榜: 'manju', 'AI 热播榜': 'ai', 真人热播榜: 'real' };
/** Hongguo category-page paths of each 大类; a catalog-only work names its page in `metadataNote`. */
const CATEGORY_PATHS: Readonly<Record<string, RankCategory>> = { 'comic-drama': 'manju', 'ai-drama': 'ai', 'real-drama': 'real' };

/**
 * The 大类 of a Hongguo drama: its format tag, else the format hot board it was ranked on, else the official category
 * page it was found on.
 * @param work A current work record.
 * @returns The 大类, or null for other platforms and dramas none of these name.
 */
export function dramaCategory(work: Pick<Work, 'platform' | 'tags' | 'board' | 'metadataNote'>): RankCategory | null {
  if (work.platform !== 'hongguo') return null;
  for (const category of RANK_CATEGORIES) if (work.tags.includes(CATEGORY_TAGS[category])) return category;
  const hot = CATEGORY_HOT_BOARDS[work.board];
  if (hot) return hot;
  const path = /\/category\/(comic-drama|ai-drama|real-drama)(?:[/?#；;\s]|$)/.exec(work.metadataNote ?? '')?.[1];
  return path ? CATEGORY_PATHS[path] ?? null : null;
}

function listLabel(settings: RankSettings, id: string): string {
  return settings.labels[id] ?? (id.startsWith(LVPAOPAO_BOARD_PREFIX) ? id.slice(LVPAOPAO_BOARD_PREFIX.length) : id);
}

/**
 * Builds the options every filter bar draws from the settings and each platform's collected boards.
 * A named board is listed only once collected; `*` adds the platform's other collected boards in their given order.
 * @param settings Validated 数据榜 settings.
 * @param boards Collected board names by platform.
 */
export function rankOptions(settings: RankSettings, boards: Partial<Record<Platform, readonly string[]>>): RankOptions {
  return {
    categories: settings.categories,
    platforms: settings.platforms.map(platform => {
      const collected = boards[platform.id] ?? [];
      const named = new Set(platform.lists);
      const lists: RankList[] = platform.lists.flatMap((id): RankList[] => {
        if (id === COLLECTED_LIST) return [{ id, label: listLabel(settings, id), kind: platform.id === 'douyin' ? 'douyin-collected' : 'collected', category: null }];
        if (id === DOUYIN_GAIN_LIST) return [{ id, label: listLabel(settings, id), kind: 'douyin-gain', category: null }];
        const ids = id === OTHER_BOARDS ? collected.filter(board => !named.has(board)) : collected.includes(id) ? [id] : [];
        return ids.map(board => ({ id: board, label: listLabel(settings, board), kind: 'board',
          category: platform.id === 'hongguo' ? CATEGORY_HOT_BOARDS[board] ?? null : null }));
      });
      return { id: platform.id, label: platform.label, categories: CATEGORY_PLATFORMS.includes(platform.id), lists, defaultList: platform.defaultList };
    }),
    defaults: settings.defaults,
    maxRangeDays: settings.maxRangeDays,
  };
}
