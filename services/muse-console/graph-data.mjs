/**
 * What 公司图 is drawn from, read for one viewer (graph.mjs builds the graph). Everything comes from data the console
 * already holds or reads: the organization copy and its places, the script library, the task table, the projects and
 * asset cards, the latest list of each platform's default board on the data station, the skill catalog, and the gateway
 * ledger for money, and the knowledge pages the viewer may read that name a record or link another page. Bots (from the ledger's recent charges) and the skill catalog are drawn only when
 * MUSE_CONSOLE_GRAPH_EXTRA names them (`config.graphExtras`); by default they are not read at all (owner 12-02).
 *
 * Money follows the viewer (owner 2026-12-02): administrators read this month's spend for everyone, a lead for their own
 * group only, and a member none at all — for a member the ledger is not asked about money. Bots are read with the
 * viewer's own sign-in too, so the gateway decides whose Bots each viewer may see. A source that cannot be read is left
 * out, never invented.
 * @module
 */
import {placementOf} from './placement.mjs';
import {manages} from './access.mjs';
import {listScripts} from './scripts.mjs';
import {allTasks,todayOf} from './tasks.mjs';
import {listProjects} from './projects.mjs';
import {assetCardsOf} from './asset-cards.mjs';
import {dataViewer} from './sources.mjs';
import {graphPages} from './knowledge.mjs';

const BOARD_PLATFORMS=['hongguo','fanqie','qimao'],BOARD_TOP=15,ACTIVE_ACCOUNTS=40,DAY=86_400_000;
const EVERYONE=Object.freeze({all:true,role:'admin'});

/**
 * Gather the graph's input for one viewer.
 * @param {object} ctx Request context (names, scope, viewer, me, config, now).
 * @param {{state:import('node:sqlite').DatabaseSync,records:()=>import('node:sqlite').DatabaseSync,sources:object,gateway:{credit?:Function},scriptOf:(work:{id:string,title:string})=>{id:number}|null}} deps Stores, sources, the gateway reader and the station-work → script matcher.
 * @returns {Promise<object>} Input for `buildGraph`, plus `missing` (the sources that could not be read).
 */
export async function graphInput(ctx,{state,records,sources,gateway,scriptOf}){
 const base=ctx.config.basePath,missing=[],quiet=async(name,read)=>{try{return await read();}catch{missing.push(name);return null;}};
 const placement=placementOf(ctx);
 const people=ctx.names.members.filter(member=>!member.disabled).map(member=>{
  const at=placement.of(member.id);
  return {id:member.id,name:member.name||member.username||member.id,jobTitle:at.jobTitle??member.jobTitle??null,
   department:at.department?{id:at.department.id,name:at.department.name}:null,group:at.group?{id:at.group.id,name:at.group.name,lead:at.group.lead??null}:null};
 });
 const dramas=[];
 for(let cursor,page=0;page<40;page++){
  const listing=listScripts(state,{cursor,limit:50});
  dramas.push(...listing.rows.map(row=>({id:row.id,title:row.title,identity:row.work_id?'work:'+row.platform+':'+row.work_id:'script:'+row.id,kind:row.kind,status:row.status,episodes:row.episodes_total??row.episodes,hold:row.claim,workId:row.work_id,platform:row.platform})));
  if(!listing.next)break;cursor=listing.next;
 }
 const tasks=allTasks(state).map(task=>({id:task.id,title:task.title,script:task.script,editor:task.editor,group:task.group,due:task.due,delivered:task.delivered}));
 const db=records();
 const listed=await quiet('projects',()=>listProjects(db,{scope:EVERYONE,state}));
 const projects=(listed?.projects??[]).map(project=>({name:project.name,members:(project.members??[]).map(member=>member.account??member).filter(id=>typeof id==='string'),script:project.script?{id:project.script.id}:null}));
 const roles=[];
 for(const project of projects)for(const card of assetCardsOf(state,{project:project.name,scope:EVERYONE}))
  for(const item of card.items??[])if(item?.category==='character'&&typeof item.name==='string'&&!roles.some(role=>role.project===project.name&&role.assetId===item.id))roles.push({project:project.name,name:item.name,assetId:item.id});
 const works=[];
 if(sources.data)for(const platform of BOARD_PLATFORMS){
  const answer=await quiet('board:'+platform,()=>sources.data.boards(dataViewer(ctx),{platform}));
  for(const item of (answer?.view?.items??[]).filter(row=>row.position!==null).slice(0,BOARD_TOP))
   works.push({platform,board:answer.board,position:item.position,id:item.work.id,title:item.work.title,script:scriptOf({id:item.work.id,title:item.work.title})});
 }
 const extras=new Set(ctx.config.graphExtras??[]);
 const skills=extras.has('skills')&&sources.market?(await quiet('skills',()=>sources.market.catalog()))??[]:[];
 const {fen,bots}=await ledger(ctx,gateway,quiet,{bots:extras.has('bots')});
 return {base,people,dramas,tasks,today:todayOf(ctx.now),projects,roles,works,skills,bots,fen,pages:graphPages(ctx),missing};
}

// This month's spend the viewer may see, and the Bots in the recent charges of the accounts whose charges they may read.
async function ledger(ctx,gateway,quiet,{bots:withBots}){
 const fen=new Map(),bots=[];
 if(!gateway?.credit)return {fen,bots};
 const read=async path=>{const answer=await gateway.credit(ctx.viewer.session,path);if(answer.status!==200)throw Error('status '+answer.status);return answer.body;};
 const month=new Date(ctx.now+8*3_600_000);month.setUTCDate(1);month.setUTCHours(0,0,0,0);
 const from=month.getTime()-8*3_600_000,to=ctx.now+1,admin=manages(ctx.scope),lead=!admin&&ctx.scope.role==='lead';
 let accounts=withBots?[ctx.me.id]:[];
 if(admin||lead){
  const who=admin?'all':'group:'+ctx.me.id;
  const spent=await quiet('ledger',()=>read('/api/muse/credit/summary?by=account&who='+encodeURIComponent(who)+'&from='+from+'&to='+to));
  for(const row of spent?.rows??[])if(typeof row.key==='string'&&Number.isFinite(row.fen)&&(admin||ctx.scope.sees?.has(row.key)))fen.set(row.key,row.fen);
  if(!withBots)return {fen,bots};
  const week=await quiet('ledger',()=>read('/api/muse/credit/summary?by=account&who='+encodeURIComponent(who)+'&from='+(ctx.now-7*DAY)+'&to='+to));
  accounts=(week?.rows??[]).filter(row=>row.fen>0&&(admin||ctx.scope.sees?.has(row.key))).map(row=>row.key).slice(0,ACTIVE_ACCOUNTS);
 }
 const charged=await Promise.all(accounts.map(account=>quiet('ledger',()=>read('/api/muse/credit/charges?who='+encodeURIComponent(account)+'&limit=30')).then(body=>[account,body?.items??[]])));
 for(const [account,items] of charged){
  const byBot=new Map();
  for(const charge of items){const name=typeof charge.bot==='string'?charge.bot.trim():'';if(!name)continue;const projects=byBot.get(name)??new Set();if(typeof charge.project==='string'&&charge.project.trim())projects.add(charge.project.trim());byBot.set(name,projects);}
  for(const [name,projects] of byBot)bots.push({account,name,projects:[...projects]});
 }
 return {fen,bots};
}
