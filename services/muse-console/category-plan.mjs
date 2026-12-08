/**
 * 风格 for the scripts that have none (owner 12-07: 「现在管理台里的那些全部都仿真人」): every one of them is an AI 剧, the
 * style we make them in. A read-only plan, then the same plan written as the owner's decision. Nothing is read off the
 * original drama: a Hongguo 真人剧 that was remade with AI is an AI 剧 here.
 *
 * A script that already has a 风格 (set by anyone) or whose 风格 a person cleared (`script_tag_locks`) is left out.
 */
import {fillCategory} from './script-origins.mjs';

/** What the plan gives, and why; shown on the card and in the plan. */
export const PLAN_VALUE='ai';
export const PLAN_BASIS='主人 12-07：现在管理台里的全部都是仿真人';

/**
 * Plan 风格 for every script that has none. Reads only.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {{rows:{id:number,title:string,kind:string|null,value:string}[],counts:{total:number,has:number,locked:number,planned:number}}} What would be written, and the totals: all scripts, those with a 风格, those a person cleared, those to write.
 */
export function planCategories(db){
 const scripts=db.prepare('SELECT id,title,kind FROM scripts ORDER BY id').all();
 const tagged=new Set(db.prepare("SELECT script_id FROM script_tags WHERE kind='category'").all().map(row=>row.script_id));
 const locked=new Set(db.prepare("SELECT script_id FROM script_tag_locks WHERE kind='category'").all().map(row=>row.script_id));
 const rows=scripts.filter(script=>!tagged.has(script.id)&&!locked.has(script.id)).map(script=>({id:script.id,title:script.title,kind:script.kind,value:PLAN_VALUE}));
 return {rows,counts:{total:scripts.length,has:tagged.size,locked:[...locked].filter(id=>!tagged.has(id)).length,planned:rows.length}};
}

/**
 * Write a plan as the owner's decision, each through the same rule as one write (a 风格 someone set meanwhile is kept).
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{rows:{id:number,value:string}[],actor:string,now:number}} input The rows of `planCategories`, who confirmed it, and the time.
 * @returns {{written:number,kept:number}} How many were written and how many met a 风格 set in the meantime.
 */
export function applyCategoryPlan(db,{rows,actor,now}){
 let written=0;
 for(const row of rows)if(fillCategory(db,{id:row.id,value:row.value,actor,action:'decide',lock:true,now}))written++;
 return {written,kept:rows.length-written};
}
