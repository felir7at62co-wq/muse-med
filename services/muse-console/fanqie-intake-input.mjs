/** Local preview accepts only the station's fixed selectors and reviewed public facts. */
import {sourceCover} from './fanqie-sources-wire.mjs';

const fields = (row, names) => row && typeof row === 'object' && !Array.isArray(row)
  && Object.getPrototypeOf(row) === Object.prototype && Object.keys(row).every(key => names.includes(key));
const id = value => typeof value === 'string' && /^\d{1,30}$/.test(value);
const drama = value => typeof value === 'string' && /^\d{1,32}$/.test(value);
const upstream = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const digit = value => typeof value === 'string' && /^[1-9]$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => count(value) && value > 0;
const label = (value, max = 500) => typeof value === 'string' && value.trim() && value.length <= max
  && !/[\p{Cc}\p{Cf}\p{Cs}<>]|:\/\/|(?:cookie|authorization|password|session|secret|token|api[_-]?key)\s*[:=]|bearer\s+|\bsk-[a-z0-9_-]{8,}/iu.test(value);
const option = (value, valid) => value == null || valid(value);
const unique = (items, field) => new Set(items.map(row => row[field])).size === items.length;

function sync(input) {
  if (!digit(input?.adaptation)) return false;
  if (input.kind === 'list') return fields(input, ['kind', 'adaptation', 'sortType', 'page'])
    && digit(input.sortType) && positive(input.page) && input.page <= 50;
  return input.kind === 'detail' && fields(input, ['kind', 'adaptation', 'ipId', 'bookId'])
    && upstream(input.ipId) && upstream(input.bookId);
}

function copyright(input) {
  const {items} = input;
  return fields(input, ['source', 'observedAt', 'items']) && input.source === 'shortdramas_ip' && items.length > 0
    && items.every(row => fields(row, ['ip_id', 'ip_book_id', 'ip_name', 'author_name', 'word_num', 'ip_tier_level',
      'ip_selected_count', 'ip_shelved_count', 'copyright', 'adapting'])
      && id(row.ip_id) && id(row.ip_book_id) && label(row.ip_name) && option(row.author_name, label)
      && option(row.copyright, label) && option(row.word_num, positive)
      && option(row.ip_tier_level, value => [1, 2, 3].includes(value))
      && [row.ip_selected_count, row.ip_shelved_count, row.adapting].every(value => option(value, count)))
    && unique(items, 'ip_id') && unique(items, 'ip_book_id');
}

function indexed(row, bookId) {
  return fields(row, ['seriesId', 'seriesTitle', 'status', 'source', 'bookId', 'relatedId', 'detailId'])
    && drama(row.seriesId) && label(row.seriesTitle, 300) && row.status === 'verified' && row.source === 'fanqie'
    && row.bookId === bookId && (row.relatedId === bookId || row.detailId === bookId)
    && [row.relatedId, row.detailId].every(value => value === undefined || value === bookId);
}

function detail(row, bookId) {
  return fields(row, ['dramaId', 'title', 'related_novel_book_id', 'novel', 'format', 'coverUrl',
    'episodes', 'seasons', 'heat', 'plays', 'favorites'])
    && drama(row.dramaId) && label(row.title, 300)
    && (row.related_novel_book_id === bookId || row.novel?.book_id === bookId)
    && (row.related_novel_book_id === undefined || row.related_novel_book_id === bookId)
    && (row.novel === undefined || (fields(row.novel, ['book_id']) && row.novel.book_id === bookId))
    && option(row.format, value => ['真人剧', '漫剧', 'AI剧', '仿真人', '3D漫', '2D漫', '漫剧或AI剧'].includes(value))
    && option(row.coverUrl, value => sourceCover(value) === value && !/(^|\.)fanqienovel\.com$/u.test(new URL(value).hostname))
    && option(row.episodes, positive) && option(row.seasons, positive)
    && [row.heat, row.plays, row.favorites].every(value => option(value, count));
}

function hongguo(input) {
  const {source, bookId, total, complete, items} = input;
  const scoped = source === 'hongguo_book';
  if (!id(bookId) || !['hongguo_book', 'hongguo_detail', 'series_index'].includes(source)
    || !fields(input, ['source', 'bookId', 'observedAt', 'items', ...scoped ? ['total', 'complete'] : []])) return false;
  if (scoped ? !count(total) || total < items.length || typeof complete !== 'boolean'
    || (complete ? total !== items.length : total === 0) : !items.length) return false;
  return source === 'series_index'
    ? items.every(row => indexed(row, bookId)) && unique(items, 'seriesId')
    : items.every(row => detail(row, bookId)) && unique(items, 'dramaId');
}

/**
 * Validate an exact request before preview and dispatch. Only an explicit book check may replace a complete set.
 * @param {'sync'|'copyright'|'hongguo'} operation One fixed administrator action.
 * @param {object} input Parsed JSON or a numeric copyright list/detail selector.
 * @param {number} now Current time in milliseconds.
 * @returns {boolean} Whether the selector or reviewed observation fits the station's 32 KiB request.
 */
export function validIntake(operation, input, now) {
  if (operation === 'sync') return sync(input);
  if (!positive(input?.observedAt) || input.observedAt > now || !Array.isArray(input.items)
    || input.items.length > 50 || !['copyright', 'hongguo'].includes(operation)) return false;
  return (operation === 'copyright' ? copyright(input) : hongguo(input)) && Buffer.byteLength(JSON.stringify(input)) <= 32768;
}
