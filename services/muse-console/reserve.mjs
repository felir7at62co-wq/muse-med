/**
 * 储备栏 (owner 12-09): the dramas kept to make scripts from, one row each. A drama is in it when the data station's own
 * 储备 lists it, when an administrator, a 组长 or their Muse put it there from the 数据榜 (`reserve_picks`), or when the
 * library holds a transcription or 剧壳 import of it that nobody has edited yet (`reserveScripts`). An edited script is in
 * 剧本库; its drama's row here links to it, and the link back from 剧本库 shows that drama even when no row is left.
 */
import {dramaKey,reserveScripts,RAW_KINDS} from './scripts.mjs';
import {CATEGORIES,categoryId} from './categories.mjs';
import {recordChange} from './state.mjs';
import {manages} from './access.mjs';

/** The platform filter in its order: 剧壳导入 comes before 红果 (owner 12-09). */
export const RESERVE_PLATFORMS=Object.freeze([['shell','剧壳导入'],['hongguo','红果'],['douyin','抖音'],['lvpaopao','绿泡泡'],['fanqie','番茄'],['qimao','七猫']]);
/** The platforms the 数据榜 has, which are the ones a drama can be put into the reserve from. */
export const BOARD_PLATFORMS=Object.freeze(RESERVE_PLATFORMS.map(([id])=>id).filter(id=>id!=='shell'));
/** The platform filters a 大类 narrows; the others have no 大类 on the 数据榜 either. */
export const RESERVE_CATEGORY_PLATFORMS=Object.freeze([null,'shell','hongguo','douyin']);
/** The status filters, as the 储备 page has had them. */
export const RESERVE_STATES=Object.freeze(['all','script','active','queued','failed']);
const ACTIVE_JOBS=['downloading','transcribing','checking'];
// A station work id such as `hongguo:7301928` or `douyin-mix:91`.
const WORK_ID=/^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9_.:-]{1,160}$/;
const STATION_PAGE=200,STATION_PAGES=10;

/**
 * Create the table of dramas people put into the reserve.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {void}
 */
export function reserveSchema(db){
 db.exec('CREATE TABLE IF NOT EXISTS reserve_picks(key TEXT PRIMARY KEY,work_id TEXT,platform TEXT NOT NULL,title TEXT NOT NULL,category TEXT,picked_by TEXT NOT NULL,bot TEXT,picked_at INTEGER NOT NULL)');
}

/**
 * Whether a viewer may put dramas into the reserve and take them out (owner 12-09: 管理员, 组长 and their Muse).
 * @param {{role:string}} scope Viewer scope.
 * @returns {boolean} True for the owner, administrators and 组长.
 */
export const mayPick=scope=>manages(scope)||scope.role==='lead';

const fail=(code,status=400)=>Object.assign(Error(code),{code,status});

/**
 * Put a drama into the reserve; one already there stays as it was.
 * @param {import('node:sqlite').DatabaseSync} db Database with `reserveSchema`.
 * @param {{workId?:string|null,platform:string,title:string,category?:string|null,actor:string,bot?:string|null,now:number}} pick
 *  The station work when it has one, the 数据榜 platform it was picked from, its name and 大类, and who picked it.
 * @returns {{key:string,added:boolean}} The row's key and whether it is new.
 */
export function addPick(db,{workId=null,platform,title,category=null,actor,bot=null,now}){
 const name=typeof title==='string'?title.normalize('NFC').trim():'';
 if(!name||name.length>200||!dramaKey(name))throw fail('invalid_title');
 if(!BOARD_PLATFORMS.includes(platform))throw fail('invalid_platform');
 const work=workId===null||workId===''?null:workId;
 if(work!==null&&(typeof work!=='string'||!WORK_ID.test(work)))throw fail('invalid_work');
 const key=work??'drama:'+dramaKey(name);
 if(db.prepare('SELECT 1 FROM reserve_picks WHERE key=?').get(key))return {key,added:false};
 db.prepare('INSERT INTO reserve_picks(key,work_id,platform,title,category,picked_by,bot,picked_at) VALUES(?,?,?,?,?,?,?,?)').run(key,work,platform,name,categoryId(category),actor,bot,now);
 recordChange(db,{at:now,actor,kind:'reserve',subject:key,after:{action:'add',title:name,platform,...bot?{bot}:{}}});
 return {key,added:true};
}

/**
 * Take a drama someone put into the reserve back out. A drama the station selected, or one with a draft, stays listed.
 * @param {import('node:sqlite').DatabaseSync} db Database with `reserveSchema`.
 * @param {{key:string,actor:string,bot?:string|null,now:number}} input Row key from `addPick`, and who takes it out.
 * @returns {{removed:boolean,title:string|null}} Whether it was there.
 */
export function removePick(db,{key,actor,bot=null,now}){
 const row=db.prepare('DELETE FROM reserve_picks WHERE key=? RETURNING title,platform').get(String(key??''));
 if(!row)return {removed:false,title:null};
 recordChange(db,{at:now,actor,kind:'reserve',subject:String(key),before:{title:row.title,platform:row.platform},after:{action:'remove',...bot?{bot}:{}}});
 return {removed:true,title:row.title};
}

/**
 * Every drama people put into the reserve, newest first.
 * @param {import('node:sqlite').DatabaseSync} db Database with `reserveSchema`.
 * @returns {{key:string,workId:string|null,platform:string,title:string,category:string|null,pickedBy:string,bot:string|null,pickedAt:number}[]} Picks.
 */
export function listPicks(db){
 return db.prepare('SELECT * FROM reserve_picks ORDER BY picked_at DESC,key').all()
  .map(row=>({key:row.key,workId:row.work_id,platform:row.platform,title:row.title,category:row.category,pickedBy:row.picked_by,bot:row.bot,pickedAt:row.picked_at}));
}

// The station's format tag of each 大类, and its hot board of one 大类, as the station's own filter reads them.
const CATEGORY_TAGS={manju:'漫剧',ai:'AI剧',real:'真人剧'};
const CATEGORY_BOARDS={漫剧热播榜:'manju','AI 热播榜':'ai',真人热播榜:'real'};
/**
 * The 大类 of a station work, from its format tag or the format board it is on.
 * @param {{tags?:string[],board?:string|null}} work Station work.
 * @returns {'manju'|'ai'|'real'|null} 大类, or null when neither says.
 */
export const workCategory=work=>CATEGORIES.find(id=>work.tags?.includes(CATEGORY_TAGS[id]))??CATEGORY_BOARDS[work.board]??null;

/**
 * The station's whole 储备, page by page (at most 2,000 dramas).
 * @param {{hits:Function}} data Station source.
 * @param {object} viewer Station viewer.
 * @returns {Promise<{items:object[],summary:object|null,generatedAt:string|null}>} Its items in the station's order, with
 *  the station's own totals.
 */
export async function stationReserve(data,viewer){
 const first=await data.hits(viewer,{filter:'all',page:1,limit:STATION_PAGE}),items=[...first.items];
 for(let page=2;page<=STATION_PAGES&&items.length<(first.total??0);page++){
  const next=await data.hits(viewer,{filter:'all',page,limit:STATION_PAGE});
  if(!next.items.length)break;
  items.push(...next.items);
 }
 return {items,summary:first.summary??null,generatedAt:first.generatedAt??null};
}

/**
 * Edited scripts, which are in 剧本库, found by the station work, the drama's name, or the draft they were made from.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number}[]} drafts The reserve's drafts.
 * @returns {{id:number,title:string,kind:string,dramaTitle:string|null,workId:string|null,dramaKey:string|null,parent:number|null}[]} Newest first.
 */
function editedScripts(db,drafts){
 const raw=new Set(drafts.map(draft=>draft.id));
 return db.prepare('SELECT s.id,s.title,s.kind,s.drama_key,s.parent_id,o.drama_title,COALESCE(o.drama_work_id,s.work_id) work FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id ORDER BY s.updated_at DESC,s.id DESC').all()
  .filter(row=>!raw.has(row.id)).map(row=>({id:row.id,title:row.title,kind:row.kind,dramaTitle:row.drama_title??null,workId:row.work??null,dramaKey:row.drama_key,parent:row.parent_id}));
}

/**
 * One row per drama from the three places a drama comes into the reserve: picks first (newest first), then the station's
 * order, then dramas that only have a draft. A station work and a draft without a work id join by the drama's name; two
 * different station works never join.
 * @param {{items?:object[],picks?:ReturnType<typeof listPicks>,drafts?:ReturnType<typeof reserveScripts>,edited?:ReturnType<typeof editedScripts>}} sources
 * @returns {{key:string,workId:string|null,title:string,tags:string[],platforms:Set<string>,category:string|null,job:object|null,evaluation:object|null,stationScript:boolean,pick:object|null,drafts:object[],edited:object[]}[]} Rows.
 */
export function reserveRows({items=[],picks=[],drafts=[],edited=[]}){
 const rows=[],byWork=new Map(),byName=new Map();
 const rowFor=(workId,title)=>{
  const name=dramaKey(title);
  let row=workId?byWork.get(workId):undefined;
  if(!row&&name){
   const named=byName.get(name);
   if(named&&!(workId&&named.workId&&named.workId!==workId))row=named;
  }
  if(!row){
   row={key:workId??'drama:'+(name??rows.length),workId:null,title,tags:[],platforms:new Set(),category:null,job:null,evaluation:null,stationScript:false,pick:null,drafts:[],edited:[]};
   rows.push(row);
  }
  if(workId){row.workId??=workId;byWork.set(workId,row);}
  if(name&&!byName.has(name))byName.set(name,row);
  return row;
 };
 for(const pick of picks){
  const row=rowFor(pick.workId,pick.title);
  row.pick=pick;row.platforms.add(pick.platform);row.category??=pick.category;
 }
 for(const item of items){
  const work=item.work,row=rowFor(work.id,work.title??'（无标题）');
  row.title=work.title??row.title;row.tags=work.tags??[];row.platforms.add(work.id.split(':')[0]);row.category??=workCategory(work);
  row.job=item.job??null;row.evaluation=item.evaluation??null;row.stationScript=!!item.script;
 }
 for(const draft of drafts){
  const row=rowFor(draft.workId,draft.dramaTitle);
  // A drama neither the station nor a pick describes takes its draft's 风格 as its 大类.
  row.drafts.push(draft);row.category??=categoryId(draft.category);
  if(draft.kind==='shell')row.platforms.add('shell');
  else if(BOARD_PLATFORMS.includes(draft.platform))row.platforms.add(draft.platform);
 }
 const byDraft=new Map(rows.flatMap(row=>row.drafts.map(draft=>[draft.id,row])));
 for(const script of edited){
  const row=byDraft.get(script.parent)??(script.workId?byWork.get(script.workId):undefined)??(script.dramaKey?byName.get(script.dramaKey):undefined);
  row?.edited.push(script);
 }
 return rows;
}

// A draft here, an edited script in 剧本库, or the station's own.
const hasScript=row=>row.drafts.length>0||row.edited.length>0||row.stationScript;
const matchesState={all:()=>true,script:hasScript,active:row=>ACTIVE_JOBS.includes(row.job?.state)||row.drafts.some(draft=>draft.status!=='final'),
 queued:row=>row.job?.state==='queued',failed:row=>row.job?.state==='failed'||row.job?.state==='needs-attention',rejected:row=>row.job?.state==='rejected'};

/**
 * The rows one filter choice shows.
 * @param {ReturnType<typeof reserveRows>} rows Every row.
 * @param {{platform?:string|null,category?:string|null,state?:string,q?:string,work?:string|null,script?:number|null}} choice
 *  平台, 大类, status, words of the name, and the one drama a link from 剧本库 asks for (its station work or one of its drafts).
 * @returns {ReturnType<typeof reserveRows>} Matching rows, in order.
 */
export function filterReserve(rows,{platform=null,category=null,state='all',q='',work=null,script=null}){
 const words=q.trim().toLocaleLowerCase();
 return rows.filter(row=>(!platform||row.platforms.has(platform))&&(!category||row.category===category)&&(matchesState[state]??matchesState.all)(row)
  &&(!words||row.title.toLocaleLowerCase().includes(words))&&(!work||row.workId===work)&&(!script||row.drafts.some(draft=>draft.id===script)||row.edited.some(item=>item.id===script)));
}

// A drama leaves the three places above once its drafts are edited. This is its row for the link from 剧本库, which asks
// by the station work, or by the draft the drama's scripts started from.
function linkedRow(edited,{work,script}){
 const draft=script?edited.find(item=>item.id===script&&RAW_KINDS.includes(item.kind)):undefined;
 const found=work?edited.filter(item=>item.workId===work):draft?edited.filter(item=>item===draft||item.parent===draft.id):[];
 if(!found.length)return null;
 const platforms=new Set(found.some(item=>item.kind==='shell')?['shell']:[]),board=work?.split(':')[0];
 if(BOARD_PLATFORMS.includes(board))platforms.add(board);
 return {key:work??'script:'+script,workId:work??null,title:found.find(item=>item.dramaTitle)?.dramaTitle??(draft??found.at(-1)).title,
  tags:[],platforms,category:null,job:null,evaluation:null,stationScript:false,pick:null,drafts:[],edited:found};
}

/**
 * Every row of the reserve for one viewer: the station's items with the console's picks, drafts and edited scripts.
 * @param {{state:import('node:sqlite').DatabaseSync,readsScripts:boolean}} ctx Request context; a viewer who does not read
 *  剧本库 gets no drafts or script links.
 * @param {{items:object[]}} station From `stationReserve`, or `{items:[]}` while the station does not answer.
 * @param {{work?:string|null,script?:number|null}} [wanted] The one drama a link from 剧本库 asks for; it gets a row even
 *  when only its edited scripts are left.
 * @returns {ReturnType<typeof reserveRows>} Rows.
 */
export function readReserve(ctx,station,{work=null,script=null}={}){
 const drafts=ctx.readsScripts?reserveScripts(ctx.state):[],edited=ctx.readsScripts?editedScripts(ctx.state,drafts):[];
 const rows=reserveRows({items:station.items,picks:listPicks(ctx.state),drafts,edited});
 if((work||script)&&!filterReserve(rows,{work,script}).length){
  const row=linkedRow(edited,{work,script});
  if(row)rows.push(row);
 }
 return rows;
}
