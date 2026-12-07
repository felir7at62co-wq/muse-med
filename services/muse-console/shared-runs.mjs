/**
 * Text one document repeats from others. Every text is folded the one way (NFKC, spaces, punctuation and symbols taken out,
 * lower case); the others are indexed by GRAM-character pieces at every GRAM-th position, and each piece a text shares is
 * extended both ways. Every shared run of `2 * GRAM - 1` characters or more is found; a shorter one may not be.
 * knowledge-pages.mjs uses it for pages that repeat an owner-only page; exam-audit.mjs matches exam originals the same way.
 * @module
 */

/** Piece length: every shared run of `2 * GRAM - 1` characters or more is found. */
export const GRAM=12;
// Places one piece is remembered at; a piece found in more places than this tells little about where a run is from.
const PLACES=16;

/**
 * Fold a text for comparison.
 * @param {unknown} text Text.
 * @returns {string} NFKC, without spaces, punctuation or symbols, lower case.
 */
export function foldText(text){
 return String(text??'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase();
}

/**
 * Index folded texts.
 * @template {{text:string}} T
 * @param {T[]} items Items, each with its folded `text`.
 * @returns {{items:T[],grams:Map<string,Array<[number,number]>>}} The items and, per piece, up to 16 places `[item index, position]`.
 */
export function indexRuns(items){
 const grams=new Map();
 items.forEach((item,index)=>{
  for(let at=0;at+GRAM<=item.text.length;at+=GRAM){const gram=item.text.slice(at,at+GRAM),list=grams.get(gram);if(!list)grams.set(gram,[[index,at]]);else if(list.length<PLACES)list.push([index,at]);}
 });
 return {items,grams};
}

/**
 * The longest run a text shares with each indexed item.
 * @param {string} text Folded text.
 * @param {ReturnType<typeof indexRuns>} index Indexed items.
 * @returns {Map<number,number>} Longest shared run by item index, for each item that shares an indexed piece, in the order
 *  the text first reaches them.
 */
export function sharedRuns(text,index){
 const best=new Map(),covered=new Map();
 for(let at=0;at+GRAM<=text.length;at++){
  for(const [item,from] of index.grams.get(text.slice(at,at+GRAM))??[]){
   // A run is extended as far as it goes both ways, so a later piece on the same diagonal inside it is the same run.
   const diagonal=item+':'+(from-at);
   if((covered.get(diagonal)??-1)>at)continue;
   const other=index.items[item].text;
   let start=0,end=GRAM;
   while(at-start>0&&from-start>0&&text[at-start-1]===other[from-start-1])start++;
   while(at+end<text.length&&from+end<other.length&&text[at+end]===other[from+end])end++;
   covered.set(diagonal,at+end);
   if(start+end>(best.get(item)??0))best.set(item,start+end);
  }
 }
 return best;
}
