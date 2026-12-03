/**
 * Data of the 额度 page: the gateway's money ledger (`/api/muse/credit/*`) read with the viewer's own session, arranged as
 * 公司 → 部门 → 组 → 人. The gateway already limits every answer to the viewer's reach, so the tree holds only what they
 * may see; this file adds names, the per-service split, the days a person's money lasts and which moves the viewer may make.
 * Amounts are fen.
 */
import {spentQuery,spentByAccount,whoFor} from './spent.mjs';
import {SPEND_RANGES,spanOf} from './views.mjs';

const DAY=86_400_000;
/** Paid services in the ledger, in the order the page lists them. */
export const SERVICES=Object.freeze([['chat','语言模型'],['image','生图'],['video','视频'],['upscale','转高清'],['erase','去字幕'],['asr','转写'],['search','搜索']]);
/**
 * The unit each paid service is counted in, by ledger kind: the fields of a charge's `units` that add up to it, the word
 * after the number, and what to divide by (ASR is counted in seconds and shown in minutes). A kind that is not listed here
 * still shows, under its raw kind and counted in calls; a new service is one line here and one in `SERVICES`.
 */
export const UNITS=Object.freeze({chat:{fields:['input','output'],word:'tokens'},image:{fields:['images'],word:'张'},video:{fields:['seconds'],word:'秒'},upscale:{fields:['seconds'],word:'秒'},
 erase:{fields:['seconds'],word:'秒'},asr:{fields:['seconds'],word:'分钟',per:60},search:{fields:['searches'],word:'次'}});
/** @param {string} kind Ledger charge kind. @returns {string} Its name on the page. */
export const serviceName=kind=>SERVICES.find(([id])=>id===kind)?.[1]??kind;

export const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/,WALLET=/^(company|[dgp]:[A-Za-z0-9_.:-]{1,96})$/;
/** Whether `text` is a wallet id the gateway knows the shape of. @param {unknown} text Candidate. @returns {boolean} Whether it is. */
export const walletId=text=>typeof text==='string'&&WALLET.test(text);

/**
 * An amount typed in 元 as fen.
 * @param {unknown} text Text such as `1000` or `12.5` (at most two decimals, at most nine digits before them).
 * @returns {number|null} Positive whole fen, or null.
 */
export function fenOfYuan(text){
 const value=String(text??'').trim();
 if(!/^\d{1,9}(\.\d{1,2})?$/.test(value))return null;
 const fen=Math.round(Number(value)*100);
 return fen>0&&fen<=100_000_000?fen:null;
}

const failure=result=>{throw Object.assign(Error(result.body?.reason??'额度服务没有回答，请稍后再试'),{status:result.status,reason:true});};
export const taken=async(read,path)=>{const result=await read(path);if(result.status!==200)failure(result);return result.body;};

/**
 * The tree of the wallets the viewer may see. A parent the viewer cannot see is left out and its children move up.
 * A 停用 account stays out of the tree unless `showRetired` asks for it; its wallet and history are untouched.
 * @param {Array<object>} items Answer of `/wallets`: `{id, kind, received_fen, given_fen, spent_fen, held_fen, left_fen, name?, group?, dept?}`.
 * @param {{deptName:(id:string)=>string,nameOf:(account:string)=>string,retired?:Set<string>|null,showRetired?:boolean}} names Department and person names, the 停用 accounts and whether to show them.
 * @returns {Array<object>} Rows in display order: `{id, kind, label, account?, depth, wallet, group?, dept?}`.
 */
export function buildTree(items,{deptName,nameOf,retired=null,showRetired=false}){
 items=items.map(item=>item.id.startsWith('p:')?{...item,group:walletLink('g',item.group),dept:walletLink('d',item.dept)}:item);
 const byId=new Map(items.map(item=>[item.id,item]));
 const people=items.filter(item=>item.id.startsWith('p:')&&(showRetired||!retired?.has(item.id.slice(2))));
 const person=id=>byId.get('p:'+id);
 const label=item=>{
  if(item.id==='company')return '公司';
  if(item.id.startsWith('d:'))return item.name||deptName(item.id.slice(2));
  if(item.id.startsWith('g:'))return (person(item.id.slice(2))?.name||nameOf(item.id.slice(2)))+' 组';
  return item.name||nameOf(item.id.slice(2));
 };
 const row=(item,depth,extra={})=>({id:item.id,kind:item.id==='company'?'company':item.id[0]==='d'?'dept':item.id[0]==='g'?'group':'person',label:label(item),depth,
  wallet:{given:item.given_fen,spent:item.spent_fen,held:item.held_fen,left:item.left_fen,received:item.received_fen},...extra});
 const byLabel=(a,b)=>a.label.localeCompare(b.label,'zh-CN');
 const out=[];
 const company=byId.get('company');
 const base=company?1:0;
 if(company)out.push(row(company,0));
 const groupsOf=dept=>items.filter(item=>item.id.startsWith('g:')&&(person(item.id.slice(2))?.dept??null)===dept);
 const peopleOf=(group,dept)=>people.filter(item=>(item.group??null)===group&&(group!==null||(item.dept??null)===dept));
 const addGroup=(item,depth,dept)=>{
  const lead=item.id.slice(2);
  out.push(row(item,depth,{lead,dept}));
  for(const member of peopleOf(item.id,dept).sort((a,b)=>(b.id==='p:'+lead)-(a.id==='p:'+lead)||label(a).localeCompare(label(b),'zh-CN')))
   out.push(row(member,depth+1,{account:member.id.slice(2),group:item.id,dept}));
 };
 const depts=new Set([...items.filter(item=>item.id.startsWith('d:')).map(item=>item.id),...items.filter(item=>item.dept).map(item=>item.dept)]);
 const known=[...depts].map(id=>byId.get(id)??{id,placeholder:true}).sort(byLabelOf(label));
 for(const dept of known){
  const visible=!dept.placeholder;
  // A department wallet nobody belongs to any more and with nothing left only recorded money passing through (the opening
  // grants of 12-01 went through the city before the 部门 rule): it stays in the ledger and out of the tree.
  if(visible&&!dept.left_fen&&!groupsOf(dept.id).length&&!peopleOf(null,dept.id).length)continue;
  if(visible)out.push(row(dept,base,{dept:dept.id}));
  const depth=base+(visible?1:0);
  for(const group of groupsOf(dept.id).sort(byLabelOf(label)))addGroup(group,depth,dept.id);
  for(const member of peopleOf(null,dept.id).sort(byLabelOf(label)))out.push(row(member,depth,{account:member.id.slice(2),group:null,dept:dept.id}));
 }
 // Groups and people with no department known.
 for(const group of groupsOf(null).sort(byLabelOf(label)))addGroup(group,base,null);
 for(const member of peopleOf(null,null).sort(byLabelOf(label)))out.push(row(member,base,{account:member.id.slice(2),group:null,dept:null}));
 // A person whose group or department wallet the viewer cannot see (a member sees only their own wallet) still shows, at the top level.
 const shown=new Set(out.map(item=>item.id));
 for(const member of people.filter(item=>!shown.has(item.id)).sort(byLabelOf(label)))out.push(row(member,base,{account:member.id.slice(2),group:member.group??null,dept:member.dept??null}));
 return out;
}
const byLabelOf=label=>(a,b)=>label(a).localeCompare(label(b),'zh-CN');
const walletLink=(kind,id)=>id?(id.startsWith(kind+':')?id:kind+':'+id):null;

/**
 * The moves the viewer may make on a row. The gateway decides in the end; this only decides which buttons to offer.
 * 加额度 comes from the company for the owner and administrators (the gateway books it through the receiver's department)
 * and from the viewer's own department or group wallet otherwise; 收回 goes back to the pool above.
 * @param {object} row Tree row.
 * @param {{admin:boolean,wallets:Set<string>}} viewer Whether the viewer is the owner or an administrator, and the department and group wallets they head.
 * @returns {{give:{from:string,to:string},take:{from:string,to:string}}|null} The two moves, or null when the viewer has none here.
 */
export function movesFor(row,{admin,wallets}){
 if(row.kind==='company')return null;
 const up=row.kind==='dept'?'company':row.dept?row.dept:'company';
 if(admin)return {give:{from:'company',to:row.id},take:{from:row.id,to:up}};
 let source=null;
 if(row.kind==='person')source=row.group&&wallets.has(row.group)?row.group:row.dept&&wallets.has(row.dept)?row.dept:null;
 else if(row.kind==='group')source=row.dept&&wallets.has(row.dept)?row.dept:null;
 return source?{give:{from:source,to:row.id},take:{from:row.id,to:source}}:null;
}

/**
 * Department names come from the organization's list and from the paths of its members (a first-level department may be only in the paths).
 * @param {{members?:object[],departmentOptions:Array<[string,string]>}} names Directory.
 * @returns {(id:string)=>string} Name of a department id (the id itself when unknown).
 */
export function deptNameOf(names){
 const deptNames=new Map((names.members??[]).flatMap(member=>(member.departmentPaths??[]).flat().map(node=>[node.id,node.name])));
 for(const [id,name] of names.departmentOptions)deptNames.set(id,name);
 return id=>String(deptNames.get(id)??id).split(' / ').at(-1);
}

/**
 * Everything the 额度 page shows.
 * @param {{read:(path:string)=>Promise<{status:number,body:any}>,params:URLSearchParams,names:{nameOf:(id:string)=>string,departmentOptions:Array<[string,string]>,members?:object[]},viewer:{id:string,admin:boolean},now:number}} input Gateway read as the viewer, the query (`who` an account, `wallet` a department or group wallet), names, the viewer and the time.
 * @returns {Promise<object>} `{mode, rows, splits, focus, error?}`; `error` is a Chinese sentence when the ledger could not be read.
 */
export async function creditData({read,params,names,viewer,now}){
 const deptName=deptNameOf(names);
 let wallets;
 try{wallets=await taken(read,'/api/muse/credit/wallets');}
 catch(error){if(error.reason||error.status===502)return {mode:null,rows:[],splits:new Map(),focus:null,error:error.reason?error.message:'额度服务连不上，请稍后再试'};throw error;}
 const items=wallets.items??[];
 // A 停用 account stays out of the list and out of the tree's name lookups until the 已停用 filter asks for it.
 const retired=new Set((names.members??[]).filter(member=>member.disabled).map(member=>member.id));
 const showRetired=params.get('state')==='disabled';
 const rows=buildTree(items,{deptName,nameOf:names.nameOf,retired,showRetired});
 const owned=new Set(items.filter(item=>/^[dg]:/.test(item.id)).map(item=>item.id));
 const to=now+1;
 const quiet=async path=>{try{return await taken(read,path);}catch{return null;}};
 // The range the 已花 columns and their service split cover: the same switch the 用量 page offers, this month by
 // default. `剩` stays the wallet's whole balance, because it is a balance and not a window's total.
 const range=SPEND_RANGES.some(item=>item.id===params.get('range'))?params.get('range'):'month',span=spanOf(range,now);
 const pools=rows.filter(item=>item.kind!=='person').slice(0,60);
 const [week,...pooled]=await Promise.all([
  quiet('/api/muse/credit/summary?by=account&who=all&from='+(now-7*DAY)+'&to='+to),
  ...pools.map(item=>quiet('/api/muse/credit/summary?by=kind&who='+encodeURIComponent(whoFor(item))+'&from='+span.from+'&to='+span.to)),
 ]);
 const splits=new Map(pools.map((item,at)=>[item.id,(pooled[at]?.rows??[]).filter(entry=>entry.fen>0).map(entry=>({kind:entry.key,fen:entry.fen}))]));
 // Every row's 已花 is this window's settled money from the one query the 用量 page's 合计 uses: same window, same
 // identity range, same rounding. A person's comes from the account map (which also carries corrections); a pool's
 // from `spentQuery`, because a pool wallet records no spent of its own and reading it would print ¥0 for the company
 // while its members spent money.
 const byAccount=await spentByAccount(read,span).catch(()=>null);
 const spendOfRow=new Map();
 await Promise.all(rows.filter(item=>item.kind!=='person').map(async item=>{
  const spent=await spentQuery(read,{who:whoFor(item),from:span.from,to:span.to}).catch(()=>null);
  if(spent)spendOfRow.set(item.id,spent);
 }));
 const weekly=new Map((week?.rows??[]).map(entry=>[entry.key,entry.fen]));
 for(const item of rows)if(item.kind==='person'){
  const fen=weekly.get(item.account)??0;
  item.daysLeft=fen>0&&item.wallet.left!==null?Math.floor(item.wallet.left/(fen/7)):null;
  item.weekFen=fen;
  item.moves=movesFor(item,{admin:viewer.admin,wallets:owned});
 }else item.moves=movesFor(item,{admin:viewer.admin,wallets:owned});
 const who=ACCOUNT.test(params.get('who')??'')?params.get('who'):null,wallet=walletId(params.get('wallet'))&&params.get('wallet')!=='company'?params.get('wallet'):null;
 const focusId=who?'p:'+who:wallet;
 const row=rows.find(item=>item.id===focusId)??null;
 let focus=null;
 if(row)focus=await focusData({read,who,wallet,row,deptName,now,span,to,names});
 else if(who||wallet)focus={id:focusId,who,error:'你不能动这笔钱（只能分你管得着的额度）',transfers:[],kinds:[],models:[],bots:[],days:[],charges:[]};
 for(const item of rows){
  const spent=item.kind==='person'?byAccount?.get(item.account):spendOfRow.get(item.id);
  // Every row carries 已花 and its two lines, a zero window included, so both pages read one field and the two lines
  // always add up to the figure above them.
  item.spentFen=spent?.actual??0;
  item.splitFen={made:spent?.made??0,chat:spent?.chat??0};
 }
 const total=rows.find(item=>item.id==='company')?.spentFen??rows.reduce((sum,item)=>sum+item.spentFen,0);
 // A name search narrows the list to matching people together with the department and group above them; 剩 and 已花
 // stay the whole wallet's figures, and an opened row stays open through `who` / `wallet`.
 const q=(params.get('q')??'').trim().slice(0,50);
 let shown=rows;
 if(q){
  const keep=new Set();
  for(const item of rows)if(item.kind==='person'&&item.label.includes(q)){keep.add(item.id);if(item.group)keep.add(item.group);if(item.dept)keep.add(item.dept);}
  shown=rows.filter(item=>keep.has(item.id));
 }
 return {mode:wallets.mode??null,rows:shown,q,splits,focus,quick:who&&row?.moves?.give?[1000,5000]:[],hasCompany:items.some(item=>item.id==='company'),range,ranges:SPEND_RANGES,span,total,retired:showRetired,retiredCount:retired.size};
}

/**
 * Read one authorized person's usage and transfers on demand.
 * @param {{read:(path:string)=>Promise<object>,row:object,now:number}} input Viewer-bound ledger reader, covered person and current time.
 * @returns {Promise<object>} Personal usage and transfer details.
 */
export async function personCreditData({read,row,now}){
 return focusData({read,who:row.account,row,now,span:{from:now-399*DAY,to:now+1},to:now+1});
}

async function focusData({read,who,wallet,row,deptName,now,span,to,names}){
 const id=who?'p:'+who:wallet;
 const detail={id,who,wallet,row,label:row?.label??(who?names?.nameOf?.(who)??who:id),error:null};
 const quiet=async path=>{try{return await taken(read,path);}catch(error){detail.error??=error.reason?error.message:'额度服务连不上，请稍后再试';return null;}};
 const q=encodeURIComponent;
 const summary=by=>quiet('/api/muse/credit/summary?by='+by+'&who='+q(who)+'&from='+span.from+'&to='+span.to);
 const [transfers,kinds,models,bots,days,charges]=await Promise.all([
  quiet('/api/muse/credit/transfers?wallet='+q(id)+'&limit=30'),
  who?summary('kind'):null,who?summary('model'):null,who?summary('bot'):null,
  who?quiet('/api/muse/credit/summary?by=day&who='+q(who)+'&from='+(now-14*DAY)+'&to='+to):null,
  who?quiet('/api/muse/credit/charges?who='+q(who)+'&limit=30'):null,
 ]);
 return {...detail,transfers:transfers?.items??[],kinds:kinds?.rows??[],models:models?.rows??[],bots:bots?.rows??[],days:days?.rows??[],charges:charges?.items??[]};
}
