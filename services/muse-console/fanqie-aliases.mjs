/** Original titles vouched for by a novel ID or a verified video link, never a search hit. */
import {evidenceNote} from './fanqie-catalog-rules.mjs';
import {isDramaEdition} from './fanqie-editions-facts.mjs';

/**
 * @param {string} value Search text or original title.
 * @returns {string} Comparable title. Keep digits as strings, including leading zeroes.
 */
export function normalizeBookQuery(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
}

function clean(value) {
  try {
    const title=evidenceNote(value,200);
    return normalizeBookQuery(title) && !/^[0-9]+$/.test(normalizeBookQuery(title)) ? title : '';
  } catch (error) {
    if (error.code==='invalid_catalog_input') return '';
    throw error;
  }
}

// Reader-only replicas can predate the first console startup with the alias table.
function installed(db) {
  return db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fanqie_original_aliases'").get();
}

/**
 * @param {object} ctx Console reader.
 * @returns {number} Append-only change cursor, independent of edition counts.
 */
export function aliasVersion(ctx) {
  return installed(ctx.state) ? ctx.state.prepare('SELECT COALESCE(MAX(rowid),0) AS revision FROM fanqie_original_aliases').get().revision : 0;
}

/**
 * @param {object} ctx One authorized request, never cached across readers or calls.
 * @returns {Map<string,object[]>} Same-book observations indexed for title search and exam filtering.
 */
export function aliasIndex(ctx) {
  const index=new Map();
  if (!installed(ctx.state)) return index;
  for (const row of ctx.state.prepare('SELECT book_id,alias,observed_at FROM fanqie_original_aliases ORDER BY rowid DESC').iterate()) {
    if (!index.has(row.book_id)) index.set(row.book_id,[]);
    index.get(row.book_id).push(row);
  }
  return index;
}

function archivedTitle(archive,id,end) {
  const c=archive?.chronicle, p=c?.proofs?.[id];
  if (!p?.linkedTitle || p.checked!==true || p.book!==id || p.owner!=='番茄小说' || p.reasons?.length!==0 ||
      p.batch!==c.current || archive.daily?.holds?.[id] || !Array.isArray(p.dramas) || !p.hg ||
      p.hg!==p.dramas.length || new Set(p.dramas).size!==p.hg) return;
  const issue=c.events[p.batch];
  if (issue?.idx!==p.batch || !(Date.parse(issue.date+'T'+issue.time+'+08:00')<=end)) return;
  const b=archive.shelf.find(entry=>entry.key===id);
  if (!b || b.mismatch || b.excl || b.hg!==p.hg || p.rights!==b.ip || b.dr?.length!==p.hg ||
      ![b.choice,b.shoot,b.on].every((n,i)=>Number.isSafeInteger(n)&&n===p.copyright?.[i]) ||
      !p.dramas.every(key=>typeof key==='string' && /^\d+$/.test(key) && b.dr.some(d=>d.id===key &&
        isDramaEdition({...d,bookId:id,dramaId:key,format:d.form},id)))) return;
  return p.linkedTitle;
}

/**
 * @param {object} ctx Request with already filtered catalog access.
 * @param {object} book Visible novel with an exact string ID.
 * @param {string} [throughDay] Last Beijing day visible to a historical reader.
 * @returns {string[]} Distinct public alternate names, with the primary title omitted.
 */
export function bookAliases(ctx,book,throughDay) {
  const id=book?.bookId;
  if (typeof id!=='string' || !/^\d+$/.test(id) || ctx.fanqieArchiveBlocked?.has(id) ||
      ctx.fanqieVisible?.(book)===false) return [];
  const end=Math.min(ctx.now,throughDay?Date.parse(throughDay+'T23:59:59.999+08:00'):ctx.now);
  const seen=new Set([normalizeBookQuery(book.title??'')]),result=[];
  function include(value) {
    if (!value) return;
    const title=clean(value), key=normalizeBookQuery(title);
    if (!key || seen.has(key) || ctx.fanqieVisible?.({bookId:id,title})===false) return;
    seen.add(key);
    result.push(title);
  }
  const rows=ctx.fanqieAliasIndex ? ctx.fanqieAliasIndex.get(id) : installed(ctx.state) ?
    ctx.state.prepare('SELECT alias,observed_at FROM fanqie_original_aliases WHERE book_id=? ORDER BY rowid DESC').all(id) : [];
  for (const row of rows??[]) if (row.observed_at<=end) include(row.alias);
  include(archivedTitle(ctx.fanqieArchive,id,end));
  return result;
}

/**
 * Store only a same-ID novel detail or the original field of a video accepted in this transaction.
 * @param {object} ctx Rechecked writer, inside the enclosing edition transaction.
 * @param {object} book Registered book from that transaction.
 * @param {object[]} evidence Private worker observations, never submitted form data.
 * @param {object[]} items Accepted video facts for this attempt.
 * @returns {boolean} Whether a new title was observed. Never updates production eligibility.
 */
export function recordBookAliases(ctx,book,evidence,items) {
  if (!Array.isArray(evidence) || ctx.hasExam || ctx.fanqieVisible?.(book)===false) return false;
  const {bookId}=book;
  const insert=ctx.state.prepare('INSERT OR IGNORE INTO fanqie_original_aliases (book_id,alias,normalized,source,drama_id,observed_at) VALUES (?,?,?,?,?,?)');
  let changed=false;
  for (const fact of evidence) {
    if (fact?.bookId!==bookId) continue;
    if (fact.source==='drama') {
      if (!items.some(item=>item.dramaId===fact.dramaId && isDramaEdition(item,bookId))) continue;
    } else if (fact.source!=='novel'||fact.dramaId!=null) continue;
    const title=clean(fact.title), key=normalizeBookQuery(title);
    if (!key || key===normalizeBookQuery(book.title) || ctx.fanqieVisible?.({bookId,title})===false) continue;
    if (insert.run(bookId,title,key,fact.source,fact.dramaId??null,ctx.now).changes) changed=true;
  }
  return changed;
}
