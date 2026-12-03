/** The console's 对照考试名单 as the 剧壳 connector applies it (services/muse-console/exams.mjs writes the file).
 *
 * While a drama is under exam, Muse may still find it in 剧壳's search, marked and without its synopsis, but may not list
 * or link its script files, so neither the desktop nor a cloud Bot can download the original whatever its version.
 * A drama is held when its 剧壳 id is listed or its title, in the console's `dramaKey` form, is. The graders the console
 * names are not held. Without the file nothing is held.
 */
import {titleKey} from './shell-import.mjs';

const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/,SHELL_ID=/^[A-Za-z0-9_-]{1,64}$/;
/** Most 剧壳 ids and names the file may list. */
const MAX_MARKS=20000;

/** Validate the console's exam file: `{version:1, generated_at, graders:[accounts], shells:[剧壳 ids], names:[drama keys]}`.
 * @param {any} value Parsed JSON.
 * @returns {{generatedAt:number,graders:Set<string>,shells:Set<string>,names:Set<string>}} The list.
 */
export function parseExamList(value){
 if(value?.version!==1||!Number.isSafeInteger(value.generated_at))throw Error('invalid exam list');
 const list=(items,check)=>{if(!Array.isArray(items)||items.length>MAX_MARKS||items.some(item=>typeof item!=='string'||!check(item)))throw Error('invalid exam list');return new Set(items);};
 return {generatedAt:value.generated_at,graders:list(value.graders??[],item=>ACCOUNT.test(item)),shells:list(value.shells??[],item=>SHELL_ID.test(item)),
  names:list(value.names??[],item=>item.length>=1&&item.length<=100)};
}

/** What the 剧壳 connector keeps from one account now.
 * @param {ReturnType<typeof parseExamList>|undefined} list Current list, or undefined when there is none.
 * @param {string} account Signed-in account.
 * @returns {{shell:(id:string|number)=>boolean,name:(title:string|null|undefined)=>boolean}|null} Whether a drama is held by
 *  its 剧壳 id and by its title; null when nothing is held from this account, so no title needs to be looked up.
 */
export function examFor(list,account){
 if(!list||list.graders.has(account)||(!list.shells.size&&!list.names.size))return null;
 return {shell:id=>list.shells.has(String(id)),name:title=>{const key=typeof title==='string'?titleKey(title).slice(0,100):'';return key!==''&&list.names.has(key);}};
}
