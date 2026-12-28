/** Read administrator-reviewed ADX daily exports for the existing console-only board route. */
import {constants} from 'node:fs';
import {lstat, open, opendir, realpath} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';

const boardUrl = 'https://adxray-app.dataeye.com/rank/playlet-popularity';
const maxBytes = 8 * 1024 * 1024;
const error = (code, status = 503) => Object.assign(new Error(code), {code, status});
const unavailable = () => error('snapshot_unavailable');

function check(valid) {
  if (!valid) throw unavailable();
}

function fields(value, names) {
  check(value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
    && Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key)));
}

function day(value) {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}

function observed(value, date) {
  if (typeof value !== 'string' || !day(value.slice(0, 10))
    || !/^.{10}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(value)) return false;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp + 8 * 3600_000).toISOString().slice(0, 10) >= date;
}

const label = (value, length) => typeof value === 'string' && value.length <= length && value.trim() !== ''
  && !/[\p{Cc}\p{Cs}]/u.test(value);
const heat = value => value === null || label(value, 100);

/**
 * Check a complete schema-1 daily export from tools/adx/extract.py. Never writes or normalizes heat into money.
 * @param {unknown} raw Parsed JSON of one reviewed daily export.
 * @returns {object} A detached, rank-ordered snapshot with only the station's source fields.
 * @throws A sanitized 503 snapshot_unavailable for an invalid or incomplete export.
 */
export function ingestAdx(raw) {
  fields(raw, ['schema', 'source', 'board', 'sourceUrl', 'boardDate', 'observedAt', 'coverage', 'entries']);
  const {schema, source, board, sourceUrl, boardDate, observedAt, coverage, entries} = raw;
  check(schema === 1 && source === 'ADX' && board === '短剧热力榜' && sourceUrl === boardUrl
    && day(boardDate) && observed(observedAt, boardDate));
  fields(coverage, ['total', 'pagesRead', 'partial']);
  const {total, pagesRead, partial} = coverage;
  check(partial === false && Number.isSafeInteger(total) && total >= 1 && total <= 1000
    && Number.isSafeInteger(pagesRead) && pagesRead >= 1 && pagesRead <= Math.min(total, 20)
    && Array.isArray(entries) && entries.length === total);
  const rows = new Array(total);
  const ids = new Set();
  for (const entry of entries) {
    fields(entry, ['rank', 'sourceId', 'title', 'sourceMetrics', 'materialCount', 'tags']);
    const {rank, sourceId, title, sourceMetrics, materialCount, tags} = entry;
    check(Number.isSafeInteger(rank) && rank >= 1 && rank <= total && !rows[rank - 1]
      && typeof sourceId === 'string' && /^\d{1,40}$/.test(sourceId) && !ids.has(sourceId)
      && label(title, 500) && (materialCount === null || (Number.isSafeInteger(materialCount) && materialCount >= 0)));
    fields(sourceMetrics, ['consumeNum', 'totalConsumeNum']);
    const {consumeNum, totalConsumeNum} = sourceMetrics;
    check(heat(consumeNum) && heat(totalConsumeNum));
    check(tags === null || (Array.isArray(tags) && tags.length <= 100 && [...tags].every(tag => label(tag, 200))));
    ids.add(sourceId);
    rows[rank - 1] = {rank, sourceId, title, sourceMetrics: {consumeNum, totalConsumeNum},
      materialCount, tags: tags === null ? null : [...tags]};
  }
  return {schema, source, board, sourceUrl, boardDate, observedAt, coverage: {total, pagesRead, partial}, entries: rows};
}

const stat = path => lstat(path, {bigint: true});
const unchanged = (a, b) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => a[key] === b[key]);

async function readFile(path, expectedDay) {
  const info = await stat(path);
  check(info.isFile() && info.nlink === 1n && !(info.mode & 0o027n)
    && info.size > 0n && info.size <= BigInt(maxBytes));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    check(unchanged(info, await file.stat({bigint: true})));
    const bytes = Buffer.alloc(Number(info.size));
    const {bytesRead} = await file.read(bytes, 0, bytes.length, 0);
    check(bytesRead === bytes.length && unchanged(info, await stat(path)));
    const snapshot = ingestAdx(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)));
    check(!expectedDay || expectedDay === snapshot.boardDate);
    return snapshot;
  } finally {
    await file.close();
  }
}

/**
 * Select an exact Beijing day or the latest saved day. Do not infer a collector run from a file timestamp.
 * @param {{dir: string, date?: string}} options Server-owned absolute directory and optional YYYY-MM-DD selector.
 * @returns {Promise<object>} GET /api/adx/board response. A missing day has latest=null and no substituted rows.
 * @throws A sanitized 400 invalid, 503 index_not_configured or 503 snapshot_unavailable.
 */
export async function readAdxSnapshot({dir, date} = {}) {
  if (date !== undefined && !day(date)) throw error('invalid', 400);
  if (typeof dir !== 'string' || !isAbsolute(dir)) throw error('index_not_configured');
  const root = resolve(dir);
  let before;
  try {
    before = await stat(root);
  } catch (cause) {
    throw cause.code === 'ENOENT' ? error('index_not_configured') : unavailable();
  }
  try {
    check(before.isDirectory() && !(before.mode & 0o027n) && await realpath(root) === root);
    const dates = new Set();
    let alias = null;
    for await (const item of await opendir(root)) {
      if (item.name === 'latest.json') alias = await readFile(join(root, item.name));
      if (/^\d{4}-\d{2}-\d{2}\.json$/.test(item.name)) {
        const name = item.name.slice(0, 10);
        check(day(name));
        dates.add(name);
      }
    }
    // Reject ambiguous copies of one day instead of letting an alias replace an approved file.
    if (alias && dates.has(alias.boardDate)) {
      check(isDeepStrictEqual(alias, await readFile(join(root, alias.boardDate + '.json'), alias.boardDate)));
    }
    if (alias) dates.add(alias.boardDate);
    const days = [...dates].sort();
    const target = date ?? days.at(-1);
    const previousDate = days.findLast(candidate => candidate < target) ?? null;
    const load = key => alias?.boardDate === key ? alias : readFile(join(root, key + '.json'), key);
    const latest = dates.has(target) ? await load(target) : null;
    if (previousDate) {
      const previous = await load(previousDate);
      // File exports have no independent collector verdict to clear a suspicious shrink.
      if (latest) check(latest.coverage.total * 2 >= previous.coverage.total);
    }
    check(unchanged(before, await stat(root)) && await realpath(root) === root);
    return {configured: false, latest, previousDate, lastAttempt: null, ...(date ? {requestedDate: date} : {})};
  } catch {
    // Never include export text, filesystem details or runtime exception messages in station answers.
    throw unavailable();
  }
}
