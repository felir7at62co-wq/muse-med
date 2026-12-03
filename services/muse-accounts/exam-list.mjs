/** The console's 对照考试名单 as the 剧壳 connector applies it (services/muse-console/exams.mjs writes the file).
 *
 * While a drama is under exam, every Muse account may still find it in 剧壳's search, marked and without its synopsis, but
 * may not list or link its script files, so neither the desktop nor a cloud Bot can download the original whatever its
 * version. The file groups the held 剧壳 ids and titles (in the console's `dramaKey` form) by the sentence their entry tells
 * Muse; open 学习 entries and the scripts an entry gives are already left out. Without the file nothing is held.
 *
 * `grader_bots`, when the file has it, names the DS Bot ids of the grading Bots (阅卷 Bot), which read the originals: a call
 * whose `x-muse-bot-id` label (credit-labels.mjs) is one of them is not held. The Muse desktop host sets that label from the
 * Bot whose session made the call, never from what the model wrote; anything holding the account's sign-in could send it, so
 * it is trusted as far as the signed-in host is. Without the field every call is held alike.
 */
import {titleKey} from './shell-import.mjs';

const SHELL_ID=/^[A-Za-z0-9_-]{1,64}$/,CONTROL=/[\u0000-\u001f\u007f]/;
// A DS Bot id as `x-muse-bot-id` carries it (credit-labels.mjs).
const BOT_ID=/^[A-Za-z0-9_.:-]{1,64}$/;
/** Most groups, and most 剧壳 ids and names across them, the file may list; most grading Bots. */
const MAX_GROUPS=100,MAX_MARKS=20000,MAX_GRADERS=50;

/** Validate the console's exam file: `{version:1, generated_at, holds:[{note, shells:[剧壳 ids], names:[drama keys]}],
 *  grader_bots?:[DS Bot ids]}`.
 * @param {any} value Parsed JSON.
 * @returns {{generatedAt:number,shells:Map<string,string>,names:Map<string,string>,graders:Set<string>}} The sentence for each
 *  held 剧壳 id and name (a mark listed under two sentences keeps the first), and the grading Bots (empty without the field).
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
 const graders=value.grader_bots??[];
 if(!Array.isArray(graders)||graders.length>MAX_GRADERS||graders.some(id=>typeof id!=='string'||!BOT_ID.test(id)))throw Error('invalid exam list');
 return {generatedAt:value.generated_at,shells,names,graders:new Set(graders)};
}

/** What the 剧壳 connector holds now for one call; the same for every account, since the cloud Bots run under the owner's.
 * @param {ReturnType<typeof parseExamList>|undefined} list Current list, or undefined when there is none.
 * @param {string|null} [bot] The DS Bot id the call's `x-muse-bot-id` label names, null without a valid one.
 * @returns {{shell:(id:string|number)=>string|null,name:(title:string|null|undefined)=>string|null}|null} The sentence for a
 *  drama held by its 剧壳 id and by its title, null when it is not; null when nothing is held or the call is a grading Bot's,
 *  so no title needs to be looked up.
 */
export function examFor(list,bot=null){
 if(!list||(!list.shells.size&&!list.names.size)||(bot!==null&&list.graders.has(bot)))return null;
 return {shell:id=>list.shells.get(String(id))??null,name:title=>{const key=typeof title==='string'?titleKey(title).slice(0,100):'';return key===''?null:list.names.get(key)??null;}};
}
