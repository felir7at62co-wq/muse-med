/**
 * 风格 of a script (owner 12-07): which style we make it in, one of the data board's three 大类 (owner 12-04), not a second
 * list. The ids are the station's (`manju`, `ai`, `real`; `RANK_CATEGORIES` in its `shared/rank.ts`), so the script library,
 * the data board and Muse's `data_station_rank` say the same thing. The names and hints on screen come from the station's
 * `GET /api/rank/options` when the console has read them (`categoryLabels`), else from the defaults below, which are the
 * station's own defaults.
 *
 * A script has at most one 风格, and it is what we make it as, not which 大类 the original drama has on Hongguo: a Hongguo
 * 真人剧 that we remake with AI is an AI 剧 here. So nothing reads it off the original. A hand-in, a transcription
 * folder's description or Muse names it; one that names none takes the configured default (`MUSE_CONSOLE_DEFAULT_CATEGORY`,
 * `ai` since owner 12-07); with no default it stays 未分.
 */

/** The 大类 ids, in the order the pages show them. */
export const CATEGORIES=Object.freeze(['manju','ai','real']);

/** The station's default names and hints (`DEFAULT_RANK_SETTINGS.categories`). */
export const DEFAULT_CATEGORIES=Object.freeze([
 Object.freeze({id:'manju',label:'漫剧',hint:'3D 漫剧'}),
 Object.freeze({id:'ai',label:'AI 剧',hint:'AI 真人短剧'}),
 Object.freeze({id:'real',label:'真人剧',hint:null}),
]);

// Names a person or Muse writes, by id. Muse's own table (`CATEGORIES` in its `cli/commands.ts`) says 漫剧 / 3d漫剧,
// AI剧 / AI 剧 / AI真人短剧 and 真人剧 / 真人; 「AI 仿真人」 is the 形态 the candidate list shows for an AI drama.
const NAMES={manju:['漫剧','3d漫剧'],ai:['ai剧','ai真人短剧','ai仿真人'],real:['真人剧','真人']};
const squeeze=value=>String(value).normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const BY_NAME=new Map(Object.entries(NAMES).flatMap(([id,names])=>[[id,id],...names.map(name=>[name,id])]));

/**
 * The 大类 id a value stands for.
 * @param {unknown} value An id (`manju`, `ai`, `real`) or one of the names Muse and people write.
 * @returns {'manju'|'ai'|'real'|null} The id, or null when the value is none of them.
 */
export function categoryId(value){
 if(typeof value!=='string'||value.length>40)return null;
 return BY_NAME.get(squeeze(value))??null;
}

/**
 * The names and hints the station sends, checked, in the station's order; the defaults for anything it did not send.
 * @param {unknown} categories `categories` of the station's `/api/rank/options`.
 * @returns {{id:'manju'|'ai'|'real',label:string,hint:string|null}[]} All three, each with a name.
 */
export function categoryLabels(categories){
 const sent=new Map(Array.isArray(categories)?categories.filter(item=>item&&typeof item==='object'&&CATEGORIES.includes(item.id)&&typeof item.label==='string'&&item.label.trim()&&item.label.length<=20)
  .map(item=>[item.id,{id:item.id,label:item.label.trim(),hint:typeof item.hint==='string'&&item.hint.length<=40?item.hint:null}]):[]);
 return DEFAULT_CATEGORIES.map(item=>sent.get(item.id)??item);
}
