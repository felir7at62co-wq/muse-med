/** Company knowledge pages backed by console sources and immutable SQLite revisions. */
import {transaction} from './state.mjs';
import {getScript,listScripts} from './scripts.mjs';
import {allTasks} from './tasks.mjs';
import {listProjects} from './projects.mjs';
import {groupsOf,rightsOf,projectOpener} from './taskdata.mjs';
import {assetCardsOf} from './asset-cards.mjs';

const COMPANY={all:true};
const CONTENT_MAX=4000;
const WRITING='apps/desktop-host/skills/screenplay-format/references/writing-quality.md';
const NOVEL='apps/desktop-host/skills/novel-to-script/SKILL.md';
const RULES=new Map([
 ['rule-platform',{title:'平台规则',body:'番茄小说 IP 成稿只上红果，每集 600–800 个汉字，至少 45 秒。自制剧每集 800–1000 字，至少 1 分钟。忠实转写沿用原片分集。',source:WRITING,section:'分集与篇幅',quote:'番茄小说 IP 剧只上红果，每集不少于 45 秒、600–800 字；其他一律每集 1 分钟以上，自制剧各平台都上，每集 800–1000 字，对白多的集偏长。'}],
 ['rule-quality',{title:'剧本写作质量',body:'分集跟随剧情和人物选择。集尾属于本集已经发生的正文，下集承接后果、反应和新行动。改变集界或伏笔后，核对受影响的前后集。',source:WRITING,section:'分集与篇幅',quote:'集尾属于本集已经发生的正文；下集接后果、反应和新行动，不重置人物、道具或换词重演上集后半段。'}],
 ['rule-fanqie',{title:'番茄小说 IP 流程',body:'取原文，再做受众卡和分集表。分集表按集记录对应章节、事件与集尾钩子。交付记录书名、作者、番茄书号和实读章节。没有授权记录时标「授权：待办」。',source:NOVEL,section:'番茄小说 IP 剧',quote:'`qa/来源.md` 记书名、作者、番茄书号和实际读过的章节；版权授权由用户方落实，没有授权记录时在交付说明里写「授权：待办」。'}],
]);
const fail=(message,status)=>Object.assign(Error(message),{code:{400:'invalid',404:'not_found',409:'conflict',429:'rate_limited'}[status],status});
const baseRevision={revision:1,actor:null,at:null,from_revision:null};
const byKey=(base,id)=>base+'/knowledge/'+encodeURIComponent(id);
const ruleLink=(base,id)=>({title:RULES.get(id).title,href:byKey(base,id)});
const result=(db,sql,...params)=>db.prepare(sql).get(...params);
const revisionRow=value=>({...value,references:JSON.parse(value.references)});

/** Install the append-only knowledge and pending-suggestion tables. @param {import('node:sqlite').DatabaseSync} db Console state. */
export function knowledgeSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS knowledge_revisions(
  page TEXT NOT NULL, revision INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, "references" TEXT NOT NULL,
  actor TEXT, at INTEGER, from_revision INTEGER, PRIMARY KEY(page,revision));
  CREATE TABLE IF NOT EXISTS knowledge_suggestions(
   id INTEGER PRIMARY KEY, page TEXT NOT NULL, expected INTEGER NOT NULL, body TEXT NOT NULL, "references" TEXT NOT NULL,
   author TEXT NOT NULL, at INTEGER NOT NULL, adopted INTEGER, UNIQUE(page,expected,body,"references",author));
  CREATE INDEX IF NOT EXISTS knowledge_suggestions_page ON knowledge_suggestions(page,adopted,id);`);
}

/** Address one asset-card character within its project. @param {string} project Project name. @param {string} id Asset id. @returns {string} Knowledge page id. */
export function roleKnowledgeId(project,id){
 return 'role-'+Buffer.from(JSON.stringify([project,id])).toString('base64url');
}

function roleTarget(key){
 if(!/^role-[A-Za-z0-9_-]{1,540}$/.test(key))return null;
 try{
  const pair=JSON.parse(Buffer.from(key.slice(5),'base64url').toString('utf8'));
  return Array.isArray(pair)&&pair.length===2&&pair.every(value=>typeof value==='string'&&value.length>0)&&roleKnowledgeId(...pair)===key?pair:null;
 }catch(error){if(error instanceof SyntaxError)return null;throw error;}
}

function dramaSource(ctx,id){
 const {state,config:{basePath:base}}=ctx,found=getScript(state,id);
 if(!found)return null;
 const {script,versions}=found;
 const links=[{title:'剧本库原文',href:base+'/scripts/'+id}];
 if(versions[0])links.push({title:'剧本库第 '+versions[0].number+' 版',href:base+'/scripts/'+id+'?version='+versions[0].number});
 if(script.parent_id&&!script.parent_inferred&&getScript(state,script.parent_id))links.push({title:'前作原文',href:base+'/scripts/'+script.parent_id});
 const rights=rightsOf(ctx,groupsOf(ctx));
 for(const task of allTasks(state).filter(row=>Number(row.script)===id&&rights.sees(row)).slice(0,8)){
  links.push({title:'任务表 · '+task.title,href:base+'/tasks?open='+encodeURIComponent(task.id)+'#t'+encodeURIComponent(task.id)});
 }
 const records=ctx.records();
 const sibling=result(state,"SELECT id FROM scripts WHERE id<>? AND drama_key=? AND (work_id IS NULL OR ? IS NULL OR work_id<>? OR platform IS NOT ?) LIMIT 1",
  id,script.drama_key,script.work_id,script.work_id,script.platform);
 const project=sibling?[]:listProjects(records,{scope:COMPANY,state}).projects.filter(row=>row.script?.id===id);
 const visibleProjects=project.length?new Set(listProjects(records,{scope:ctx.scope,state,opens:projectOpener(ctx)}).projects.map(row=>row.name)):new Set();
 const roles=new Map();
 for(const {name} of project){
  if(visibleProjects.has(name))
   links.push({title:'项目 · '+name,href:base+'/project?p='+encodeURIComponent(name)});
  for(const card of assetCardsOf(state,{project:name,scope:COMPANY})){
   for(const item of card.items)if(item.category==='character')roles.set(roleKnowledgeId(name,item.id),item.name);
  }
 }
 return {kind:'drama',title:script.title,body:'剧本库已收录《'+script.title+'》。'+(versions[0]?'当前可查第 '+versions[0].number+' 版，共 '+versions[0].episodes+' 集。':''),links,
  related:[...roles].map(([key,title])=>({title,href:byKey(base,key)})),rules:['rule-platform','rule-quality',
   ...script.platform==='fanqie'||found.originRecord?.source==='fanqie_novel'?['rule-fanqie']:[]]};
}

function sourceOf(ctx,key){
 const {state,config:{basePath:base}}=ctx;
 const rule=RULES.get(key);
 if(rule)return {kind:'rule',...rule,links:[],related:[],rules:[],sourceHref:byKey(base,key)+'?source=1'};
 if(/^drama-[1-9][0-9]{0,8}$/.test(key))return dramaSource(ctx,Number(key.slice(6)));
 const target=roleTarget(key);
 if(!target)return null;
 const [project,id]=target;
 const has=item=>item.id===id&&item.category==='character';
 const character=assetCardsOf(state,{project,scope:COMPANY}).flatMap(card=>card.items).find(has);
 if(!character)return null;
 const visible=assetCardsOf(state,{project,scope:ctx.scope}).some(card=>card.items.some(has));
 return {kind:'role',title:character.name,body:'《'+project+'》的角色，登记于管理台资产卡。',rules:[],related:[],
  links:visible?[{title:'资产卡原资料',href:base+'/asset-card?p='+encodeURIComponent(project)}]:[]};
}

/** Read a page and its actor-scoped source links. @param {object} ctx Console context. @param {string} key Page id. @param {number} [at] Historical revision. @returns {object|null} Page or missing source/revision. */
export function readKnowledge(ctx,key,at){
 const {state,config:{basePath:base}}=ctx;
 const latest=result(state,'SELECT * FROM knowledge_revisions WHERE page=? ORDER BY revision DESC LIMIT 1',key);
 const source=sourceOf(ctx,key)??(latest?{title:latest.title,kind:latest.kind,links:[],related:[],sourceMissing:true}:null);
 if(!source)return null;
 const saved=at===undefined?latest:result(state,'SELECT * FROM knowledge_revisions WHERE page=? AND revision=?',key,at);
 if(at!==undefined&&!saved&&(at!==1||latest))return null;
 const row=saved?revisionRow(saved):{...baseRevision,body:source.body,references:source.rules};
 return {...source,...row,title:source.title,kind:source.kind,id:key,href:byKey(base,key),current:latest?.revision??1,ruleLinks:row.references.map(id=>ruleLink(base,id))};
}

/** List rules and source-backed dramas. @param {object} ctx Console context. @param {object} [filter] Search and script library cursor. @returns {object} Current page of results. */
export function listKnowledge(ctx,{q='',cursor}={}){
 const base=ctx.config.basePath;
 const rules=[...RULES].filter(([,page])=>!q||page.title.includes(q)).map(([id])=>({id,...ruleLink(base,id)}));
 const dramas=listScripts(ctx.state,{q,cursor,limit:30});
 return {rules,dramas:dramas.rows.map(row=>({id:'drama-'+row.id,title:row.title,href:byKey(base,'drama-'+row.id)})),next:dramas.next};
}

/** Read the recent revision and review history used by the page. @param {object} ctx Console context. @param {object} page Current page. @param {boolean} mayReview Administrator status. @returns {object} Revision, rule selection and pending suggestions. */
export function knowledgeHistory(ctx,page,mayReview){
 const state=ctx.state;
 const versions=state.prepare('SELECT revision,actor,at FROM knowledge_revisions WHERE page=? ORDER BY revision DESC LIMIT 30').all(page.id);
 return {versions:versions.length?versions:[baseRevision],rules:[...RULES].filter(([id])=>id!==page.id).map(([id,rule])=>({id,title:rule.title})),
  suggestions:mayReview?state.prepare('SELECT * FROM knowledge_suggestions WHERE page=? AND adopted IS NULL ORDER BY id DESC LIMIT 30').all(page.id).map(revisionRow):[]};
}

function revisionValue(body,references,key){
 if(typeof body!=='string'||!body.trim()||body.length>CONTENT_MAX||!Array.isArray(references)||references.length>RULES.size||
    references.some(ref=>typeof ref!=='string'||ref===key||!RULES.has(ref)))throw fail('知识正文或规矩引用无效。',400);
 return {body:body.trim(),references:[...new Set(references)]};
}

function checkRevision(page,expected){
 if(!page)throw fail('找不到知识页。',404);
 if(!Number.isSafeInteger(expected)||expected<1)throw fail('需要当前版本号。',400);
 if(page.current!==expected)throw fail('知识页已有新版本。请核对当前正文后再保存。',409);
}

function append(ctx,page,value,from){
 const insert=ctx.state.prepare('INSERT INTO knowledge_revisions(page,revision,title,kind,body,"references",actor,at,from_revision) VALUES(?,?,?,?,?,?,?,?,?)');
 if(page.current===1&&!result(ctx.state,'SELECT 1 FROM knowledge_revisions WHERE page=?',page.id))
  insert.run(page.id,1,page.title,page.kind,page.body,JSON.stringify(page.references),null,null,null);
 insert.run(page.id,page.current+1,page.title,page.kind,value.body,JSON.stringify(value.references),ctx.me.id,ctx.now,from);
 return page.current+1;
}

/** Save, restore, or adopt into a new revision. The browser route authorizes the editor. @param {object} ctx Console context. @param {string} key Page id. @param {object} input Operation and expected revision. @returns {number} New revision. */
export function editKnowledge(ctx,key,{expected,action,body,references,revision,suggestion}){
 return transaction(ctx.state,()=>{
  const page=readKnowledge(ctx,key);
  checkRevision(page,expected);
  if(action==='save')return append(ctx,page,revisionValue(body,references,key),null);
  if(action==='restore'){
   if(!Number.isSafeInteger(revision)||revision<1||revision>=expected)throw fail('需要一个较早的版本号。',400);
   const previous=readKnowledge(ctx,key,revision);
   if(!previous)throw fail('找不到要恢复的历史版本。',404);
   return append(ctx,page,previous,revision);
  }
  if(action==='adopt'){
   if(!Number.isSafeInteger(suggestion)||suggestion<1)throw fail('需要待采用建议的编号。',400);
   const proposed=result(ctx.state,'SELECT * FROM knowledge_suggestions WHERE page=? AND id=? AND adopted IS NULL',key,suggestion);
   if(!proposed)throw fail('建议正被处理或已采用。',409);
   checkRevision(page,proposed.expected);
   const adopted=append(ctx,page,revisionRow(proposed),proposed.expected);
   ctx.state.prepare('UPDATE knowledge_suggestions SET adopted=? WHERE id=?').run(adopted,suggestion);
   return adopted;
  }
  throw fail('未知的知识页操作。',400);
 });
}

/** Validate and prepare one Muse suggestion without changing the page. @param {object} ctx Console context. @param {object} input Page id, version and proposed content. @returns {object} Pending suggestion input and card. */
export function planKnowledgeSuggestion(ctx,{page:id,revision,body,references}){
 if(typeof id!=='string')throw fail('需要知识页 ID。',400);
 const page=readKnowledge(ctx,id);
 checkRevision(page,revision);
 const value=revisionValue(body,references??page.references,id);
 return {do:'knowledge.suggest',page:id,expected:revision,...value,
  card:['提交知识页建议',page.title+' · 第 '+revision+' 版','建议交给管理员采用。',value.body.slice(0,130)].join('\n')};
}

/** Save one suggestion for review. Formal revisions are written only by browser editors. @param {object} ctx Console context. @param {object} plan Prepared suggestion. @returns {object} Receipt. */
export function submitKnowledgeSuggestion(ctx,plan){
 return transaction(ctx.state,()=>{
  const page=readKnowledge(ctx,plan.page);
  const refs=JSON.stringify(plan.references);
  const existing=result(ctx.state,'SELECT id,adopted FROM knowledge_suggestions WHERE page=? AND expected=? AND body=? AND "references"=? AND author=?',
   plan.page,plan.expected,plan.body,refs,ctx.me.id);
  if(!page||!existing?.adopted)checkRevision(page,plan.expected);
  if(existing)return {id:existing.id,state:existing.adopted?'adopted':'pending',adopted:existing.adopted,href:page.href};
  if(result(ctx.state,'SELECT count(*) AS total FROM knowledge_suggestions WHERE page=? AND author=? AND expected=? AND adopted IS NULL',plan.page,ctx.me.id,plan.expected).total>=10)
   throw fail('本页当前版本已有 10 条待采用建议。',429);
  const row=ctx.state.prepare('INSERT INTO knowledge_suggestions(page,expected,body,"references",author,at) VALUES(?,?,?,?,?,?) RETURNING id')
   .get(plan.page,plan.expected,plan.body,refs,ctx.me.id,ctx.now);
  return {id:row.id,state:'pending',adopted:null,href:page.href};
 });
}
