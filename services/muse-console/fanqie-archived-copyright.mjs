/** Offline copyright snapshot. Run only inside the existing authenticated data reader.
 * A submitted export proves a dated inclusion. It cannot prove adaptation rights,
 * an active upstream login, a complete catalogue or the caller's authorization.
 *
 * 文件约定
 *  - 管理端指定目录内的 copyright.json 使用 UTF-8。仅接收已批准的脱敏材料。
 *  - 平铺数组中每行保留 sourceFile、observedAt 毫秒、ip_id、ip_book_id、ip_name。
 *    两个编号均为十进制字符串。可选列见 SOURCE_FIELDS。超长 ip_type、ip_source 传原字符串。
 *    正式导出平铺行的 source 是版权方，ip_source 和 ip_type 只作内部核对。
 *    该批 observedAt 是原表文件留存时刻，不能宣称平台采集时刻或据此自动转正。
 *    只有日期时用 observedAt=null，缺时行列入 insufficient，禁止自行补时。
 *  - 也支持 {source:'shortdramas_ip', observedAt, items:[...]} 、同来源 ip_list、
 *    及 {source:'短剧创作者中心', observedAt, code:0, data:{ip_list:[...]}} 或多批次数组。
 *    每批为同一观察时间，兼容已注明时区的 ISO 时间。导入来源统一记为 shortdramas_ip。
 *    原始响应只留许可列。字段名不明时请先核对，勿把 IP 类型、作品来源或书号当作版权方。
 *  - ingestCopyright 返回的 items 是离线索引。索引只含实测行，insufficient 供经手人核查，
 *    不通过成员接口发出。只交付已复核的 {source,items} 即可，旧证据随历史行一起保留。
 *  - 文件由服务端管理，不能由访问者传路径。外层先检查访问权限，读完复核并过滤考试内容。
 *    不可在上游拒绝访问时改从文件放行。文件缺失和快照异常对应两个不同的 503 业务码。
 *
 * 若无原表，原业务的管理员可用获准会话进入“核对番茄来源”，预览并确认同步一次列表。
 * 该操作要求已有采集端和有效权限。若缺同步入口，改用已获准的版权中心列表导出许可列。
 * 接口拒绝、限流、付费或受理不明时停手。回读对照同一 IP 号、书号、观察时刻和原始计数。
 */
import {constants} from 'node:fs';
import {lstat, open, realpath} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';

const ORIGIN = 'shortdramas_ip';
const SOURCES = new Set([ORIGIN, '短剧创作者中心', 'www.shortdramas.com', 'shortdramas.com']);
const TIERS = [null, '典藏', '精品', '潜力'];
const BYTE_LIMIT = 16 * 1024 * 1024;
const ROW_LIMIT = 50000;
const DIR_MODES = new Set([0o500, 0o510, 0o550, 0o700, 0o710, 0o750]);
const FILE_MODES = new Set([0o400, 0o440, 0o600, 0o640]);
const record = obj => obj && typeof obj === 'object' && !Array.isArray(obj)
  && [null, Object.prototype].includes(Object.getPrototypeOf(obj));
const fields = (item, allowed) => record(item) && Object.keys(item).every(k => allowed.includes(k));
const id = value => typeof value === 'string' && /^\d{1,30}$/.test(value);
const count = n => Number.isSafeInteger(n) && n >= 0;
const label = s => typeof s === 'string' && s.trim() && s.length <= 500 &&
  !/[\p{Cc}\p{Cf}\p{Cs}<>]|:\/\/|(?:cookie|authorization|password|session|secret|token|api[_-]?key)\s*[:=]|bearer\s+|\bsk-[a-z0-9_-]{8,}/iu.test(s);

function fail(code = 'snapshot_unavailable', status = 503) {
  throw Object.assign(new Error(code), {code, status});
}
function optional(value, valid) {
  if (value == null) return null;
  if (!valid(value)) fail();
  return typeof value === 'string' ? value.trim() : value;
}

// The station uses milliseconds. Never date an export by its file time or guess a local zone.
function timestamp(value) {
  if (typeof value === 'string') {
    const match = /^(20\d\d-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
    if (!match || !Number.isFinite(Date.parse(value)) ||
      new Date(match[1]).toISOString().slice(0, 10) !== match[1]) fail();
    value = Date.parse(value);
  }
  if (!Number.isSafeInteger(value) || value < Date.UTC(2000, 0, 1) || value >= Date.UTC(2100, 0, 1)) fail();
  return value;
}

const SOURCE_FIELDS = [
  'ip_id', 'ip_book_id', 'ip_name', 'author_name', 'word_num', 'ip_tier_level',
  'ip_selected_count', 'ip_shelved_count', 'same_ip_adapting_count', 'adapting',
  'copyright', 'copyright_owner', 'copyright_holder', '版权方', 'observedAt', 'ip_adaptation_type',
  'sourceFile', 'ip_source', 'ip_type',
];

// Only the basename survives in the offline review index. It is not an API field.
function fileName(value) {
  if (!label(value)) fail();
  const file = value.split(/[\\/]/u).pop().trim();
  if (!file || file === '.' || file === '..' || /[?#]/u.test(file)) fail();
  return file;
}
function identifierOrLabel(value) {
  if (value == null) return null;
  if (count(value)) return String(value);
  if (!label(value)) fail();
  return value.trim();
}

// A flat source row's 'source' means the holder, unlike the batch-level source discriminator.
const FLAT_FIELDS = [...SOURCE_FIELDS, 'source'];
const invisible = /[\u200b-\u200d]/gu;
function flatRow(entry) {
  if (!fields(entry, FLAT_FIELDS)) fail();
  const {source, ...row} = entry;
  if (source != null) {
    const holder = optional(source, label);
    if (row.copyright != null && row.copyright !== holder) fail();
    row.copyright = holder;
  }
  if (typeof row.ip_name === 'string') row.ip_name = row.ip_name.replace(invisible, '');
  return row;
}

function observation(row, time) {
  if (!fields(row, SOURCE_FIELDS) || !id(row.ip_id) || !id(row.ip_book_id) || !label(row.ip_name)) fail();
  const observedAt = row.observedAt === undefined ? time : timestamp(row.observedAt);
  if (!observedAt || (time !== undefined && time !== observedAt)) fail();
  const adapting = optional(row.adapting, count);
  const sameIp = optional(row.same_ip_adapting_count, count);
  if (sameIp !== null && adapting !== null && sameIp !== adapting) fail();
  const holders = [row.copyright, row.copyright_owner, row.copyright_holder, row['版权方']]
    .map(value => optional(value, label)).filter(value => value !== null);
  if (new Set(holders).size > 1) fail();
  return {
    ip_id: row.ip_id, ip_book_id: row.ip_book_id, ip_name: row.ip_name.trim(), observedAt,
    author_name: optional(row.author_name, label), word_num: row.word_num === 0 ? null : optional(row.word_num, n => count(n) && n > 0),
    copyright: holders[0] ?? null, ip_tier_level: optional(row.ip_tier_level, n => [1, 2, 3].includes(n)),
    ip_selected_count: optional(row.ip_selected_count, count), adapting: sameIp ?? adapting,
    ip_shelved_count: optional(row.ip_shelved_count, count),
    ...(row.ip_source !== undefined && {ip_source: identifierOrLabel(row.ip_source)}),
    ...(row.ip_type !== undefined && {ip_type: identifierOrLabel(row.ip_type)}),
    ...(row.sourceFile !== undefined && {sourceFile:fileName(row.sourceFile)}),
  };
}

// A reviewed manual export or an explicitly successful, redacted IP list.
// Never accept a works ranking, a probe result or a user-supplied assertion of entitlement.
function rowsOf(batch) {
  if (!record(batch) || !SOURCES.has(batch.source)) fail();
  if (fields(batch, ['source', 'observedAt', 'items', 'insufficient'])) return batch.items;
  if (fields(batch, ['source', 'observedAt', 'code', 'data']) && batch.code === 0 &&
      fields(batch.data, ['ip_list', 'total', 'has_more'])) return batch.data.ip_list;
  if (fields(batch, ['source', 'observedAt', 'ip_list'])) return batch.ip_list;
  fail();
}

/**
 * Validate one or more dated IP exports and return a minimal, deterministic index.
 * The caller supplies reviewed business records. No files, clocks, accounts or network.
 * @param {object|object[]} input A reviewed batch, batches or the centre's flat, redacted export.
 * @returns {{source:string,items:object[],insufficient?:object[]}} Facts plus review-only row numbers for missing times.
 * @throws {Error} snapshot_unavailable for ambiguous matches, invalid records or a missing source identifier.
 */
export function ingestCopyright(input) {
  const flat = Array.isArray(input) && input.some(row => record(row) && Object.hasOwn(row, 'ip_id'));
  const batches = flat ? [{source: ORIGIN, items: input}] : Array.isArray(input) ? input : [input];
  const insufficient = [];
  const books = new Map(), ips = new Map(), observations = new Map();
  let n = 0;
  if (!batches.length || batches.length > ROW_LIMIT) fail();
  for (const batch of batches) {
    const rows = rowsOf(batch);
    if (batch.insufficient !== undefined) {
      if (!Array.isArray(batch.insufficient) || !batch.insufficient.length || (n += batch.insufficient.length) > ROW_LIMIT) fail();
      for (const missing of batch.insufficient) {
        if (!fields(missing, ['row', 'sourceFile', 'reason']) || !count(missing.row) || missing.row < 1 ||
            missing.reason !== 'missing_observed_at') fail();
        insufficient.push({row: missing.row, sourceFile:fileName(missing.sourceFile), reason: missing.reason});
      }
    }
    if (!Array.isArray(rows) || (!rows.length && !batch.insufficient) || (n += rows.length) > ROW_LIMIT) fail();
    const time = batch.observedAt === undefined ? undefined : timestamp(batch.observedAt);
    for (const [index, entry] of rows.entries()) {
      if (flat) {
        const sourceFile = fileName(entry.sourceFile);
        if (entry.observedAt == null || entry.observedAt === '' ||
          (typeof entry.observedAt === 'string' && /^\d{4}-\d\d-\d\d$/.test(entry.observedAt))) {
          if (!fields(entry, [...FLAT_FIELDS, 'date', 'sourceDate'])) fail();
          insufficient.push({row:index + 1, sourceFile, reason:'missing_observed_at'});
          continue;
        }
      }
      const row = observation(flat ? flatRow(entry) : entry, time);
      const {ip_id: ip, ip_book_id: book, observedAt} = row;
      if ((books.has(book) && books.get(book) !== ip) || (ips.has(ip) && ips.get(ip) !== book)) fail();
      books.set(book, ip);
      ips.set(ip, book);
      const key = book + '/' + observedAt, prior = observations.get(key);
      if (prior) {
        const {sourceFile: a, ...previous} = prior, {sourceFile: b, ...next} = row;
        if (JSON.stringify(previous) !== JSON.stringify(next)) fail();
        if (!b || (a && a <= b)) continue;
      }
      observations.set(key, row);
    }
  }
  const items = [...observations.values()].sort((a, b) => b.observedAt - a.observedAt ||
    (a.ip_id < b.ip_id ? -1 : a.ip_id > b.ip_id ? 1 : 0));
  return {source: ORIGIN, items, ...(insufficient.length && {insufficient})};
}

// New observations always win, including null. Only separate historical evidence can
// survive a missing copyright holder or in-progress count. A name change breaks the chain.
function current(records) {
  const first = records[0];
  const {ip_id: ipId, ip_book_id: bookId, ip_name: title, author_name: author, observedAt} = first;
  const previousEvidence = {};
  let knownAuthor = author;
  for (let i = 1; i < records.length; i++) {
    const past = records[i];
    if (past.ip_name !== title || (knownAuthor && past.author_name && past.author_name !== knownAuthor)) break;
    knownAuthor ??= past.author_name;
    for (const key of ['copyright', 'adapting']) {
      if (first[key] === null && past[key] !== null && !previousEvidence[key]) {
        previousEvidence[key] = {value: past[key], observedAt: past.observedAt, origin: ORIGIN};
      }
    }
  }
  return {bookId, ipId, title, author, words: first.word_num, copyright: first.copyright,
    included: true, tier: TIERS[first.ip_tier_level] ?? null, picked: first.ip_selected_count,
    adapting: first.adapting, listed: first.ip_shelved_count, observedAt, observationMethod: ORIGIN,
    ...(Object.keys(previousEvidence).length && {previousEvidence})};
}

/**
 * Reduce a checked business export to the installable two-field envelope.
 * @param {object[]} rows Flat source rows with exact IDs and original file timestamps.
 * @returns {{snapshot:object,audit:object}} Minimum index and separate non-identifying quality counts.
 */
export function prepareCopyrightExport(rows) {
  if (!Array.isArray(rows) || !rows.length || !rows.every(row => record(row) && Object.hasOwn(row, 'ip_id'))) fail();
  const {items: facts, insufficient = []} = ingestCopyright(rows);
  if (!facts.length) fail();
  const items = facts.map(({sourceFile, ip_type, ip_source, ...visible}) => visible);
  const nullable = ['word_num', 'ip_tier_level', 'copyright', 'ip_selected_count', 'adapting', 'ip_shelved_count'];
  return {snapshot:{source:ORIGIN, items}, audit:{
    input:rows.length, observations:items.length, books:new Set(items.map(row=>row.ip_book_id)).size,
    insufficient:insufficient.length, duplicate:rows.length-items.length-insufficient.length,
    zeroWords:rows.filter(row=>row.word_num===0).length,
    cleanedTitles:rows.filter(row=>typeof row.ip_name==='string' && row.ip_name.replace(invisible,'')!==row.ip_name).length,
    missingRows:items.filter(row=>nullable.some(k=>row[k]===null)).length,
    missing:Object.fromEntries(nullable.map(k=>[k,items.filter(row=>row[k]===null).length])),
  }};
}

async function load(handle, size) {
  const bytes = Buffer.alloc(size + 1);
  let used = 0;
  while (used < bytes.length) {
    const {bytesRead} = await handle.read(bytes, used, bytes.length - used, used);
    if (!bytesRead) break;
    used += bytesRead;
  }
  if (used !== size) fail();
  const data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(0, used)));
  const {items} = ingestCopyright(data);
  if (!items.length || items[0].observedAt > Date.now()) fail();
  const history = new Map();
  for (const item of items) {
    if (!history.has(item.ip_book_id)) history.set(item.ip_book_id, []);
    history.get(item.ip_book_id).push(item);
  }
  const ordered = Array.from(history.values(), current);
  return {ordered, byId:new Map(ordered.map(item => [item.bookId,item]))};
}

// Only parsed public facts are cached. Each caller must still successfully open the same,
// immutable regular file. No viewer, authorization result, failed read or page is cached.
let cache;
const stamp = stat => [stat.dev,stat.ino,stat.uid,stat.gid,stat.mode,stat.nlink,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
const metadata = {bigint:true};
const mode = stat => Number(stat.mode & 0o7777n);
async function inspect(dir, path) {
  if (await realpath(dir) !== dir) fail();
  const parent = await lstat(dir, metadata);
  if (!parent.isDirectory() || !DIR_MODES.has(mode(parent))) fail();
  const file = await lstat(path, metadata);
  if (!file.isFile() || file.nlink !== 1n || !FILE_MODES.has(mode(file)) ||
      file.size < 1n || file.size > BigInt(BYTE_LIMIT)) fail();
  return {key:dir+'|'+stamp(parent)+'|'+stamp(file), file:stamp(file)};
}

async function fileIndex(dir) {
  if (!dir) fail('index_not_configured');
  if (typeof dir !== 'string' || !isAbsolute(dir)) fail();
  dir = dir.replace(/\/+$/u, '');
  if (!dir || dir !== resolve(dir)) fail();
  let handle, entry;
  try {
    const path = join(dir, 'copyright.json');
    const before = await inspect(dir,path);
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat(metadata);
    if (!stat.isFile() || stamp(stat) !== before.file) fail();
    if (cache?.key !== before.key) cache = {key:before.key, pending:load(handle,Number(stat.size))};
    entry = cache;
    const index = await entry.pending;
    if ((await inspect(dir,path)).key !== before.key || stamp(await handle.stat(metadata)) !== before.file) fail();
    return index;
  } catch (error) {
    if (!entry || cache === entry) cache = undefined;
    if (error.code === 'ENOENT' && !handle) fail('index_not_configured');
    if (['EACCES', 'EPERM'].includes(error.code)) fail('source_forbidden', 403);
    fail();
  } finally {
    if (handle) await handle.close().catch(() => fail());
  }
}

/**
 * Read copyright.json from an operator-controlled directory. Never accept dir from an MCP request.
 * The host must authorize the current viewer and apply its existing exam filters and post-read check.
 * @param {{dir:string,bookId?:string,q?:string,offset?:number,limit?:number}} request Fixed directory plus a validated console query.
 * @returns {Promise<object>} A stationIpPage-compatible page. No record is unknown, never a finding of absence.
 * @throws {Error} Stable code and status without filesystem details or submitted material.
 */
export async function readCopyrightSnapshot(request) {
  if (!fields(request, ['dir', 'bookId', 'q', 'offset', 'limit'])) fail('invalid_source_query', 400);
  const {dir, bookId, q, offset = 0, limit = 50} = request;
  if ((bookId !== undefined && (!id(bookId) || q !== undefined)) ||
      (q !== undefined && (!label(q) || q.length > 80)) ||
      !count(offset) || offset > 20000 || !count(limit) || limit < 1 || limit > 50) fail('invalid_source_query', 400);
  const {byId, ordered} = await fileIndex(dir);
  const term = q?.trim().toLowerCase();
  const single = bookId === undefined ? undefined : byId.get(bookId);
  const matches = bookId !== undefined ? (single ? [single] : []) :
    term ? ordered.filter(item=>item.title.toLowerCase().includes(term)) : ordered;
  const items = structuredClone(matches.slice(offset, offset + limit));
  const knownCount = matches.length, hasMore = offset + items.length < knownCount;
  return {source: 'copyright', ...(bookId && {bookId}), observedAt: matches[0]?.observedAt ?? null,
    observationMethod: null, coverage: knownCount ? 'details' : 'unknown', total: null, complete: false,
    knownCount, offset, limit, hasMore, nextOffset: hasMore ? offset + items.length : null, items};
}
