/** Validation, evidence requirements and ranking shared by Fanqie selection and reserve reads. */

import {isDeepStrictEqual} from 'node:util';
import {isDramaMedia} from './fanqie-sources-wire.mjs';
import {exactFavorites} from './fanqie-production.mjs';
import {titleKey} from './title-match.mjs';

const topics = [
  '锦鲤萌宝', '做饭美食类', '肥妻逆袭', '年代甜宠糙汉军官',
  '穿梭两界带全家致富', '年代打猎宠妻系统空间', '都市甜宠/萌宝寻亲',
];
const tiers = ['潜力', '精品', '典藏'];
const kinds = ['main', 'short', 'preview', 'reference', 'excluded'];
const excludedTags = /军旅|刑侦|玄幻|末日|抗战|灵异|悬疑/u;
const credential = /(?:cookie|authorization|password|session|secret|token|api[_-]?key)\s*[:=]|bearer\s+|\bsk-[a-z0-9_-]{8,}/iu;
const unavailable = /^(?:未(?:知|核|核实|查到)|待(?:核|查|核实|确认)|不详|暂无|无|[?？—-]+|null|n\/?a|unknown)$/iu;
const counts = ['picked', 'adapting', 'listed', 'readers'];
const flags = ['verified', 'finished', 'seasonGap', 'oldLive', 'threeD', 'hasAI', 'consecutiveHit', 'exhausted'];

/**
 * Test the current admission vocabulary without rewriting legacy display text.
 * @param {string} topic Literal registered subject.
 * @returns {boolean} Whether it matches one of the supported subjects.
 */
export function isCatalogTopic(topic) {
  return topics.includes(topic);
}

/**
 * An empty or incomplete search cannot establish an old live-action adaptation without AI versions.
 * @param {object} book Live facts with explicit AI status or a dated archive entry.
 * @param {object} editions Visible editions of this book, with their coverage and individual formats.
 * @returns {boolean} Whether a full live-action list supports an explicit negative AI check.
 */
export function oldLiveWithoutAI(book, editions) {
  if (book.oldLive !== true || book.hasAI === true || book.threeD === true || !editions?.complete
    || editions.bookId !== book.bookId || editions.coverage !== 'book' || editions.status !== 'complete'
    || !editions.total || editions.knownCount !== editions.total || editions.items.length !== editions.total
    || !editions.items.every(item => item.bookId === book.bookId && item.format === '真人剧')) return false;
  const source = book.fieldSources?.hasAI ?? book.source;
  return (book.hasAI === false && Boolean(source) && !unavailable.test(source))
    || (book.archived === true && editions.items.some(item => item.uncheckedAI === true));
}

/**
 * Keep the AI check independent of the editorial threshold. One live-action production
 * must reach the threshold by itself. Use the original count before display rounding.
 * @param {object} book Book facts at the selected cutoff.
 * @param {object} editions Visible Hongguo editions at the same cutoff.
 * @returns {object} The checked AI status and the narrower old live-action selection.
 */
export function oldLiveSelection(book, editions) {
  const oldLiveNoAI = oldLiveWithoutAI(book, editions);
  const oldLiveQualified = oldLiveNoAI && editions.items.some(item =>
    exactFavorites(item) && item.favorites >= 1_000_000);
  return {oldLiveNoAI, oldLiveQualified};
}

/**
 * Throw a public error without echoing a submitted parameter.
 * @param {string} code Stable console failure code.
 * @param {string} message Safe explanation for display.
 * @param {number} [status] HTTP status, default 400.
 * @returns {never} Always throws.
 */
export function reject(code, message, status = 400) {
  throw Object.assign(Error(message), {code, status});
}

function invalid() {
  reject('invalid_catalog_input', '请核对书单字段、类型和取值。');
}

/**
 * Restrict JSON input to the fields owned by one operation.
 * @param {object} value Submitted record.
 * @param {string[]} allowed Accepted keys.
 * @returns {void} Rejects unknown fields.
 */
export function fields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !allowed.includes(key))) invalid();
}

/**
 * Validate a bounded label or short evidence note.
 * @param {string} value Input text.
 * @param {number} [limit] Maximum length, default 128.
 * @returns {string} Trimmed text.
 */
export function label(value, limit = 128) {
  if (typeof value !== 'string' || value.length > limit || !value.trim() || /[\p{Cc}\p{Cs}]/u.test(value)
    || credential.test(value)) invalid();
  return value.trim();
}

/**
 * Exclude placeholders and markup from reported evidence while allowing numeric comparisons.
 * @param {string} value Public short statement from a source.
 * @param {number} limit Maximum statement length.
 * @returns {string} Trimmed, non-placeholder statement.
 */
export function evidenceNote(value, limit) {
  const note = label(value, limit);
  if (unavailable.test(note) || /\p{Cf}|<\s*[a-z/!]|:\/\//iu.test(note)) invalid();
  return note;
}

/**
 * Validate the source name and the specific entry identifying a novel or one production as a hit.
 * @param {object|null} evidence A source statement, or null to withdraw a previous statement.
 * @returns {object|null} Public labels only. A score, a flag or a book-to-drama link is insufficient.
 */
export function hitEvidence(evidence) {
  if (evidence === null) return null;
  fields(evidence, ['origin', 'item']);
  return {origin: pairNote(evidence.origin, 200), item: pairNote(evidence.item, 500)};
}

/**
 * Keep platform identifiers exact, including leading zeroes.
 * @param {string} value Book or drama number.
 * @returns {string} Original decimal digits.
 */
export function platformId(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,64}$/.test(value)) {
    reject('invalid_platform_id', '请传入十进制字符串书号或剧号。');
  }
  return value;
}

function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}

function choice(value, options) {
  if (!options.includes(value)) invalid();
  return value;
}

function publicUrl(value) {
  const url = URL.parse(label(value, 2048));
  if (!url || url.protocol !== 'https:' || url.username || url.password
    || [...url.searchParams.keys()].some(k => /token|cookie|secret|password|session|signature|api[_-]?key|^auth$/i.test(k))) {
    reject('invalid_catalog_url', '请提供不含登录凭据的公开 HTTPS 链接。');
  }
  return url.href;
}

// A source observation keeps its own time and unit. It cannot change the selected rights-centre figures.
function sourceObservation(entry, bookId) {
  fields(entry, [
    'source', 'checkedAt', 'bookId', 'dramaId', 'mediaType', 'title', 'url', 'tier', ...counts, 'words', 'metric', 'value', 'unit',
  ]);
  const item = {source: label(entry.source), checkedAt: integer(entry.checkedAt)};
  if (entry.bookId != null && platformId(entry.bookId) !== bookId) {
    reject('source_book_mismatch', '来源书号与当前书号不同。');
  }
  if (entry.bookId != null) item.bookId = bookId;
  if (entry.dramaId != null) item.dramaId = platformId(entry.dramaId);
  if (Object.hasOwn(entry, 'mediaType')) {
    if (!item.dramaId || item.dramaId === bookId || !isDramaMedia(entry)) invalid();
    item.mediaType = entry.mediaType;
  }
  if (entry.url != null) item.url = publicUrl(entry.url);
  if (entry.tier != null) item.tier = choice(entry.tier, tiers);
  for (const key of ['title', 'metric', 'unit']) if (entry[key] != null) item[key] = label(entry[key], 200);
  for (const key of [...counts, 'words']) if (entry[key] != null) item[key] = integer(entry[key], key === 'words' ? 1 : 0);
  if (entry.value != null) {
    if (!item.metric) invalid();
    item.value = typeof entry.value === 'number' ? integer(entry.value) : label(entry.value);
  }
  return item;
}

/**
 * Validate book metadata independently of prior admissions. Omitted counts are unknown.
 * @param {object} raw Book and observation supplied by an authorised publisher.
 * @param {boolean} [partial] Allow incomplete evidence for the input history. Full observations are checked by default.
 * @returns {object} Public metadata, without account credentials, source text or derived status.
 */
export function bookObservation(raw, partial = false) {
  fields(raw, [
    'bookId', 'title', 'author', 'kind', 'words', 'source', 'checkedAt', 'copyright', 'tier', 'topic', 'tags',
    'url', 'coverUrl', 'seasonEvidence', 'seasons', 'reason', 'sources', 'novelHit', 'genre', ...counts, ...flags,
  ]);
  const book = {
    bookId: platformId(raw.bookId), title: label(raw.title, 200), kind: choice(raw.kind, kinds),
    source: label(raw.source), checkedAt: integer(raw.checkedAt),
    tier: raw.tier == null ? null : choice(raw.tier, tiers),
    // Historical references keep their original subject, even outside today's selection list.
    topic: raw.topic == null ? null : raw.kind === 'reference' || raw.kind === 'excluded'
      ? evidenceNote(raw.topic, 80) : choice(raw.topic, topics),
  };
  if (raw.novelHit !== undefined) book.novelHit = hitEvidence(raw.novelHit);
  if (raw.genre !== undefined) {
    const genre = choice(raw.genre, ['新选', '复刻', '新选候选', '复刻候选', null]);
    book.genre = genre === '新选' || genre === '复刻' ? genre + '候选' : genre;
  }
  for (const key of ['author', 'copyright', 'seasonEvidence', 'reason']) {
    book[key] = raw[key] == null ? null : label(raw[key], 500);
  }
  for (const key of ['coverUrl', 'url']) book[key] = raw[key] == null ? null : publicUrl(raw[key]);
  for (const key of flags) book[key] = raw[key] == null ? null : choice(raw[key], [true, false]);
  for (const key of counts) book[key] = raw[key] == null ? null : integer(raw[key]);
  for (const key of ['words', 'seasons']) book[key] = raw[key] == null ? null : integer(raw[key], 1);
  if (raw.tags != null && (!Array.isArray(raw.tags) || raw.tags.length > 48)) invalid();
  if (raw.sources != null && (!Array.isArray(raw.sources) || raw.sources.length > 32)) invalid();
  book.tags = (raw.tags ?? []).map(tag => label(tag, 80));
  book.sources = (raw.sources ?? []).map(item => sourceObservation(item, book.bookId));
  if (!partial) checkObservation(book);
  return book;
}

function checkObservation(book) {
  if (book.seasonGap && (book.seasons !== 1 || !book.seasonEvidence)) {
    reject('missing_season_evidence', '一季断更需要明确的季数和停更依据。');
  }
  if (book.consecutiveHit && book.seasons != null && book.seasons < 3) invalid();
  if (book.kind === 'excluded' && !book.reason) reject('missing_exclusion_reason', '排除记录须保留原因。');
  if (book.kind === 'preview' && (!(book.words > 70_000)
    || (book.words >= 300_000 && book.finished && book.verified && book.copyright === '番茄小说'))) {
    reject('invalid_preview_length', '前瞻只收超过七万字的长篇，满三十万字且已完结、版权已核实的请按正式书单核验。');
  }
  if (book.kind !== 'excluded' && book.kind !== 'reference') {
    if (book.exhausted || book.consecutiveHit || book.tags.some(tag => excludedTags.test(tag))) {
      reject('excluded_book', '此书命中题材或改编空间排除条件，请记录排除原因。');
    }
    if (!topics.includes(book.topic)) reject('missing_book_topic', '请核实所选核心题材。');
  }
}

// A second source may fill a gap. It cannot revise a known fact for exactly the same instant.
function combineSources(previous, incoming, conflicts) {
  const merged = previous.slice();
  for (const source of incoming) {
    if (merged.some(item => isDeepStrictEqual(item, source))) continue;
    for (const old of merged) {
      if (old.source !== source.source || old.checkedAt !== source.checkedAt
        || old.dramaId !== source.dramaId || old.metric !== source.metric) continue;
      if (Object.entries(source).some(([key, value]) => old[key] != null && value !== old[key])) {
        conflicts.add('sources');
      }
    }
    merged.push(source);
  }
  if (merged.length > 32) invalid();
  return merged;
}

// Recognize a bare place or the compact channel / category / place / date shown on the
// book list. Leave statements about the work (even when they cite a rank) to the editor.
function singleNovelRank(item) {
  const fields = item.normalize('NFKC').replace(/\s+/gu, '').split(/[·•|,、]/u);
  if (/^\d{4}[-./]\d{1,2}[-./]\d{1,2}$/u.test(fields.at(-1))) fields.pop();
  // Ranking captions may include the ranking day and a channel in one field.
  const place = (fields.pop() ?? '').replace(/[。.]$/u, '')
    .replace(/^(?:(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{4}[-./]\d{1,2}[-./]\d{1,2})/u, '')
    .replace(/^(?:番茄(?:小说)?)?(?:[男女]频)?(?:题材)?(?:分类榜?|新书榜|阅读榜|完结榜|榜单|排名)[:：]?/u, '');
  if (!/^(?:TOP\d+|第[\d零〇一二三四五六七八九十百]+[名位]?)$/iu.test(place)) return false;
  if (!fields.length) return true;
  return !item.includes('爆款') &&
    /^(?:番茄(?:小说)?·?)?[男女]频(?:·(?:阅读榜|新书榜))?(?:·[\p{L}\p{N}]{1,16})?$/u.test(fields.join('·'));
}

const factKeys = ['title', 'author', 'words', 'tier', 'topic', 'tags', 'copyright', 'url', 'coverUrl',
  'reason', 'seasons', 'seasonEvidence', 'novelHit', 'genre', ...counts, ...flags];

/**
 * Combine a publisher's explicitly supplied facts with prior evidence. A newer explicit null marks an optional
 * field unknown. An omitted field keeps its previous observation date. Reader counts use the historical fallback.
 * @param {object} raw Submitted fields, before filling omitted values.
 * @param {object} observed Whitelisted fields from bookObservation.
 * @param {object} [previous] Current book, absent for the first observation.
 * @param {object} [shelf] Only independently measured counters may carry over from an unregistered shelf.
 * @returns {object} Current facts to apply, an unchanged result, or conflicting fields requiring review.
 */
export function reconcileBook(raw, observed, previous, shelf) {
  const book = {...observed, fieldDates: {}, fieldSources: {}};
  const sameTime = previous?.checkedAt === book.checkedAt;
  const sameKind = previous?.kind === book.kind;
  const conflicts = new Set();
  if (previous && (book.checkedAt < previous.checkedAt || (book.kind === 'reference' && !sameKind))) {
    const fields = ['title', 'author'].filter(key => previous[key] && book[key] && previous[key] !== book[key]);
    return fields.length ? {conflict: {code: 'catalog_identity_conflict', fields}} : {archive: true};
  }
  if (sameTime && !sameKind && book.kind !== 'reference' && previous.kind !== 'reference') conflicts.add('kind');
  for (const key of factKeys) {
    // An older rights observation may be the freshest rights evidence. Never use it to
    // roll back a more recently observed reader count or length, even on a first registration.
    const counter = key === 'readers' || key === 'words';
    const prior = previous ?? (counter && shelf?.fieldDates?.[key] != null ? shelf : undefined);
    // A withdrawn hit retains its observation time so a contradictory same-time edit cannot revive it.
    const datedHit = key === 'novelHit' && previous?.fieldDates?.novelHit != null;
    const known = datedHit || (prior?.[key] != null && (key !== 'tags' || prior.tags.length > 0));
    const identity = key === 'title' || key === 'author';
    const priorAt = prior?.fieldDates?.[key] ?? (key === 'readers' ? prior?.readersAt : null) ?? prior?.checkedAt;
    const supplied = raw[key] !== undefined && (raw[key] !== null || key === 'novelHit');
    const keep = known && ((counter && priorAt > book.checkedAt) || (!supplied &&
      (identity || key === 'readers' || sameTime || ((sameKind || key === 'novelHit') && raw[key] === undefined))));
    const current = known && priorAt === book.checkedAt;
    if (known && supplied && (identity || current) && !isDeepStrictEqual(prior[key], book[key])) {
      if (key === 'tags') {
        book.tags = [...new Set([...previous.tags, ...book.tags])];
        if (book.tags.length > 48) invalid();
      } else {
        conflicts.add(key);
      }
    }
    if (keep) book[key] = prior[key];
    if ((book[key] == null && !datedHit) || (key === 'tags' && !book.tags.length)) continue;
    const unchanged = keep || (current && isDeepStrictEqual(prior[key], book[key]));
    book.fieldDates[key] = unchanged ? priorAt : book.checkedAt;
    book.fieldSources[key] = unchanged ? prior.fieldSources?.[key] ?? prior.source
      : key === 'novelHit' ? book.novelHit?.origin ?? book.source : book.source;
    if (counter && unchanged && prior.metricCheckedAt != null && priorAt <= prior.metricCheckedAt) {
      book.metricCheckedAt = Math.max(book.metricCheckedAt ?? 0,priorAt);
    }
  }
  if (sameTime) {
    book.source = previous.source;
    book.sources = combineSources(previous.sources, book.sources, conflicts);
  } else if (sameKind && raw.sources === undefined) {
    book.sources = previous.sources;
  }
  if (conflicts.size) {
    const identity = conflicts.has('title') || conflicts.has('author');
    return {conflict: {code: identity ? 'catalog_identity_conflict' : 'catalog_observation_conflict', fields: [...conflicts]}};
  }
  // Only a new claim is subject to this check. Historical reads and idempotent receipts
  // also pass through bookObservation, before the stored request has been looked up.
  if (observed.novelHit && !isDeepStrictEqual(observed.novelHit, previous?.novelHit)
    && singleNovelRank(observed.novelHit.item)) {
    reject('novel_hit_requires_more_than_a_single_rank',
      '单次排名只作成绩展示。请把榜名、日期和名次保留在 sources，省略 novelHit。有明确小说爆款依据时再标注。');
  }
  book.staleFields = Object.keys(book.fieldDates).filter(key => book.fieldDates[key] < book.checkedAt);
  book.readersAt = book.fieldDates.readers ?? null;
  book.readersStale = book.staleFields.includes('readers');
  checkObservation(book);
  return {book, unchanged: sameTime && isDeepStrictEqual(previous, book)};
}

/**
 * Check all ordinary admission rules except the reader threshold.
 * @param {object} book Observed book, including the last known count during a refresh.
 * @returns {void} Rejects unverified, unfinished or misclassified books.
 */
export function checkSelection(book) {
  if (!book.verified || book.copyright !== '番茄小说') {
    reject('unverified_book', '请按书号核实版权中心收录、版权方和选材条件。');
  }
  if (!hasBookIdentity(book) || !book.words || !book.finished || !topics.includes(book.topic) || book.readers == null
    || book.kind !== (book.words <= 70_000 ? 'short' : 'main')) {
    reject('incomplete_selection', '请核对作者、完结情况、题材、在读和精确字数所属篇幅。');
  }
  if (book.exhausted || book.consecutiveHit || book.tags.some(tag => excludedTags.test(tag))) {
    reject('excluded_book', '不符合题材或改编空间要求。');
  }
}

const comparisonKey = note => note.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
const missingEvidence = /^(?:待定|未定|未(?:提供|确认|知晓)|不清楚|同上|略|缺失|空|none|undefined|tbd|todo|pending)$|待(?:核|查|补|确认)|未核(?:实|验)?$/iu;
const noFacts = /^(?:暂?无|没有|缺少|未提供)(?:可靠|具体|有效|明确)?(?:来源|资料|依据|证据|说明|设定|人物设定|人设|情节|剧情|信息)$/u;
const tagClaim = /^(?:仅|只)?(?:凭|看|有|依据|参考)?(?:分类|主题|题材|类型|平台)?标签|^(?:同题材|同类型|(?:题材|类型|套路|设定|情节|剧情|人设)(?:一致|类似|相似|相同|相近|雷同))$/u;

/**
 * Check that a rights observation identifies a work before using it for admission or comparison.
 * @param {object} book A publisher observation or a viewer-filtered archive record.
 * @returns {boolean} True for named books with an author and source, without placeholders.
 */
export function hasBookIdentity(book) {
  return [book.title, book.author, book.source].every(value => {
    if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) || credential.test(value)) return false;
    const key = comparisonKey(value);
    return Boolean(key) && !unavailable.test(key) && !missingEvidence.test(key) && !noFacts.test(key);
  });
}

function pairNote(value, limit = 500) {
  const note = evidenceNote(value, limit);
  const key = comparisonKey(note);
  if (!key || unavailable.test(key) || missingEvidence.test(key) || noFacts.test(key) || tagClaim.test(key)
    || /^(?:正文|原文|原文摘录|书摘|全文)\s*[:：]/u.test(note)) invalid();
  return note;
}

// The book number identifies the work. A named publisher's description, a specific record or a
// public work link locates the observation. The publisher still has to check that source.
function comparisonSource(value) {
  const source = label(value, 200);
  if (/^https:\/\//iu.test(source)) {
    const url = new URL(publicUrl(source));
    if ((url.pathname === '/' && !url.search) || url.hash || /[\s<>\p{Cf}]/u.test(source)) invalid();
    return source;
  }
  const note = pairNote(source, 200), key = comparisonKey(note);
  const numbered = /(?:书号|剧号|编号|条目|记录|\bid|#)\s*[:：]?\s*[\da-z]+/iu.test(note)
    || /第[\d一二三四五六七八九十百]+[章页条段行集组]/u.test(key);
  const section = /[\p{L}\p{N}]{2,}(?:简介|介绍|梗概|剧情|提要|摘要|大纲|提纲|小传|人物表|详情|作品页|书籍页|版权页|封底|资料卡)/u.test(key)
    && !/^(?:官方|作品|小说|内容|剧情|故事|平台|作者)(?:简介|介绍|梗概|详情|大纲)$/u.test(key);
  if (!numbered && !section) invalid();
  return note;
}

// Reject bare genre lists even if punctuation or repeated tags made them long.
const onlyTags = /^(?:年代|现代|都市|古代|古言|现言|言情|种田|重生|穿越|穿书|甜宠|逆袭|萌宝|锦鲤|打猎|糙汉|军官|肥妻|宠妻|系统|空间|美食|霸总|团宠|寻亲|爽文|女频|男频)+$/u;
function pairSide(side) {
  if (side?.read === true) {
    fields(side, ['read', 'version', 'chapters']);
    return {read: true, version: pairNote(side.version, 128), chapters: pairNote(side.chapters, 200)};
  }
  fields(side, ['read', 'source', 'setting', 'plot']);
  if (side.read !== false) invalid();
  const source = comparisonSource(side.source);
  const setting = pairNote(side.setting), plot = pairNote(side.plot);
  const keys = [setting, plot].map(comparisonKey);
  if (new Set([...keys, comparisonKey(source)]).size !== 3
    || keys.some(key => !/\p{L}/u.test(key) || /^(.)\1*$/u.test(key) || onlyTags.test(key)
      || topics.some(topic => comparisonKey(topic) === key))) invalid();
  return {read: false, source, setting, plot};
}

/**
 * Each side independently cites read chapters or sourced character and plot facts.
 * @param {object} raw Publisher's two evidence records and seven comparison notes.
 * @returns {object} Short notes and locators, preserving each side's actual reading status.
 */
export function comparison(raw) {
  const aspects = ['relationship', 'conflict', 'turn', 'emotion', 'difference', 'angle', 'market'];
  fields(raw, [...aspects, 'candidate', 'original']);
  const result = {candidate: pairSide(raw.candidate), original: pairSide(raw.original)};
  for (const key of aspects) result[key] = pairNote(raw[key]);
  return result;
}

/**
 * Derive exact reader and length bands before display rounding.
 * @param {object} book Current book with its last known reader count.
 * @returns {object} Additional display fields.
 */
export function bands(book) {
  const {readers, words} = book;
  return {
    readerBand: readers == null ? 'unknown' : readers < 10_000 ? 'low' : readers < 50_000 ? 'mid' : 'high',
    length: words == null ? 'unknown' : words <= 70_000 ? 'short' : 'long',
    previewGap: book.kind === 'preview' && words != null ? Math.max(0, 300_000 - words) : null,
  };
}

function pickedBand(count) {
  return count == null ? 'unknown' : count === 0 ? 'zero' : count < 5 ? 'few' : 'many';
}

function progressMatches(book, progress) {
  if (progress === 'adapting') return book.adapting > 0;
  if (progress === 'listed') return book.listed > 0;
  if (progress === 'unlisted') return book.listed === 0;
  return book.listed == null;
}

function rank(book) {
  return book.listed == null ? 2 : book.listed === 0 ? 0 : 1;
}

function order(a, b) {
  return rank(a) - rank(b) || (b.readers ?? b.readerEstimate ?? -1) - (a.readers ?? a.readerEstimate ?? -1)
    || (a.bookId < b.bookId ? -1 : a.bookId > b.bookId ? 1 : 0);
}

const categories = {
  kind: [...kinds, 'oldLive'], topic: [...topics, 'unknown'], tier: [...tiers, 'unknown'],
  readers: ['low', 'mid', 'high', 'unknown'], length: ['short', 'long', 'unknown'],
  picked: ['zero', 'few', 'many', 'unknown'], progress: ['adapting', 'listed', 'unlisted', 'unknown'],
  seasonGap: [true, false], hasPair: [true, false], sort: ['', 'readers'],
};

/**
 * Filter and order already scoped books for selection or reserve. No pagination or batch default applies here.
 * @param {object[]} books Current book projections with confirmed pairs if searching by original.
 * @param {object} [args] Optional field filters, combined by intersection.
 * @param {Function} [oldLive] Public views check visible editions. Raw imports retain their source category.
 * @returns {object[]} Newly sorted array, with unknown listings last.
 */
export function filterCatalogBooks(books, args = {}, oldLive = book => book.oldLive) {
  for (const [field, choices] of Object.entries(categories)) {
    if (args[field] !== undefined) choice(args[field], choices);
  }
  const q = args.q === undefined || args.q === '' ? '' : label(args.q, 200).toLowerCase();
  const words = titleKey(q);
  const match = book => book.bookId?.includes(q) || (book.title && titleKey(book.title.toLowerCase()).includes(words))
    || book.author?.toLowerCase().includes(q);
  return books.filter(book => {
    if (args.kind && !(args.kind === 'oldLive' ? oldLive(book) : book.kind === args.kind)) return false;
    if (args.topic && (book.topic ?? 'unknown') !== args.topic) return false;
    if (args.tier && (book.tier ?? 'unknown') !== args.tier) return false;
    if (args.readers && book.readerBand !== args.readers) return false;
    if (args.length && book.length !== args.length) return false;
    if (args.picked && pickedBand(book.picked) !== args.picked) return false;
    if (args.progress && !progressMatches(book, args.progress)) return false;
    if (args.seasonGap !== undefined && book.seasonGap !== args.seasonGap) return false;
    if (args.hasPair !== undefined && book.hasPair !== args.hasPair) return false;
    return !q || match(book) || (book.pairs ?? []).some(pair => match(pair.original));
  }).sort(args.sort === 'readers' ? (a, b) => (b.readers ?? b.readerEstimate ?? -1) - (a.readers ?? a.readerEstimate ?? -1) || order(a, b) : order);
}

/**
 * Validate selection-specific query options at the JSON entry point.
 * @param {object} args Query fields from a console or tool request.
 * @returns {object} Range, book number filter and validated page bounds.
 */
export function listOptions(args) {
  fields(args, ['scope', 'batch', 'bookId', 'bookIds', 'offset', 'limit', 'q', ...Object.keys(categories)]);
  if (args.bookId !== undefined && args.bookIds !== undefined) invalid();
  if (args.bookIds !== undefined && !Array.isArray(args.bookIds)) invalid();
  const ids = args.bookId !== undefined ? [platformId(args.bookId)] : args.bookIds?.map(platformId);
  const scope = args.scope === undefined
    ? ['reference', 'excluded'].includes(args.kind) ? args.kind : 'current'
    : choice(args.scope, ['current', 'all', 'reference', 'excluded']);
  return {
    ids: ids ? new Set(ids) : null, scope, batch: args.batch === undefined ? null : label(args.batch),
    offset: args.offset === undefined ? 0 : integer(args.offset),
    limit: args.limit === undefined ? 100 : integer(args.limit, 1, 500),
  };
}
