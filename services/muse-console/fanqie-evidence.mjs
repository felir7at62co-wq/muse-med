/** Visible evidence for a book. Classification standings do not award a hit or confer rights. */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {adxDay} from './fanqie-date.mjs';

function indexFacts() {
  let bytes;
  try {
    bytes=readFileSync(new URL('./fanqie-reference/ranking-facts.json',import.meta.url));
  } catch (error) {
    // Older installations and local tools need not have a private archive.
    if (error.code==='ENOENT') return {index:new Map(),version:'absent'};
    throw error;
  }
  const index=new Map();
  for (const {bookId,title,name,category,position,date,version} of JSON.parse(bytes)) {
    if (typeof bookId!=='string' || !/^[0-9]{1,64}$/.test(bookId) || index.has(bookId) ||
        ![title,name,category,version].every(s=>typeof s==='string' && s.trim() && s.length<=200)
        || !adxDay(date) || !Number.isSafeInteger(position) || position<1) {
      throw new Error('Invalid dated Fanqie ranking observation');
    }
    index.set(bookId,{title,observation:Object.freeze({name,category,position,date,version})});
  }
  return {index,version:createHash('sha256').update(bytes).digest('hex').slice(0,24)};
}

const standings=indexFacts();
/** Opaque version. No private standings or credentials are sent with the revision. */
export const standingVersion=standings.version;

/**
 * Attach only standings for this visible identity on or before the effective Beijing cutoff.
 * A confirmed title alias is admissible. Fuzzy matches never transfer evidence across books.
 * @param {object} book One already authorized book, with visible aliases if any.
 * @param {string} throughDay Inclusive Beijing day for the requested view.
 * @returns {object} Supplementary evidence without changing market classification or admission.
 */
export function selectionEvidence(book,throughDay) {
  const entry=standings.index.get(book.bookId);
  const show=entry && entry.observation.date<=throughDay &&
    (entry.title===book.title || book.aliases?.includes(entry.title));
  return {...(show && {novelRanking:entry.observation}),
    ...(book.kind==='preview' && {copyrightConfirmed:book.verified===true &&
      book.copyright==='番茄小说' && ['精品','潜力','典藏'].includes(book.tier)})};
}
