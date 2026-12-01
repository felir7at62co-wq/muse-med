/**
 * Who wrote and who handled a feedback entry, as people read it (owner 2026-12-01 「改成显示人名」): the account
 * directory's name with its short 部门 · 组, found by the gateway account id or else by the gateway username. Without a
 * directory entry the username stands in, and a username that looks like a mobile number never shows in full.
 * @module
 */
import {placementOf} from './placement.mjs';

// A mainland mobile number inside a username: three digits, the middle four masked, the last four.
const MOBILE=/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g;

/**
 * A username as it may be shown: a mobile number in it keeps its first three and last four digits.
 * @param {unknown} username Gateway username.
 * @returns {string} The username with any mobile number masked, or '' for a value that is not a string.
 */
export const maskUsername=username=>typeof username==='string'?username.replace(MOBILE,'$1****$2'):'';

/**
 * A reader of people for feedback entries in one request.
 * @param {object} ctx Request context (`names` from the account directory; `placementOf` reads it for 部门 · 组).
 * @returns {{person:(accountId:string|null|undefined,username:unknown)=>{account:string|null,name:string,place:string,title:string},name:(username:unknown)=>string}} `person` for an entry's writer, `name` for a history entry's `by` (a username).
 */
export function feedbackPeople(ctx){
 const placement=placementOf(ctx),known=new Set(ctx.names.members.map(member=>member.id));
 const byUsername=new Map(ctx.names.members.filter(member=>member.username).map(member=>[member.username,member.id]));
 const person=(accountId,username)=>{
  const account=known.has(accountId)?accountId:byUsername.get(username)??null;
  if(!account)return {account:null,name:maskUsername(username)||'—',place:'',title:''};
  const at=placement.of(account);
  return {account,name:maskUsername(ctx.names.nameOf(account)),place:[at.department?.name,at.group?.name].filter(Boolean).join(' · '),title:ctx.names.departmentOf(account)};
 };
 return {person,name:username=>person(null,username).name};
}

/**
 * A feedback entry as the console passes it on: `who` names its writer, each history entry gets `byName`, and the
 * usernames in it have any mobile number masked. The gateway account id stays as it is.
 * @param {ReturnType<typeof feedbackPeople>} people Reader from `feedbackPeople`.
 * @param {object} item The gateway's feedback entry.
 * @returns {object} The entry with names.
 */
export function withPeople(people,item){
 if(!item||typeof item!=='object')return item;
 const who=people.person(item.ownerId,item.username);
 return {...item,username:maskUsername(item.username),who:{name:who.name,place:who.place,title:who.title},
  history:Array.isArray(item.history)?item.history.map(entry=>entry&&typeof entry==='object'?{...entry,by:maskUsername(entry.by),byName:people.name(entry.by)}:entry):item.history};
}
