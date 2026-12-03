/** The console's 对照考试名单 as the 剧壳 connector applies it (services/muse-console/exams.mjs writes the file).
 *
 * While a drama is under exam, every Muse account may still find it in 剧壳's search, marked and without its synopsis, but
 * may not list or link its script files, so neither the desktop nor a cloud Bot can download the original whatever its
 * version. The file groups the held 剧壳 ids and titles (in the console's `dramaKey` form) by the sentence their entry tells
 * Muse; open 学习 entries and the scripts an entry gives are already left out. Without the file nothing is held.
 */
import {titleKey} from './shell-import.mjs';

const SHELL_ID=/^[A-Za-z0-9_-]{1,64}$/,CONTROL=/[\u0000-\u001f\u007f]/;
/** Most groups, and most 剧壳 ids and names across them, the file may list. */
const MAX_GROUPS=100,MAX_MARKS=20000;

/** Validate the console's exam file: `{version:1, generated_at, holds:[{note, shells:[剧壳 ids], names:[drama keys]}]}`.
 * @param {any} value Parsed JSON.
 * @returns {{generatedAt:number,shells:Map<string,string>,names:Map<string,string>}} The sentence for each held 剧壳 id and
 *  name; a mark listed under two sentences keeps the first.
 */
export function parseExamList(value){
 if(value?.version!==1||!Number.isSafeInteger(value.generated_at)||!Array.isArray(value.holds)||value.holds.length>MAX_GROUPS)throw Error('invalid exam list');
 const shells=new Map(),names=new Map();let marks=0;
 const add=(map,items,note,check)=>{
  if(!Array.isArray(items)||(marks+=items.length)>MAX_MARKS||items.some(item=>typeof item!=='string'||!check(item)))throw Error('invalid exam list');
  for(const item of items)if(!map.has(item))map.set(item,note);
 };
 for(const group of value.holds){
  const note=group?.note;
  if(typeof note!=='string'||note.length<1||note.length>200||CONTROL.test(note))throw Error('invalid exam list');
  add(shells,group.shells,note,item=>SHELL_ID.test(item));add(names,group.names,note,item=>item.length>=1&&item.length<=100);
 }
 return {generatedAt:value.generated_at,shells,names};
}

/** What the 剧壳 connector holds now; the same for every account, since the cloud Bots run under the owner's.
 * @param {ReturnType<typeof parseExamList>|undefined} list Current list, or undefined when there is none.
 * @returns {{shell:(id:string|number)=>string|null,name:(title:string|null|undefined)=>string|null}|null} The sentence for a
 *  drama held by its 剧壳 id and by its title, null when it is not; null when nothing is held, so no title needs to be looked up.
 */
export function examFor(list){
 if(!list||(!list.shells.size&&!list.names.size))return null;
 return {shell:id=>list.shells.get(String(id))??null,name:title=>{const key=typeof title==='string'?titleKey(title).slice(0,100):'';return key===''?null:list.names.get(key)??null;}};
}
