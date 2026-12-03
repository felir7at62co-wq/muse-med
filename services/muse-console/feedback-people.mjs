/**
 * Who wrote and who handled a feedback entry, as people read it (owner 2026-12-01 「改成显示人名」): the account
 * directory's name with its short 部门 · 组, found by the gateway account id or else by the gateway username. Without a
 * directory entry the username stands in, and a username that looks like a mobile number never shows in full.
 * @module
 */
import {placementOf} from './placement.mjs';
import {fromMuse,museSelfCheck,teamReflection} from './feedback-intake.mjs';
import {whoText,MUSE} from './who.mjs';

// Mainland mobile numbers may include a country code and spaces or hyphens between groups.
const MOBILE=/(?<!\d)((?:(?:\+?86|0086)[ \u00a0\u202f-]?)?1[3-9]\d)[ \u00a0\u202f-]?\d{4}[ \u00a0\u202f-]?(\d{4})(?!\d)/g;

/**
 * An identity label as it may be shown, with the middle four digits of a mobile number masked.
 * @param {unknown} label Gateway username, directory name or placement label.
 * @returns {string} The label with mobile numbers masked, or an empty string for a value that is not a string.
 */
export const maskUsername=label=>typeof label==='string'?label.replace(MOBILE,'$1****$2'):'';

/**
 * A reader of people for feedback entries in one request.
 * @param {object} ctx Request context (`names` from the account directory; `placementOf` reads it for 部门 · 组).
 * @returns {{person:(accountId:string|null|undefined,username:unknown)=>{account:string|null,name:string,place:string,title:string,disabled:boolean},name:(username:unknown)=>string}} `person` for an entry's writer, `name` for a history entry's `by` (a username). A `disabled` flag says the organization copy marks the writer's account 已停用.
 */
export function feedbackPeople(ctx){
 const placement=placementOf(ctx),known=new Set(ctx.names.members.map(member=>member.id));
 const byUsername=new Map(ctx.names.members.filter(member=>member.username).map(member=>[member.username,member.id]));
 const person=(accountId,username)=>{
  const account=known.has(accountId)?accountId:byUsername.get(username)??null;
  if(!account)return {account:null,name:maskUsername(username)||'—',place:'',title:'',disabled:false};
  const at=placement.of(account);
  return {account,name:maskUsername(ctx.names.nameOf(account)),place:[at.department?.name,at.group?.name].filter(Boolean).map(maskUsername).join(' · '),
   title:maskUsername(ctx.names.departmentOf(account)),disabled:ctx.names.isDisabled(account)===true};
 };
 return {person,name:username=>person(null,username).name};
}

/**
 * A feedback entry as the console passes it on: `who` names its writer, each history entry gets `byName`, and the
 * identity fields have mobile numbers masked. The submit step uses the writer's account identity. An entry Muse wrote
 * carries the Bot in `who.bot` (改编主编 for a team reflection, else Muse) and `who.label` reads 「人名 · Bot名」 (who.mjs);
 * a person's own entry has the name alone.
 * @param {ReturnType<typeof feedbackPeople>} people Reader from `feedbackPeople`.
 * @param {object} item The gateway's feedback entry.
 * @returns {object} The entry with names.
 */
export function withPeople(people,item){
 if(!item||typeof item!=='object')return item;
 const who=people.person(item.ownerId,item.username);
 const bot=teamReflection(item)?'改编主编':museSelfCheck(item)||fromMuse(item)?MUSE:null;
 return {...item,username:maskUsername(item.username),who:{name:who.name,place:who.place,title:who.title,disabled:who.disabled,bot,label:whoText(who.name,bot)},
  history:Array.isArray(item.history)?item.history.map((entry,index)=>{
   if(!entry||typeof entry!=='object')return entry;
   const submitted=index===0&&typeof item.createdAt==='string'&&entry.at===item.createdAt&&entry.by===item.username&&entry.status==='new';
   return {...entry,by:maskUsername(entry.by),byName:submitted?who.name:people.name(entry.by)};
  }):item.history};
}
