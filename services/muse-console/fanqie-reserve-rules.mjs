/**
 * Fanqie adaptation ranges, declared progress and delivered coverage. Episode numbers belong to
 * the script, chapters to the chosen novel. Neither a progress override nor a read range fills gaps.
 */
import {reject} from './fanqie-catalog-rules.mjs';

const EPISODES = 2000;
const CHAPTERS = 1_000_000;

/**
 * Require only the named JSON fields. Callers validate required values separately.
 * @param {object} args Submitted record.
 * @param {string[]} allowed Accepted keys.
 * @returns {void} Rejects unexpected input before writing.
 */
export function reserveFields(args, allowed) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => !allowed.includes(key))) {
    reject('invalid_reserve_input', '请核对储备操作的参数。');
  }
}

function within(n, min, max) {
  return Number.isSafeInteger(n) && n >= min && n <= max;
}

/**
 * Compute the first unfilled order and every gap up to the agreed or highest submitted episode.
 * @param {object} task Stored progress with ordered episode numbers and the latest scope.
 * @returns {{missingEpisodes:number[],nextEpisode:number|null}} Completed books have no next episode.
 */
export function coverage(task) {
  const last = task.episodes.at(-1) ?? 0;
  const end = task.scope?.toEpisode ?? last;
  const delivered = new Set(task.episodes);
  const missingEpisodes = [];
  for (let n = 1; n <= end; n++) if (!delivered.has(n)) missingEpisodes.push(n);
  const next = missingEpisodes[0] ?? last + 1;
  return {missingEpisodes, nextEpisode: task.status === 'completed' || next > EPISODES ? null : next};
}

/**
 * An inferred short assignment cannot grant permission to adapt an entire reclassified long work.
 * @param {object} task Stored assignment.
 * @param {object} book Current selected work.
 * @returns {boolean} Whether to ask for an explicit scope before further writing.
 */
export function scopeChanged(task, book) {
  return task.status === 'writing' && task.scopeDefaulted === true && !within(book.words, 1, 70_000);
}

/**
 * Accumulate the highest chapter seen in each edition of a single book. A later declaration
 * can cover a smaller range without shrinking the minimum possible length of that edition.
 * @param {object} task Stored book task or its in-process projection.
 * @param {object[]} [prior] Earlier audit facts for records saved before edition bounds were retained.
 * @returns {Map<string,number>} Edition to highest acknowledged chapter, independent of gaps and completion.
 */
export function chapterBounds(task, prior = []) {
  const bounds = new Map(task.chapterBounds);
  function observe(version, chapter) {
    if (typeof version === 'string' && within(chapter, 1, CHAPTERS)) {
      bounds.set(version, Math.max(bounds.get(version) ?? 0, chapter));
    }
  }
  for (const row of [...prior, task]) {
    observe(row.reportedReading?.sourceVersion, row.reportedReading?.chapterTo);
    observe(row.sourceVersion, row.chapterTo);
    observe(row.sourceVersion, row.adaptedChapters?.at(-1)?.[1]);
  }
  return bounds;
}
